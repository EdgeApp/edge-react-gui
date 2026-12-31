// The checkout's own CLI for a scenario's `ctx.cli`, and for the check after a
// lane on a secret world (secretWorlds.ts), never one installed elsewhere:
//
//   - `buildEdgeCli` runs the checkout's `npm run build:cli` once, before the
//     run procures anything, holding the checkout's `lib/` lock so two runs
//     from one checkout never build at once, and keeps a copy of the two
//     bundles it wrote, so a later run's build cannot rewrite them under this
//     run's calls;
//   - `open` gives one scenario, or one check, a session on its stack: the
//     bundle's copy in a private directory under the checkout's `lib/`, so its
//     bare requires resolve from the checkout's `node_modules` and never walk
//     up through a shared directory such as `/tmp`, whose `node_modules` any
//     local user could plant; and a private home under `/tmp` (the engine's
//     socket lives under it, and macOS caps a socket's path at 104 bytes, which
//     the per-user temporary directory's long path can exceed), holding a data
//     directory, the stack's own `cli` pair (from its handle) as `keys.json`
//     and as `.edge-cli/stacks/<name>.json`, the file `--stack` takes a
//     stack's pairs from, and a `config.json` of the checkout's own
//     `corePlugins`, `swapPlugins` and `BETA_FEATURES`. A stack's info server
//     gives every key an empty layer, so that file is what turns on the plugins
//     that need keys, as the app's does. Each call is
//     `node <lib>/e2e-cli-…/edgeCli.js --stack <name> -d <data>
//     --timeout=270 …`, run one at a time, with no other variable of the
//     runner's than PATH, so the work and tester keys never reach it. Each
//     is written to `<runDir>/cli.log` (mode 0600) through `hide`, with each
//     sessionId's token, each key field and each value of 8 or more
//     characters the call passed hidden too (a PIN, shorter, only as a
//     `pin` field). With `answers: false`, or from `withholdAnswers()` on,
//     it holds each command and exit code and nothing of what was answered,
//     the value of each flag that names a transaction or an address
//     (`WITHHELD_FLAGS`: `--txid`, `--search-string`, `--address`, …) is
//     written as `<withheld>`, and no engine log is kept at close.
//     A key the CLI answers is hidden from then on in all the runner writes;
//   - `close` stops the session's engines, waits for them to be gone (ending
//     by pid any still there that `ps` shows running this session's engine
//     bundle; one `ps` cannot describe is waited for, never signalled),
//     keeps their logs in the run directory and, whatever failed before,
//     removes the home and the bundle's copy;
//   - `abort` does the least of that at once: it kills the session's engines
//     and calls and removes both. The check calls it when a signal ends its
//     process, and the lane when a check it cut off does not end;
//   - a run killed before its sessions close leaves them behind, engine and
//     all: a scenario's after Ctrl-C, and either's after a SIGKILL. Each home
//     records the run that opened it, and the next `buildEdgeCli` reaps the
//     sessions whose run is gone.

import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { asAppConfigFile } from '../../src/cli/engine/appConfig'
import { readRunFileAt, RUN_FILE_NAME } from '../../src/cli/engine/runFile'
import { SHUTDOWN_WAIT_MS } from '../../src/cli/engine/shutdownTiming'
import { isStackName } from '../../src/cli/engine/stackName'
import type { ApiKeyPair } from '../../src/util/apiKeyPair'
import { errorMessage } from '../../src/util/errorMessage'
import { type CliRunner, parseCliJson } from '../core/cliCalls'
import { cliErrorCode } from '../rigs/edgeCli'
import {
  type LockProcess,
  pidAlive,
  PROCESS_STARTED,
  processAlive,
  withDirLock
} from './compositions/dirLock'
import { HarnessFault } from './errors'
import type { Exec, ExecResult } from './exec'
import { hide, remember } from './redact'

/** How long the CLI's build may take. */
export const CLI_BUILD_MS = 5 * 60_000
/** How long one CLI call may take: a login or a sync waits on the stack. */
export const CLI_CALL_MS = 5 * 60_000
/**
 * The CLI's own bound on a call (its `--timeout`), a little under the
 * runner's: a request the engine is still working on, waiting on a slow
 * stack, gets nearly the runner's whole limit instead of the client's 120 s
 * default before it is answered `REQUEST_TIMEOUT`, which `cliOk` counts as
 * the product's failure. The runner's kill stays the backstop. The CLI's
 * clock starts only once its engine answers, so a call that first had to
 * start the engine (up to the client's 30 s spawn wait, more behind an
 * engine still shutting down) can still reach the runner's kill first.
 */
export const CLI_TIMEOUT_SECONDS = Math.floor((CLI_CALL_MS - 30_000) / 1000)
/** How long the reaper's `engine-stop` of an orphan's engine may take. */
const REAP_STOP_MS = 30_000
/**
 * How long a stopped engine may take to be gone: the engine's own bound on
 * its shutdown (draining requests still in flight, such as one whose call
 * the runner killed at its time limit, then logging out and closing the
 * core), and a little more, so only a wedged engine is killed.
 */
export const ENGINE_GONE_MS = SHUTDOWN_WAIT_MS + 10_000
/** How often a stopped engine is looked for. */
const ENGINE_POLL_MS = 250
/** How long `abort` waits for the processes it killed to be gone. */
const ABORT_MS = 3000

/** The file in a session's home naming the run that opened it. */
const OWNER_FILE = 'e2e-owner.json'
/** The prefix of a session's home and of its bundle's copy. */
const SESSION_PREFIX = 'e2e-cli-'

/** The two files `npm run build:cli` writes; the CLI spawns the engine beside itself. */
const BUNDLE_FILES = ['edgeCli.js', 'edgeEngine.js']

/** The plugin settings the CLI's `config.json` holds. */
export type CliAppConfig = ReturnType<typeof asAppConfigFile>

/** A scenario's or a check's CLI session: the harness's `CliRunner`, and its close. */
export interface CliSession extends CliRunner {
  close: () => Promise<void>
  /**
   * Ends the session before it answers, for a process a signal is ending or
   * a check that does not end: kills each engine and call of its bundle's
   * copy that `ps` shows, and removes the home and the copy. Nothing is
   * logged out or kept. When one may still run, the home stays for a later
   * run to reap. It blocks the whole process for at most `ABORT_MS`.
   */
  abort: () => void
  /**
   * From now on writes each call's command and exit code to `cli.log`, never
   * its answer, with the value of each flag in `WITHHELD_FLAGS` (a txid, an
   * address) as `<withheld>`, and keeps no engine log at close: what the
   * session reads next holds what nothing remembers to hide. It cannot be
   * turned back on.
   */
  withholdAnswers: () => void
}

export interface SessionOptions {
  stackName: string
  /** Where `cli.log` goes, and the engine's logs. */
  runDir: string
  key: ApiKeyPair
  /**
   * False for a session whose answers may not be written down, since they
   * hold what nothing remembers to hide, such as the other side's address in
   * a transaction. True by default.
   */
  answers?: boolean
}

export interface EdgeCli {
  open: (options: SessionOptions) => CliSession
}

/**
 * Runs one CLI call that must succeed, and answers its JSON, or nothing when
 * it printed none. An error names the command and the CLI's error code, and
 * never quotes what the CLI said.
 */
export async function cliStep(
  cli: CliRunner,
  args: string[],
  env: Record<string, string> = {}
): Promise<Record<string, unknown>> {
  const [command] = args
  const answer = await cli.run(args, env).catch((error: unknown) => {
    throw new HarnessFault(`${command} did not run: ${errorMessage(error)}`)
  })
  if (answer.killed === true)
    throw new HarnessFault(`${command} was killed at its time limit`)
  if (answer.code !== 0) {
    const code = cliErrorCode(answer)
    throw new HarnessFault(
      `${command} exited ${answer.code}${code == null ? '' : ` with ${code}`}`
    )
  }
  return (parseCliJson(answer.stdout) ?? {}) as Record<string, unknown>
}

export interface EdgeCliDeps {
  exec: Exec
  say: (line: string) => void
  /** Where a session's home goes; `/tmp` by default, else the OS temporary directory. */
  tmp?: string
  /** Signals a process by pid; `process.kill` by default. */
  kill?: (pid: number, signal?: NodeJS.Signals) => void
  /** Whether a pid is still alive; a signal-0 probe by default. */
  alive?: (pid: number) => boolean
  /**
   * A pid's command line, or undefined when it is gone or `ps` cannot tell;
   * `ps` by default.
   */
  commandOf?: (pid: number) => string | undefined
  /** Every process's pid and command line, or undefined when `ps` cannot tell; `ps` by default. */
  commands?: () => Map<number, string> | undefined
  /** Waits; a timer by default. */
  pause?: (ms: number) => Promise<void>
  /** Runs the build holding the checkout's `lib/` lock; `withDirLock` by default. */
  lock?: <T>(dir: string, fn: () => Promise<T>) => Promise<T>
  /**
   * Whether the run a session's home names still lives; by its pid and
   * start, as a lock's holder is judged, by default.
   */
  runAlive?: (owner: LockProcess) => boolean
}

/** Where sessions' homes go: `/tmp`, else the OS temporary directory. */
function sessionRoot(deps: EdgeCliDeps): string {
  return deps.tmp ?? (existsSync('/tmp') ? '/tmp' : tmpdir())
}

/**
 * Watches the engines of one bundle's copy. An engine.json outlives an
 * engine that was killed or crashed, and the OS may since have given its pid
 * to another process, so a pid is the copy's engine only while its command
 * line runs that copy's engine bundle, a path no other process has.
 */
function engineWatch(
  engineBundle: string,
  deps: EdgeCliDeps
): {
  isOurs: (pid: number) => boolean
  waitGone: (pids: number[]) => Promise<void>
} {
  const kill = deps.kill ?? ((pid, signal) => process.kill(pid, signal))
  const commandOf = deps.commandOf ?? psCommandOf
  const isOurs = (pid: number): boolean =>
    commandOf(pid)?.includes(engineBundle) === true
  /**
   * A recorded engine still to wait for: a live pid that is ours, or whose
   * command `ps` cannot tell (no `ps`, or BusyBox's, which has no `-p`).
   * Only a pid `ps` confirms is ever signalled.
   */
  const alive = (pid: number): boolean => {
    if (!(deps.alive ?? pidAlive)(pid)) return false
    const command = commandOf(pid)
    return command == null || command.includes(engineBundle)
  }
  const pause = deps.pause ?? defaultPause
  /**
   * Waits for every pid to be gone, and at the deadline kills what is left
   * that `ps` shows is ours; one it cannot describe is left alone. Each it
   * killed and each it left is said: an engine that outlived its own
   * shutdown bound is this checkout's bug, and one left running may still be
   * signed in to the stack.
   */
  const waitGone = async (pids: number[]): Promise<void> => {
    let left = pids.filter(pid => alive(pid))
    for (
      let waited = 0;
      left.length > 0 && waited < ENGINE_GONE_MS;
      waited += ENGINE_POLL_MS
    ) {
      await pause(ENGINE_POLL_MS)
      left = left.filter(pid => alive(pid))
    }
    const seconds = Math.round(ENGINE_GONE_MS / 1000)
    for (const pid of left) {
      if (isOurs(pid)) {
        try {
          kill(pid, 'SIGKILL')
        } catch {}
        deps.say(
          `the CLI engine (pid ${pid}) was still there after ${seconds} s: killed`
        )
      } else
        deps.say(
          `the CLI engine (pid ${pid}) was still there after ${seconds} s, and \`ps\` cannot confirm it is ours, so it was left running`
        )
    }
  }
  return { isOurs, waitGone }
}

const defaultPause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The run a session's home names, or undefined when it names none. */
function readOwner(
  home: string
): (LockProcess & { bin: string; stackName?: string }) | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(home, OWNER_FILE), 'utf8'))
    if (
      Number.isInteger(parsed?.pid) &&
      parsed.pid > 0 &&
      typeof parsed?.started === 'string' &&
      typeof parsed?.bin === 'string'
    )
      return {
        pid: parsed.pid,
        started: parsed.started,
        bin: parsed.bin,
        stackName: isStackName(parsed.stackName) ? parsed.stackName : undefined
      }
  } catch {}
  return undefined
}

/**
 * Whether `bin`, read from an owner file, is a session's own bundle copy: a
 * `lib/e2e-cli-…` directory of this user's. Only such a copy is run by the
 * reaper's stop or removed by it.
 */
function isSessionBin(bin: string): boolean {
  return (
    basename(bin).startsWith(SESSION_PREFIX) &&
    basename(dirname(bin)) === 'lib' &&
    ownDirectory(bin)
  )
}

/** Whether a path is a real directory (not a link) of this user's. */
function ownDirectory(path: string): boolean {
  try {
    const stat = lstatSync(path)
    return stat.isDirectory() && stat.uid === process.getuid?.()
  } catch {
    return false
  }
}

/**
 * Reaps the CLI sessions of runs that are gone: a run killed mid-scenario
 * never reaches `close`, and its engine, spawned detached, outlives it,
 * syncing a signed-in account with the stack until the account's auto-logout.
 * Only this user's homes are looked at, and only those that name their run,
 * judged as a lock's holder is. Runs that start together sweep together, so a
 * home is claimed first, by renaming it to `<home>.reaping-<pid>`: one rename
 * wins, and a home a live reaper holds is skipped. Each claimed session's
 * engine is asked to stop (not when its owner file names no stack or no
 * session copy; see `stopOrphanEngine`), then sent SIGTERM (only a pid `ps`
 * shows running the session's engine bundle) and waited for. Then the path
 * it was opened at is removed if a shutting-down engine re-created it, then
 * its bundle's copy when that is a `lib/e2e-cli-…` directory of this user's,
 * then its home. One home that cannot be reaped is said and passed over: the
 * sweep never fails a run.
 */
export async function reapOrphanSessions(deps: EdgeCliDeps): Promise<void> {
  const root = sessionRoot(deps)
  let names: string[]
  try {
    names = readdirSync(root)
  } catch {
    return
  }
  const runAlive = deps.runAlive ?? (owner => processAlive(owner))
  const kill = deps.kill ?? ((pid, signal) => process.kill(pid, signal))
  for (const name of names) {
    if (!name.startsWith(SESSION_PREFIX)) continue
    const reaper = /\.reaping-(\d+)$/.exec(name)
    if (reaper != null && pidAlive(Number(reaper[1]))) continue
    const found = join(root, name)
    if (!ownDirectory(found)) continue
    const owner = readOwner(found)
    if (owner == null || runAlive(owner)) continue
    // Where the session was opened, its engine's data directory under it,
    // also for a home a gone reaper had claimed:
    const opened = found.replace(/\.reaping-\d+$/, '')
    const home = `${opened}.reaping-${process.pid}`
    try {
      renameSync(found, home)
    } catch {
      continue // Another run claimed it first.
    }
    await stopOrphanEngine(home, join(opened, 'data'), owner, deps)
    try {
      const { isOurs, waitGone } = engineWatch(
        join(owner.bin, 'edgeEngine.js'),
        deps
      )
      const pids = enginePids(home)
      for (const pid of pids.filter(isOurs)) {
        try {
          kill(pid, 'SIGTERM')
        } catch {}
      }
      await waitGone(pids)
      // An engine still shutting down after the claim writes where it was
      // opened (a sync finishing, say), re-creating that path with no owner
      // file, which no later sweep would ever look at:
      if (ownDirectory(opened) && !existsSync(join(opened, OWNER_FILE)))
        rmSync(opened, { recursive: true, force: true })
      // The copy goes first: once the home is gone, nothing names it.
      if (isSessionBin(owner.bin))
        rmSync(owner.bin, { recursive: true, force: true })
      rmSync(home, { recursive: true, force: true })
      deps.say(
        `removed the CLI session of a run that is gone (pid ${owner.pid})`
      )
    } catch (error) {
      deps.say(
        `could not remove the CLI session ${home} of a run that is gone: ${errorMessage(
          error
        )}`
      )
    }
  }
}

/**
 * Asks an orphan's engine to stop, as `close` would have: `engine-stop` with
 * the session's own bundle, home and stack, so it needs no `ps`. The home is
 * the claimed one, where the engine's run file and socket moved with it, but
 * `-d` names the data directory where the engine booted: the client finds its
 * engine by a profile hashed from that path, which canonicalizes the same with
 * the home renamed away, since `canonicalDirectory` keeps the missing parts as
 * they were written. Nothing is asked of a session whose owner file names no
 * stack, or whose bundle is gone or not a session copy; a stop that fails is
 * said. SIGTERM follows every stop but reaches only a pid `ps` confirms, so on
 * a host whose `ps` cannot describe the engine, those sessions are only
 * waited for.
 */
async function stopOrphanEngine(
  home: string,
  bootedData: string,
  owner: { bin: string; stackName?: string },
  deps: EdgeCliDeps
): Promise<void> {
  const script = join(owner.bin, 'edgeCli.js')
  if (
    owner.stackName == null ||
    !isSessionBin(owner.bin) ||
    !existsSync(script)
  )
    return
  const answer = await deps
    .exec(
      process.execPath,
      [
        script,
        '--stack',
        owner.stackName,
        '-d',
        bootedData,
        '--no-spawn',
        'engine-stop'
      ],
      {
        cwd: home,
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
        timeoutMs: REAP_STOP_MS
      }
    )
    .catch((error: unknown) => errorMessage(error))
  if (typeof answer === 'string' || answer.code !== 0)
    deps.say(
      `could not ask the engine of a run that is gone to stop (${
        typeof answer === 'string'
          ? answer
          : answer.killed != null
          ? 'killed at its time limit'
          : `exit ${answer.code}`
      })`
    )
}

/** The last lines of a failed child's output, for its error. */
function tailOf(answer: ExecResult): string {
  const text = `${answer.stdout}\n${answer.stderr}`.trim().split('\n')
  return hide(text.slice(-12).join('\n'))
}

const defaultLock = async <T>(dir: string, fn: () => Promise<T>): Promise<T> =>
  await withDirLock(dir, async () => await fn(), {
    label: 'the CLI build',
    step: 'its npm run build:cli',
    // The build is a process group of its own, which a Ctrl-C of the
    // runner does not reach, so the lock lives while it does:
    children: true,
    holdMs: CLI_BUILD_MS
  })

/** Builds the checkout's CLI and answers it; a failed build is a fault. */
export async function buildEdgeCli(
  checkout: string,
  deps: EdgeCliDeps
): Promise<EdgeCli> {
  // First, whatever this checkout's config: reaping needs only this user's
  // homes, and a refused setup must not leave a killed run's engine syncing.
  await reapOrphanSessions(deps)
  const appConfig = cliAppConfig(checkout)
  // Without corePlugins the CLI turns on only the plugins that need no keys,
  // and core drops a wallet whose plugin is off before the CLI sees it: no
  // answer could then tell a wallet missing for the setup from one the app
  // lost, so the setup is refused here. Only a missing `corePlugins` is: one
  // that turns a plugin off passes, and a scenario that needs a plugin
  // checks it with the `cliRequirePlugins` rig.
  if (appConfig?.corePlugins == null) {
    const file = join(checkout, 'config.json')
    throw new HarnessFault(
      `${
        appConfig == null ? `there is no ${file}` : `${file} has no corePlugins`
      }: the CLI would turn on only the plugins that need no keys, and would not see a world's wallets`
    )
  }
  const lib = join(checkout, 'lib')
  mkdirSync(lib, { recursive: true })
  const bundle = await (deps.lock ?? defaultLock)(lib, async () => {
    deps.say('building the CLI from this checkout (npm run build:cli)')
    const built = await deps.exec('npm', ['run', '-s', 'build:cli'], {
      cwd: checkout,
      timeoutMs: CLI_BUILD_MS,
      group: true
    })
    if (built.code !== 0)
      throw new HarnessFault(
        `npm run build:cli failed (exit ${built.code}):\n${tailOf(built)}`
      )
    const files: Record<string, Buffer> = {}
    for (const name of BUNDLE_FILES) {
      const file = join(lib, name)
      if (!existsSync(file))
        throw new HarnessFault(`npm run build:cli wrote no ${file}`)
      files[name] = readFileSync(file)
    }
    return files
  })
  return {
    open: options => openSession(bundle, appConfig, lib, options, deps)
  }
}

/**
 * The fields of the checkout's `config.json` the CLI reads, through the
 * CLI's own cleaner: which plugins it turns on, and with what. A missing
 * file answers undefined; one that cannot be read, does not parse or has a
 * field of the wrong type is a fault naming the file, without quoting it
 * (it holds keys).
 */
export function cliAppConfig(
  checkout: string
): Partial<CliAppConfig> | undefined {
  const file = join(checkout, 'config.json')
  if (!existsSync(file)) return undefined
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    throw new HarnessFault(`${file} cannot be read: ${errorMessage(error)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // Not the parser's message: it quotes the text, which holds keys.
    throw new HarnessFault(`${file} is not valid JSON`)
  }
  let cleaned: CliAppConfig
  try {
    cleaned = asAppConfigFile(parsed)
  } catch (error) {
    throw new HarnessFault(
      `${file} does not fit the CLI's config.json: ${errorMessage(error)}`
    )
  }
  const out: Partial<CliAppConfig> = {}
  if (cleaned.corePlugins != null) out.corePlugins = cleaned.corePlugins
  if (cleaned.swapPlugins != null) out.swapPlugins = cleaned.swapPlugins
  if (cleaned.BETA_FEATURES != null) out.BETA_FEATURES = cleaned.BETA_FEATURES
  return out
}

/**
 * A `sessionId` is the bearer credential of the engine's account routes, so
 * the transcript keeps only its prefix.
 */
export function hideSessions(text: string): string {
  return text.replace(/\bsess_[1-9A-HJ-NP-Za-km-z]+/g, 'sess_<hidden>')
}

/**
 * Answer fields that hold a secret, as the CLI's JSON names them: every
 * field named `…Key` (an account's `loginKey`, `recoveryKey`, `otpKey`,
 * `pin2Key`, `dataKey` and `syncKey`, and a wallet's `bitcoinKey` and the
 * like), a bare `key` (`get-display-private-key`'s seed), `otpResetToken`,
 * and `pin`. A PIN is too short for `remember`. A value also ends with its
 * line, for an answer cut off inside it.
 */
const KEY_FIELD =
  /("(?:[A-Za-z0-9]*Key|key|otpResetToken|pin)"\s*:\s*)"([^"\n]*)(?:"|$)/gm

/** Hides the value of every key field in a JSON answer. */
export function hideKeyFields(text: string): string {
  return text.replace(KEY_FIELD, '$1"<hidden>"')
}

/**
 * Remembers the value of every key field in a JSON answer, so `hide` removes
 * it wherever else it turns up: a scenario may type a key on a phone, and a
 * failed step quotes what it typed.
 */
function rememberKeyFields(text: string): void {
  for (const [, , value] of text.matchAll(KEY_FIELD)) remember(value)
}

/**
 * A pid's command line, through `ps`, or undefined when it is gone or `ps`
 * cannot tell (no `ps`, or BusyBox's, which has no `-p`). Whole: procps-ng
 * cuts the line to `$COLUMNS` even into a pipe, which would drop the bundle
 * path every check here looks for, so `-ww` and no `COLUMNS`.
 */
export function psCommandOf(pid: number): string | undefined {
  const { COLUMNS, ...env } = process.env
  try {
    const line = execFileSync(
      'ps',
      ['-ww', '-o', 'command=', '-p', String(pid)],
      { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim()
    return line === '' ? undefined : line
  } catch {
    return undefined
  }
}

/** Every process's command line by its pid, whole as `psCommandOf`'s are, or undefined when `ps` cannot tell. */
export function psCommands(): Map<number, string> | undefined {
  const { COLUMNS, ...env } = process.env
  try {
    const lines = execFileSync('ps', ['-axww', '-o', 'pid=,command='], {
      encoding: 'utf8',
      env,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    }).split('\n')
    const commands = new Map<number, string>()
    for (const line of lines) {
      const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? []
      if (pid != null) commands.set(Number(pid), command)
    }
    return commands
  } catch {
    return undefined
  }
}

/** The pids of the engines a session's home recorded in their `engine.json`. */
export function enginePids(home: string): number[] {
  const runs = join(home, '.edge-cli', 'run')
  if (!existsSync(runs)) return []
  const pids: number[] = []
  for (const profile of readdirSync(runs)) {
    const pid = readRunFileAt(join(runs, profile, RUN_FILE_NAME))?.pid
    if (pid != null && Number.isInteger(pid) && pid > 0) pids.push(pid)
  }
  return pids
}

/**
 * The flags whose values name a wallet's transactions or addresses: a
 * session that withholds answers logs each of their values as `<withheld>`,
 * since a standing wallet's are real and nothing remembers to hide them.
 */
export const WITHHELD_FLAGS: readonly string[] = [
  'txid',
  'search-string',
  'address',
  'addresses',
  'public-address',
  'destination-address',
  'uri',
  // The cursor of query-transactions, base64 of a transaction id and a wallet
  // id. This checkout's CLI has no such command yet: it comes with the branch
  // paul/txDatabaseCli, and the flag is withheld ahead of it.
  'after'
]

/**
 * The arguments as a withholding session logs them: each withheld flag's
 * value hidden, whether it is spelled `--flag=value` or `--flag value`.
 */
export function withheldArgs(args: readonly string[]): string[] {
  return args.map((arg, index) => {
    const match = /^--([a-z-]+)=/.exec(arg)
    if (match != null && WITHHELD_FLAGS.includes(match[1]))
      return `--${match[1]}=<withheld>`
    const flag = /^--([a-z-]+)$/.exec(args[index - 1] ?? '')
    return flag != null &&
      WITHHELD_FLAGS.includes(flag[1]) &&
      !arg.startsWith('--')
      ? '<withheld>'
      : arg
  })
}

/** Output and its trailing newline: nothing for nothing. */
function lineEnded(text: string): string {
  return text === '' || text.endsWith('\n') ? text : `${text}\n`
}

function openSession(
  bundle: Record<string, Buffer>,
  appConfig: Partial<CliAppConfig>,
  lib: string,
  options: SessionOptions,
  deps: EdgeCliDeps
): CliSession {
  // Turned off once, by the option or by `withholdAnswers`, never on again:
  let answers = options.answers ?? true
  const home = mkdtempSync(join(sessionRoot(deps), SESSION_PREFIX))
  const data = join(home, 'data')
  const log = join(options.runDir, 'cli.log')
  let bin: string | undefined
  try {
    // Inside the checkout, so Node's search for the bundles' externals
    // reaches `<checkout>/node_modules` before any shared ancestor:
    bin = mkdtempSync(join(lib, SESSION_PREFIX))
    // So a later run can reap this session if this one dies before closing it:
    writeFileSync(
      join(home, OWNER_FILE),
      JSON.stringify({
        pid: process.pid,
        started: PROCESS_STARTED.toISOString(),
        bin,
        stackName: options.stackName
      }),
      { mode: 0o600 }
    )
    mkdirSync(data, { recursive: true, mode: 0o700 })
    for (const [name, bytes] of Object.entries(bundle))
      writeFileSync(join(bin, name), bytes, { mode: 0o600 })
    // The stack's own `cli` pair, in the file `--stack` reads a stack's
    // pairs from (src/cli/engine/stackKeys.ts), and as `keys.json`, so the
    // key the session signs with is named here, not left to a default:
    const stackKeysDir = join(home, '.edge-cli', 'stacks')
    mkdirSync(stackKeysDir, { recursive: true, mode: 0o700 })
    writeFileSync(
      join(stackKeysDir, `${options.stackName}.json`),
      JSON.stringify({
        name: options.stackName,
        apiKeys: { cli: options.key }
      }),
      { mode: 0o600 }
    )
    writeFileSync(
      join(home, 'keys.json'),
      JSON.stringify({
        edgeApiKey: options.key.apiKey,
        edgeApiSecret: options.key.apiSecret
      }),
      { mode: 0o600 }
    )
    writeFileSync(join(home, 'config.json'), JSON.stringify(appConfig), {
      mode: 0o600
    })
    writeFileSync(log, '', { flag: 'a', mode: 0o600 })
    chmodSync(log, 0o600)
  } catch (error) {
    if (bin != null) rmSync(bin, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    throw error
  }
  const binDir = bin
  const redact = (text: string): string =>
    hideKeyFields(hideSessions(hide(text)))
  const transcript = (text: string): void => {
    appendFileSync(log, redact(text))
  }
  const env = (extra: Record<string, string>): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    ...extra
  })
  const call = async (
    args: string[],
    extra: Record<string, string>
  ): Promise<ExecResult> => {
    for (const value of Object.values(extra)) remember(value)
    const answer = await deps.exec(
      process.execPath,
      [
        join(binDir, 'edgeCli.js'),
        '--stack',
        options.stackName,
        '-d',
        data,
        `--timeout=${CLI_TIMEOUT_SECONDS}`,
        ...args
      ],
      { cwd: home, env: env(extra), timeoutMs: CLI_CALL_MS }
    )
    rememberKeyFields(answer.stdout)
    rememberKeyFields(answer.stderr)
    const said = answers
      ? `${lineEnded(answer.stdout)}${lineEnded(answer.stderr)}`
      : ''
    // The command, its answer and its exit, in one append:
    transcript(
      `$ edge-cli ${(answers ? args : withheldArgs(args)).join(' ')}${
        Object.keys(extra).length > 0
          ? `   (with ${Object.keys(extra).sort().join(', ')})`
          : ''
      }\n${said}[exit ${answer.code}${
        answer.killed != null ? ', killed at its time limit' : ''
      }]\n\n`
    )
    return answer
  }

  // One call at a time: calls share the home's session file, and each is
  // logged whole.
  let queue: Promise<unknown> = Promise.resolve()
  const serial = async <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn)
    queue = next.catch(() => {})
    return await next
  }

  const kill = deps.kill ?? ((pid, signal) => process.kill(pid, signal))
  const pause = deps.pause ?? defaultPause
  const { isOurs, waitGone } = engineWatch(join(binDir, 'edgeEngine.js'), deps)

  /**
   * The engines' own logs, redacted, kept beside cli.log: the log directory,
   * and the startup log of an engine that crashed or never booted, which is
   * left in its run directory rather than moved into the logs.
   */
  const keepEngineLogs = (): void => {
    const kept = join(options.runDir, 'cli-engine-logs')
    const keep = (from: string, name: string): void => {
      try {
        const text = readFileSync(from, 'utf8')
        mkdirSync(kept, { recursive: true, mode: 0o700 })
        writeFileSync(join(kept, name), redact(text), { mode: 0o600 })
      } catch (error) {
        deps.say(
          `could not keep the CLI engine log ${name}: ${errorMessage(error)}`
        )
      }
    }
    const logs = join(home, '.edge-cli', 'logs')
    if (existsSync(logs))
      for (const name of readdirSync(logs)) keep(join(logs, name), name)
    const runs = join(home, '.edge-cli', 'run')
    if (existsSync(runs))
      for (const profile of readdirSync(runs)) {
        const startup = join(runs, profile, 'engine-startup.log')
        if (existsSync(startup)) keep(startup, `engine-${profile}-startup.log`)
      }
  }

  const removeHome = async (): Promise<void> => {
    for (let tries = 0; ; ++tries) {
      try {
        // The copy goes first: once the home is gone, nothing names it.
        rmSync(binDir, { recursive: true, force: true })
        rmSync(home, { recursive: true, force: true })
        return
      } catch (error) {
        if (tries >= 4) throw error
        await pause(ENGINE_POLL_MS)
      }
    }
  }

  /**
   * Kills what runs this copy of the bundle, and looks again until nothing
   * does: a call that was starting an engine may have started it since, and
   * no file names that engine yet. Answers whether nothing is left.
   */
  const killAll = (): boolean => {
    const scripts = BUNDLE_FILES.map(name => join(binDir, name))
    for (const ends = Date.now() + ABORT_MS; Date.now() < ends; ) {
      const commands = (deps.commands ?? psCommands)()
      if (commands == null) return false
      const ours = [...commands].filter(([, command]) =>
        scripts.some(script => command.includes(script))
      )
      if (ours.length === 0) return true
      for (const [pid] of ours) {
        try {
          kill(pid, 'SIGKILL')
        } catch {}
      }
      // Synchronous, so a signal handler can run it before the process ends.
      // The wait blocks the whole process, for at most ABORT_MS in all: no
      // matter when a signal is ending it, and for the lane that cut off a
      // check, nothing it still has to do (take the stack down, write
      // lane.json) is that pressed for time.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    }
    return false
  }

  let closed = false
  return {
    async run(args, extra) {
      if (closed) throw new HarnessFault('the CLI session is closed')
      const { code, stdout, stderr, killed } = await serial(
        async () => await call(args, extra)
      )
      return killed == null
        ? { code, stdout, stderr }
        : { code, stdout, stderr, killed: true }
    },
    async close() {
      if (closed) return
      closed = true
      await queue
      try {
        const started = enginePids(home)
        if (started.length === 0) return
        // Sent whenever the home records an engine: the stop reaches the
        // profile's socket and needs no pid, so it works where `ps` cannot
        // confirm one. A stop that answers is not yet an engine that is
        // gone: it logs out and closes the core after, writing under the
        // home. So every engine the home recorded is waited for, and one
        // that did not stop on request is ended by its pid, when `ps` shows
        // it is ours.
        // --no-spawn: a stop that finds no engine answering must not boot
        // one on the stack only to stop it.
        const stopped = await call(['--no-spawn', 'engine-stop'], {}).catch(
          (error: unknown): ExecResult => {
            // The stop could not run or its transcript line could not be
            // written (ENOSPC): said, then treated as a stop that failed, so
            // its engines `ps` shows are ours are sent SIGTERM, the same
            // request again.
            deps.say(`the CLI engine stop failed: ${errorMessage(error)}`)
            return { code: 1, stdout: '', stderr: '' }
          }
        )
        for (const pid of enginePids(home)) {
          if (!started.includes(pid)) started.push(pid)
        }
        if (stopped.code !== 0) {
          for (const pid of started.filter(isOurs)) {
            try {
              kill(pid, 'SIGTERM')
            } catch {}
          }
        }
        await waitGone(started)
      } finally {
        // A log that cannot be kept never leaves the home, and its keys,
        // behind:
        try {
          if (answers) keepEngineLogs()
        } catch (error) {
          deps.say(
            `could not keep the CLI engine's logs: ${errorMessage(error)}`
          )
        }
        await removeHome()
      }
    },
    withholdAnswers() {
      answers = false
    },
    abort() {
      closed = true
      if (!killAll()) {
        deps.say(
          `a process of the CLI session ${home} may still run, so the next CLI build removes it`
        )
        return
      }
      rmSync(binDir, { recursive: true, force: true, maxRetries: 3 })
      rmSync(home, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
