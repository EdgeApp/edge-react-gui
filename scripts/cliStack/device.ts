/**
 * One device: a home of its own under `/tmp`, the CLI run in it, and the
 * engine those commands start.
 */
import { type ChildProcess, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { parseCliJson, SPEND_COMMANDS } from '../../e2e/core/cliCalls'
import { CheckpointFailure } from '../../e2e/core/result'
import STACK_KEYS from '../../e2e/fixtures/stack/apiKeys.json'
import { asAppConfigFile } from '../../src/cli/engine/appConfig'
import { probeEngineSocket } from '../../src/cli/engine/discovery'
import {
  type EngineRunFile,
  readRunFileAt,
  RUN_FILE_NAME
} from '../../src/cli/engine/runFile'
import { SHUTDOWN_WAIT_MS } from '../../src/cli/engine/shutdownTiming'
import { errorMessage } from '../../src/util/errorMessage'
import { sleep } from '../../src/util/sleep'
import { type CliAnswer, describeAnswer } from './checks'
import type { Secrets } from './secrets'

/**
 * How long a call may take: the CLI's own 120 s, 30 s for an engine to
 * start, and room, so the CLI's own answer comes first. Not for a command
 * that meets an engine still stopping, which waits for it up to
 * `SHUTDOWN_WAIT_MS`: wait for `engineGone` before such a call.
 */
const CALL_MS = 180_000
/**
 * How long the clean-up gives an engine to stop before it kills it. It may
 * have a failed group's work to finish.
 */
const STOP_MS = 60_000
/** How long a check gives an engine that has nothing left to finish. */
export const IDLE_STOP_MS = 30_000
const KILL_MS = 5000
const START_MS = 60_000
/** How long calls still open at clean-up get, before they are killed. */
const SETTLE_MS = 30_000
const ENGINE_POLL_MS = 250

/** Refused before any process starts: each moves money, or can. */
export const MONEY_COMMANDS = [
  ...SPEND_COMMANDS,
  // Its plugins ask Edge's production servers, even with `--stack`:
  'fetch-swap-quotes'
]

/**
 * Variables that can hold keys, but hold none in this suite, so their values
 * are not remembered. A group that puts one in must call
 * `ctx.secrets.remember` first.
 */
const NOT_REMEMBERED = [
  'EDGE_CLI_URI',
  'EDGE_CLI_CREATE_WALLETS',
  'EDGE_CLI_REPO_TEXT'
]
/** Variables that would change which key the CLI signs with. */
const REFUSED_ENV = ['EDGE_CLI_API_KEY', 'EDGE_CLI_FORCE_KEYS_JSON']

/** How to run the CLI and its engine, by absolute paths. */
export interface CliPaths {
  cli: string[]
  engine: string[]
  /** What an engine's command line holds, and no client's does. */
  engineEntry: string
  /** Linked into each home, to run from the sources. */
  nodeModules?: string
}

/**
 * The sources through sucrase, or the built bundle `EDGE_CLI_BIN` names with
 * the engine beside it, as `scripts/util/cliHarness.ts` has it.
 */
export function cliPaths(root: string, bin: string | undefined): CliPaths {
  if (bin != null && bin !== '') {
    // Without symbolic links, as the client resolves itself before it starts
    // the engine beside it:
    const cli = fs.realpathSync(path.resolve(root, bin))
    const engine = path.join(path.dirname(cli), 'edgeEngine.js')
    return { cli: [cli], engine: [engine], engineEntry: engine }
  }
  const sucrase = ['-r', 'sucrase/register']
  const engine = path.join(root, 'src/cli/engine/index.ts')
  return {
    cli: [...sucrase, path.join(root, 'src/cli/index.ts')],
    engine: [...sucrase, engine],
    engineEntry: engine,
    nodeModules: path.join(root, 'node_modules')
  }
}

/** Counts the engines a group has alive. */
export interface EnginePlaces {
  /** Throws when the group already has all the engines it declared. */
  take: (device: string) => void
  release: (device: string) => void
}

export interface DeviceOptions {
  name: string
  stack: string
  paths: CliPaths
  secrets: Secrets
  places: EnginePlaces
  /** An existing directory, for the transcript and the engine's logs. */
  out: string
  /** Told each command that answered successfully. */
  answered: (command: string) => void
  /** Throws once the caller may start nothing more. */
  assertRunning: () => void
}

export interface CallOptions {
  /**
   * `EDGE_CLI_*` variables: the only way a secret goes in, but for
   * `prompt()`. `src/cli/secretFlags.ts` names them; key material also needs
   * its flag as `--flag=@env`.
   */
  env?: Record<string, string>
  /** `--no-spawn`: never starts an engine. */
  noSpawn?: boolean
  /** The CLI's own `--timeout`, in seconds. A long one needs `deadlineMs`. */
  timeout?: number
  /**
   * How long the suite waits before it kills the call, 180 s by default. 0
   * is for a command that never ends by itself, such as `subscribe`.
   */
  deadlineMs?: number
}

/** A call still open. */
export interface OpenCall {
  answer: Promise<CliAnswer>
  /** What it has printed on standard output so far. */
  stdout: () => string
  /** Ends the client process, not the engine. */
  kill: () => void
}

/** Why a call is refused, or undefined. */
function callProblem(
  args: string[],
  env: Record<string, string>
): string | undefined {
  const [command] = args
  if (command == null || !/^[a-z][a-z0-9-]*$/.test(command)) {
    return 'The first argument must be a command; CallOptions has the global flags'
  }
  if (MONEY_COMMANDS.includes(command)) {
    return `${command} can move money, so this suite never runs it`
  }
  for (const name of Object.keys(env)) {
    if (!/^EDGE_CLI_[A-Z_]+$/.test(name) || REFUSED_ENV.includes(name)) {
      return `${name} is not a variable a call may set`
    }
  }
}

/**
 * The signals the suite outlives, to clean up after itself: Ctrl-C, a plain
 * `kill`, and a closed terminal.
 */
export const OUTLIVED_SIGNALS: NodeJS.Signals[] = [
  'SIGINT',
  'SIGTERM',
  'SIGHUP'
]

/** Every process of this computer, as `<pid> <command line>`. */
async function listProcesses(): Promise<string[]> {
  const child = spawn('ps', ['-axww', '-o', 'pid=,command='], {
    // Its own process group, so Ctrl-C never ends it half way, which would
    // leave a clean-up without its list of engines:
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit']
  })
  let stdout = ''
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    stdout += text
  })
  const ended = await new Promise<string>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => {
      resolve(signal ?? `exit ${code}`)
    })
  })
  // One can still hit it in the moment before it has its own group:
  if (OUTLIVED_SIGNALS.some(signal => signal === ended)) {
    return await listProcesses()
  }
  if (ended !== 'exit 0') throw new Error(`ps failed: ${ended}`)
  return stdout.split('\n').map(line => line.trim())
}

/** One word of the CLI's prompt, as `src/cli/promptLine.ts` reads it. */
function quoteWord(word: string): string {
  return `"${word.replace(/[\\"]/g, '\\$&')}"`
}

export class Device {
  readonly name: string
  /** Its home, with symbolic links resolved, as an engine's `-d` shows it. */
  readonly home: string
  /** The data directory each command gets as `-d`. */
  readonly data: string
  /** Set when an engine did not stop and had to be killed. */
  engineKilled = false
  /** Why the transcript is not whole, from the first write that failed. */
  transcriptProblem?: string

  private readonly opts: DeviceOptions
  private readonly transcript: string
  private readonly directLog: string
  private readonly open = new Map<OpenCall, number>()
  private frozen = false
  private startupLogs = 0

  constructor(opts: DeviceOptions) {
    this.opts = opts
    this.name = opts.name
    // `/tmp`, because macOS allows a socket path only 104 bytes:
    const root = fs.existsSync('/tmp') ? '/tmp' : os.tmpdir()
    this.home = fs.realpathSync(fs.mkdtempSync(path.join(root, 'cs-')))
    this.data = path.join(this.home, 'data')
    this.directLog = path.join(this.home, 'engine-direct.log')
    this.transcript = path.join(opts.out, `${opts.name}.log`)
    fs.writeFileSync(this.transcript, '', { mode: 0o600 })

    fs.mkdirSync(this.data, { mode: 0o700 })
    const cliHome = path.join(this.home, '.edge-cli')
    fs.mkdirSync(cliHome, { mode: 0o700 })
    const { apiKey, apiSecret } = STACK_KEYS.app
    const writeJson = (name: string, value: unknown): void => {
      fs.writeFileSync(path.join(cliHome, name), JSON.stringify(value), {
        mode: 0o600
      })
    }
    writeJson('keys.json', { edgeApiKey: apiKey, edgeApiSecret: apiSecret })
    // Both are off in the app's table, and a stack's info server gives no
    // keys that would turn them on:
    writeJson(
      'config.json',
      asAppConfigFile({ corePlugins: { bitcoin: true, ethereum: true } })
    )
    if (opts.paths.nodeModules != null) {
      fs.symlinkSync(
        opts.paths.nodeModules,
        path.join(this.home, 'node_modules')
      )
    }
  }

  // ---------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------

  /** Runs one command and answers whatever it said, a refusal included. */
  async run(args: string[], opts: CallOptions = {}): Promise<CliAnswer> {
    return await this.start(args, opts).answer
  }

  /** Runs one command that must succeed. */
  async ok(args: string[], opts: CallOptions = {}): Promise<CliAnswer> {
    return mustSucceed(await this.run(args, opts))
  }

  /** Runs one command that must succeed, and cleans the JSON it answered. */
  async read<T>(
    args: string[],
    asAnswer: (raw: unknown) => T,
    opts: CallOptions = {}
  ): Promise<T> {
    const { json } = await this.ok(args, opts)
    try {
      return asAnswer(json)
    } catch (error) {
      throw new CheckpointFailure(
        `${args[0]} must answer what its cleaner takes\n  ${errorMessage(
          error
        )}\n  the CLI answered: ${JSON.stringify(json) ?? 'no JSON'}`
      )
    }
  }

  /**
   * Runs one command through the CLI's prompt, on standard input, for a
   * command that takes a secret only as a plain argument. The exit code is
   * the command's own.
   */
  async prompt(args: string[], opts: CallOptions = {}): Promise<CliAnswer> {
    return await this.launch(args, opts, true).answer
  }

  /** Starts one command and answers at once, to act while it runs. */
  start(args: string[], opts: CallOptions = {}): OpenCall {
    for (const arg of args) {
      const kind = this.opts.secrets.inArgument(arg)
      if (kind != null) {
        // Never quoted:
        throw new Error(
          `${args[0]} was given a ${kind} as an argument: use an EDGE_CLI_* variable, or prompt()`
        )
      }
    }
    return this.launch(args, opts, false)
  }

  private launch(
    args: string[],
    opts: CallOptions,
    asPrompt: boolean
  ): OpenCall {
    const { paths, stack, secrets, places } = this.opts
    const { env = {}, deadlineMs = CALL_MS } = opts
    const problem = callProblem(args, env)
    if (problem != null) throw new Error(problem)
    this.opts.assertRunning()
    if (opts.noSpawn !== true && args[0] !== 'help') places.take(this.name)

    for (const [name, value] of Object.entries(env)) {
      if (name.endsWith('PIN')) secrets.rememberPin(value)
      else if (!NOT_REMEMBERED.includes(name)) secrets.remember(name, value)
    }

    this.keepStartupLog()
    const globals = ['--stack', stack, '-d', this.data]
    if (opts.noSpawn === true) globals.push('--no-spawn')
    if (opts.timeout != null) globals.push(`--timeout=${opts.timeout}`)
    const child = spawn(
      process.execPath,
      [...paths.cli, ...globals, ...(asPrompt ? [] : args)],
      {
        cwd: this.home,
        env: this.childEnv(env),
        // Its own process group, so Ctrl-C reaches the suite alone, which
        // lets the call finish and then cleans up after it:
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe']
      }
    )
    // A client that exits without reading its input is no fault of the suite:
    child.stdin.on('error', () => {})
    child.stdin.end(asPrompt ? `${args.map(quoteWord).join(' ')}\n` : '')

    let stdout = ''
    let killed = false
    const kill = (): void => {
      killed = true
      child.kill('SIGKILL')
    }
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      stdout += text
    })
    const answer = this.answerOf(child, args, () => stdout, {
      deadlineMs,
      kill,
      wasKilled: () => killed,
      line: [
        ...Object.keys(env).map(name => `${name}=<hidden>`),
        'edge-cli',
        ...globals,
        ...(asPrompt ? ['<<<', args.map(quoteWord).join(' ')] : args)
      ].join(' ')
    })
    const call: OpenCall = { answer, stdout: () => stdout, kill }
    this.open.set(call, deadlineMs)
    const closed = (): void => {
      this.open.delete(call)
    }
    answer.then(closed, closed)
    return call
  }

  private async answerOf(
    child: ChildProcess,
    args: string[],
    stdout: () => string,
    opts: {
      deadlineMs: number
      kill: () => void
      wasKilled: () => boolean
      line: string
    }
  ): Promise<CliAnswer> {
    const { deadlineMs, kill, wasKilled, line } = opts
    const { secrets, answered } = this.opts
    const [command] = args
    const started = Date.now()
    const timer = deadlineMs > 0 ? setTimeout(kill, deadlineMs) : undefined
    let stderr = ''
    child.stderr?.setEncoding('utf8').on('data', (text: string) => {
      stderr += text
    })
    const { code, signal } = await new Promise<{
      code: number
      signal?: NodeJS.Signals
    }>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (status, signal) => {
        resolve({ code: status ?? -1, signal: signal ?? undefined })
      })
    }).finally(() => {
      clearTimeout(timer)
    })

    const answer: CliAnswer = {
      command,
      code,
      signal,
      stdout: stdout(),
      stderr,
      killed: wasKilled(),
      json: parseCliJson(stdout()),
      seconds: Math.round((Date.now() - started) / 100) / 10
    }
    // `key` holds a public key in these answers:
    if (!command.endsWith('-public-key')) secrets.rememberFields(answer.json)
    this.write(
      `$ ${line}\n${answer.stdout}${stderr}[${signal ?? `exit ${code}`}${
        wasKilled() ? ', killed by the suite' : ''
      }, ${answer.seconds} s]\n`
    )
    if (code === 0) answered(command)
    return answer
  }

  /** PATH, HOME and the call's own variables, never the caller's. */
  private childEnv(env: Record<string, string>): NodeJS.ProcessEnv {
    const child: Record<string, string> = {
      PATH: process.env.PATH ?? '',
      HOME: this.home,
      ...env
    }
    return child as unknown as NodeJS.ProcessEnv
  }

  /** Never throws, since the clean-up must go on without a transcript. */
  private write(text: string): void {
    try {
      fs.appendFileSync(this.transcript, `${this.opts.secrets.hide(text)}\n`)
    } catch (error) {
      this.transcriptProblem ??= `${
        this.name
      }: its transcript is not whole: ${errorMessage(error)}`
    }
  }

  // ---------------------------------------------------------------------
  // The engine
  // ---------------------------------------------------------------------

  /** The files of `run/` with this name; one profile makes at most one. */
  private runFiles(name: string): string[] {
    const root = path.join(this.home, '.edge-cli/run')
    if (!fs.existsSync(root)) return []
    return fs
      .readdirSync(root)
      .map(profile => path.join(root, profile, name))
      .filter(file => fs.existsSync(file))
  }

  /** The engine's run file; one an engine left when it was killed counts. */
  runFile(): EngineRunFile | null {
    const [file] = this.runFiles(RUN_FILE_NAME)
    return file == null ? null : readRunFileAt(file)
  }

  /** Where a file of the engine's run directory is, such as `session.json`. */
  runDirFile(name: string): string {
    const [file] = this.runFiles(RUN_FILE_NAME)
    if (file == null) throw new Error(`${this.name}: no engine left a run file`)
    return path.join(path.dirname(file), name)
  }

  /** The names of the run file and the socket, whichever exist. */
  engineFiles(): string[] {
    return [RUN_FILE_NAME, 'engine.sock'].filter(
      name => this.runFiles(name).length > 0
    )
  }

  /** The pids of every engine running on this device's data directory. */
  async enginePids(): Promise<number[]> {
    const processes = await listProcesses()
    return processes
      .filter(
        line =>
          line.includes(this.opts.paths.engineEntry) &&
          line.split(' ').includes(this.data)
      )
      .map(line => parseInt(line))
  }

  /**
   * Starts an engine directly, for flags the CLI does not pass on, such as
   * `--idle-timeout=5`, and waits until it listens.
   */
  async startEngine(flags: string[] = []): Promise<number> {
    const { paths, stack, places, assertRunning } = this.opts
    assertRunning()
    places.take(this.name)
    this.keepStartupLog()
    const args = [`--stack=${stack}`, '-d', this.data, ...flags]
    this.write(`$ edge-engine ${args.join(' ')}\n`)
    const log = fs.openSync(this.directLog, 'a', 0o600)
    const child = spawn(process.execPath, [...paths.engine, ...args], {
      cwd: this.home,
      env: this.childEnv({}),
      detached: true,
      stdio: ['ignore', log, log]
    })
    fs.closeSync(log)
    const engine: { exited?: string } = {}
    child.once('error', error => {
      engine.exited = error.message
    })
    child.once('exit', (code, signal) => {
      engine.exited = signal ?? `exit ${code}`
    })
    child.unref()

    const deadline = Date.now() + START_MS
    while (engine.exited == null && Date.now() < deadline) {
      const run = this.runFile()
      if (
        run?.pid === child.pid &&
        run?.socketPath != null &&
        (await probeEngineSocket(run.socketPath)) === 'listening'
      ) {
        return run.pid
      }
      await sleep(ENGINE_POLL_MS)
      assertRunning()
    }
    throw new Error(
      `${this.name}: the engine did not start: ${
        engine.exited ?? 'it never listened'
      }`
    )
  }

  /** Waits for every engine of this device to be gone, and says whether. */
  async engineGone(timeoutMs: number = IDLE_STOP_MS): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if ((await this.enginePids()).length === 0) return true
      if (Date.now() >= deadline) return false
      await sleep(ENGINE_POLL_MS)
      this.opts.assertRunning()
    }
  }

  /** Signals the pid the run file names, once `ps` shows it is this engine. */
  private async signalEngine(signal: NodeJS.Signals): Promise<void> {
    const pid = this.runFile()?.pid
    if (pid == null || !(await this.enginePids()).includes(pid)) {
      throw new Error(`${this.name}: no engine of this device to signal`)
    }
    this.write(`$ kill -${signal} <engine>\n`)
    process.kill(pid, signal)
  }

  /** SIGKILL, leaving the run file and the socket behind. */
  async killEngine(): Promise<void> {
    await this.signalEngine('SIGKILL')
    if (!(await this.engineGone(KILL_MS))) {
      throw new CheckpointFailure(`${this.name}: the engine outlived SIGKILL`)
    }
  }

  /** SIGSTOP: the engine keeps its socket and answers nothing. */
  async freezeEngine(): Promise<void> {
    await this.signalEngine('SIGSTOP')
    this.frozen = true
  }

  /** SIGCONT, after `freezeEngine`. */
  async thawEngine(): Promise<void> {
    await this.signalEngine('SIGCONT')
    this.frozen = false
  }

  // ---------------------------------------------------------------------
  // The end
  // ---------------------------------------------------------------------

  /** Lets the calls still open finish, and kills those that do not. */
  async settle(timeoutMs: number = SETTLE_MS): Promise<void> {
    if (this.frozen) {
      await this.thawEngine().catch((error: unknown) => {
        this.write(`The engine was not thawed: ${errorMessage(error)}`)
      })
    }
    for (const [call, deadlineMs] of this.open) {
      if (deadlineMs === 0) call.kill()
    }
    const calls = [...this.open.keys()]
    const timer = setTimeout(() => {
      for (const call of calls) call.kill()
    }, timeoutMs)
    await Promise.allSettled(calls.map(async call => await call.answer))
    clearTimeout(timer)
  }

  /**
   * Stops every engine of this device, and kills one that does not stop.
   * With `drain`, waits as long as the engine may take to finish a request
   * whose client is gone. Throws at the end when `engine-stop` could not run.
   */
  async stopEngine(opts: { drain?: boolean } = {}): Promise<void> {
    const failures: unknown[] = []
    if ((await this.enginePids()).length > 0) {
      // Code of a group that is over signals nothing the clean-up still uses:
      this.opts.assertRunning()
      await this.run(['engine-stop'], {
        noSpawn: true,
        deadlineMs: STOP_MS
      }).catch((error: unknown) => {
        failures.push(error)
      })
      // For one that no socket reaches, or that no client could ask. It means
      // nothing to one stopping:
      await this.signalAll('SIGTERM')
      const waitMs = opts.drain === true ? SHUTDOWN_WAIT_MS : STOP_MS
      if (!(await this.engineGone(waitMs))) {
        this.engineKilled = true
        await this.signalAll('SIGKILL')
        if (!(await this.engineGone(KILL_MS))) {
          throw new CheckpointFailure(
            `${this.name}: an engine is still running`
          )
        }
      }
    }
    this.opts.places.release(this.name)
    if (failures.length > 0) throw failures[0]
  }

  private async signalAll(signal: NodeJS.Signals): Promise<void> {
    for (const pid of await this.enginePids()) {
      try {
        process.kill(pid, signal)
      } catch (error) {
        // It may have exited since `ps` listed it:
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
  }

  /**
   * Call it after the device's last check: stops its engine and frees the
   * place for the group's next device. Clean-up may still start another.
   */
  async done(): Promise<void> {
    await this.settle()
    await this.stopEngine()
  }

  /**
   * An engine that stops gives its startup log the name its predecessor's
   * has. So before each one starts, the log already there gets its own.
   */
  private keepStartupLog(): void {
    const logs = path.join(this.home, '.edge-cli/logs')
    if (!fs.existsSync(logs)) return
    for (const name of fs.readdirSync(logs)) {
      if (!name.endsWith('-startup.log')) continue
      const kept = name.replace(/\.log$/, `-${++this.startupLogs}.log`)
      fs.renameSync(path.join(logs, name), path.join(logs, kept))
    }
  }

  /** The engine's logs, each with the name it is kept under. */
  engineLogs(): Array<{ path: string; name: string }> {
    const logs = path.join(this.home, '.edge-cli/logs')
    const kept = fs.existsSync(logs)
      ? fs.readdirSync(logs).map(name => path.join(logs, name))
      : []
    return [...kept, ...this.runFiles('engine-startup.log'), this.directLog]
      .filter(file => fs.existsSync(file))
      .map(file => ({
        path: file,
        name: `${this.name}-${path.basename(file)}`
      }))
  }

  /** Removes the home. The transcript stays. */
  remove(): void {
    fs.rmSync(this.home, { recursive: true, force: true })
  }
}

/** The answer itself when the command succeeded, else a failure saying why. */
export function mustSucceed(answer: CliAnswer): CliAnswer {
  if (answer.code === 0 && answer.killed !== true) return answer
  throw new CheckpointFailure(
    `${answer.command} must succeed\n  the CLI answered: ${describeAnswer(
      answer
    )}`
  )
}
