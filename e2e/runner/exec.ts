// Child processes, by one contract: `exec(file, args, { input, cwd, env })`
// answers `{ code, stdout, stderr }` and never throws. A spawn failure answers
// code 127. Scripts and secrets travel on stdin, never in argv.
//
// `relayRemote` reaches a Mason test machine by its id alone, through the
// `mason` binary's `ssh` and `scp` (masonCli.ts) on the work key (`relayEnvOf`): no
// address, no key file.

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Readable } from 'node:stream'

import { noteChild, pidAlive } from './compositions/dirLock'
import { Blocked, HarnessFault } from './errors'
import type { MasonTarget } from './mason'
import { masonCliBin } from './masonCli'

export interface ExecResult {
  code: number
  stdout: string
  stderr: string
  /**
   * Set when a limit ran out and the child was killed: `gone` once it is
   * (with `group`, once every process of its group is), `lingering` when a
   * process of its group was still there GROUP_EXIT_MS after the kill.
   */
  killed?: 'gone' | 'lingering'
}

export interface ExecOptions {
  input?: string | Buffer
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** How long the child may run in all. */
  timeoutMs?: number
  /** How long the child may go with nothing written to stdout or stderr. */
  idleMs?: number
  /**
   * Runs the child as the leader of a process group of its own, so that a
   * limit kills every process it started too (git maintenance's gc and
   * repack), and a killed child is answered once they are all gone. The
   * group is not the terminal's: a Ctrl-C of the runner does not reach it.
   */
  group?: boolean
}

export type Exec = (
  file: string,
  args: string[],
  options?: ExecOptions
) => Promise<ExecResult>

/**
 * How long a child that exited on its own may still hold its call for its
 * output. A process it started (an ssh master, say) may keep its stdout or
 * stderr open for long after; the call is answered with what came by then.
 */
export const EXIT_DRAIN_MS = 500

/** How long a killed child's process group is waited for to be gone. */
export const GROUP_EXIT_MS = 5000

/** Whether a process group is gone by GROUP_EXIT_MS from now. */
async function groupGone(group: number): Promise<boolean> {
  const ends = Date.now() + GROUP_EXIT_MS
  while (pidAlive(-group)) {
    if (Date.now() >= ends) return false
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return true
}

/**
 * Runs a child process, answering its exit code and output. A child that
 * outlives `timeoutMs`, or goes `idleMs` with nothing written to stdout or
 * stderr, is killed, and its stderr ends by saying which. A killed child is
 * answered as soon as it exits (with `group`, once its process group is
 * gone), and one that exits on its own within EXIT_DRAIN_MS, with what it
 * wrote by then: a process it started (git's ssh, say) may hold its output
 * open for long after, and is left behind. So the limits bound the whole
 * call, whatever its child started. A child
 * started under a clone's lock is recorded in it, with the moment
 * `timeoutMs` ends it (dirLock.ts's noteChild).
 */
export const execFile: Exec = async (file, args, options = {}) =>
  await new Promise(resolve => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: options.group === true
    })
    noteChild(child.pid, options.timeoutMs)
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let timer: NodeJS.Timeout | undefined
    let idle: NodeJS.Timeout | undefined
    let drain: NodeJS.Timeout | undefined
    let timeoutNote = ''
    let killed = false
    let exited = false
    let settled = false
    const stopTimers = (): void => {
      clearTimeout(timer)
      clearTimeout(idle)
      clearTimeout(drain)
    }
    const settle = (
      code: number | null,
      gone: ExecResult['killed'] = 'gone'
    ): void => {
      if (settled) return
      settled = true
      stopTimers()
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8') + timeoutNote,
        ...(killed ? { killed: gone } : {})
      })
    }
    // Stops waiting for the pipes a process the child started may still
    // hold, and answers:
    const finish = (code: number | null, gone?: ExecResult['killed']): void => {
      child.stdout.destroy()
      child.stderr.destroy()
      settle(code, gone)
    }
    const kill = (note: string): void => {
      if (killed) return
      killed = true
      timeoutNote = `\n${note}\n`
      if (options.group === true && child.pid != null) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {}
      } else child.kill('SIGKILL')
    }
    const { timeoutMs, idleMs } = options
    if (timeoutMs != null) {
      timer = setTimeout(() => {
        kill(`${file} timed out after ${timeoutMs} ms`)
      }, timeoutMs)
    }
    // Each chunk of output starts the idle time again:
    const active = (): void => {
      if (idleMs == null || settled || exited) return
      clearTimeout(idle)
      idle = setTimeout(() => {
        kill(`${file} wrote nothing for ${idleMs} ms`)
      }, idleMs)
    }
    active()
    child.stdout.on('data', (chunk: Buffer) => {
      stdout.push(chunk)
      active()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr.push(chunk)
      active()
    })
    child.on('error', error => {
      if (settled) return
      settled = true
      stopTimers()
      resolve({ code: 127, stdout: '', stderr: String(error.message) })
    })
    child.on('exit', code => {
      exited = true
      if (killed) {
        if (options.group !== true || child.pid == null) {
          finish(code)
          return
        }
        // Answered once the processes of its group are gone too:
        const { pid } = child
        groupGone(pid).then(
          gone => {
            if (!gone)
              timeoutNote += `${file}'s process group ${pid} still ran ${GROUP_EXIT_MS} ms after it was killed\n`
            finish(code, gone ? 'gone' : 'lingering')
          },
          () => undefined
        )
        return
      }
      // Exited on its own: its pipes are read until they close, or for
      // EXIT_DRAIN_MS and one more poll (which reads what it left in them).
      stopTimers()
      drain = setTimeout(() => {
        setImmediate(() => {
          finish(code)
        })
      }, EXIT_DRAIN_MS)
    })
    // A killed child is answered on its exit (above), never on its close:
    child.on('close', code => {
      if (!killed) settle(code)
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(options.input ?? '')
  })

/**
 * Runs a child process on this terminal (stdin, stdout and stderr its own),
 * answering its exit code; a spawn failure answers 127. For `stack ssh`.
 */
export const execInherit = async (
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<number> =>
  await new Promise(resolve => {
    const child = spawn(file, args, { env, stdio: 'inherit' })
    child.on('error', () => {
      resolve(127)
    })
    child.on('close', code => {
      resolve(code ?? 1)
    })
  })

/**
 * Runs a child process, handing each line of its stdout and stderr to `line`
 * as it is written, and answers its exit code after the last one. A spawn
 * failure is a line and code 127, and a signal that killed the child is a
 * last line and code 1. `stop` sends the child SIGTERM when it aborts, and the
 * answer still waits for its end. For `lanes run`.
 */
export const execLines = async (
  file: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; stop?: AbortSignal },
  line: (text: string) => void
): Promise<number> =>
  await new Promise(resolve => {
    const { stop, ...spawning } = options
    const child = spawn(file, args, {
      ...spawning,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const terminate = (): void => {
      child.kill('SIGTERM')
    }
    stop?.addEventListener('abort', terminate)
    // A child that could not start for want of a file descriptor has no pipes,
    // whatever their types say:
    const pipes = [child.stdout, child.stderr].filter(
      (pipe: Readable | null | undefined): pipe is Readable => pipe != null
    )
    // What each pipe has written of a line it has not ended:
    const rests = pipes.map(pipe => {
      const rest = { text: '' }
      pipe.setEncoding('utf8')
      pipe.on('data', (chunk: string) => {
        const lines = (rest.text + chunk).split(/\r?\n/)
        rest.text = lines.pop() ?? ''
        lines.forEach(text => {
          line(text)
        })
      })
      return rest
    })
    let drain: NodeJS.Timeout | undefined
    const settle = (code: number, last?: string): void => {
      clearTimeout(drain)
      stop?.removeEventListener('abort', terminate)
      for (const { text } of rests) if (text !== '') line(text)
      if (last != null) line(last)
      resolve(code)
    }
    let spawned = true
    child.on('error', error => {
      spawned = false
      line(error.message)
      settle(127)
    })
    // As for execFile, a process the child started may hold its output open:
    child.on('exit', () => {
      drain = setTimeout(() => {
        setImmediate(() => {
          for (const pipe of pipes) pipe.destroy()
        })
      }, EXIT_DRAIN_MS)
    })
    child.on('close', (code, signal) => {
      if (spawned)
        settle(code ?? 1, signal == null ? undefined : `killed by ${signal}`)
    })
  })

/**
 * A line as a terminal shows it: one a progress meter redrew with `\r`
 * shows only its last state.
 */
const shown = (line: string): string =>
  line
    .split('\r')
    .filter(part => part.trim() !== '')
    .slice(-1)[0] ?? ''

/**
 * Throws when a command failed, naming it without its arguments, with the
 * last lines it wrote as a terminal shows them.
 */
export function mustSucceed(
  what: string,
  result: ExecResult,
  options: { lines?: number } = {}
): string {
  if (result.code !== 0) {
    const { lines } = options
    if (lines == null) {
      const tail = (result.stderr !== '' ? result.stderr : result.stdout)
        .trim()
        .split('\n')
        .map(shown)
        .slice(-5)
      throw new Error(
        `${what} failed (exit ${result.code}): ${tail.join(' / ')}`
      )
    }
    // A script's failure: the last lines of both streams, one per line.
    const tail = `${result.stdout}\n${result.stderr}`
      .trim()
      .split('\n')
      .map(shown)
      .slice(-lines)
      .join('\n')
    throw new Error(`${what} failed (exit ${result.code}):\n${tail}`)
  }
  return result.stdout
}

export interface Remote {
  /** Runs a command as root, with `input` on its stdin. */
  ssh: (command: string, input?: string | Buffer) => Promise<ExecResult>
  /** Copies a local file to a machine path. */
  copyTo: (localPath: string, remotePath: string) => Promise<ExecResult>
  /** Mirrors a local directory into a machine directory. */
  syncTo: (localDir: string, remoteDir: string) => Promise<ExecResult>
  /** Copies a machine file back to a local path. */
  copyBack: (remotePath: string, localPath: string) => Promise<ExecResult>
  /** Waits until ssh answers, up to `tries` attempts. */
  waitForSsh: (tries: number, pause: () => Promise<void>) => Promise<void>
}

/** A Mason test machine's id, as Mason names one. */
export const MACHINE_ID = /^tm-[a-z2-7]{10}$/

/**
 * The environment the `mason` binary runs with: the caller's, with
 * MASON_URL, MASON_PIN and MASON_API_KEY from the resolved work target
 * (whether it came from the variables or a `mason login` target), and
 * MASON_TARGET, MASON_CONFIG and MASON_SECRETS_KEY cleared. The CLI reads a
 * target before MASON_URL, so the relay always uses the owner's work key on
 * the one master, and it never sees the tester key.
 */
export function relayEnvOf(
  target: MasonTarget,
  base: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const {
    MASON_TARGET: _target,
    MASON_CONFIG: _config,
    MASON_SECRETS_KEY: _tester,
    MASON_PIN: _pin,
    ...env
  } = base
  env.MASON_URL = target.origin
  env.MASON_API_KEY = target.key
  if (target.pin != null) env.MASON_PIN = target.pin
  return env
}

export interface RelayOptions {
  /** Resolves the `mason` binary (masonCli.ts's, by default). */
  masonBin?: () => Promise<string>
  /** Where the `mason ssh-config` block is written (a new temporary directory by default). */
  blockDir?: () => string
}

/**
 * The `Remote` of Mason test machine `machineId`, through Mason's SSH
 * relay: `ssh` is `mason ssh <id> -- <command>`, `copyTo` and `copyBack`
 * are `mason scp`, and `syncTo` is rsync over `ssh -F <block>`, the block
 * `mason ssh-config` prints, written once. Its destination names the
 * machine as both user and host (`<id>@<id>:<dir>/`): the block names no
 * User for an OpenSSH older than 10.2, and the relay takes only the machine
 * id as the login.
 */
export function relayRemote(
  machineId: string,
  relayEnv: NodeJS.ProcessEnv,
  exec: Exec,
  options: RelayOptions = {}
): Remote {
  if (!MACHINE_ID.test(machineId))
    throw new Blocked(`${machineId} is not a Mason test machine id`)
  const masonBin =
    options.masonBin ?? (async () => await masonCliBin({ env: relayEnv }))
  const blockDir =
    options.blockDir ?? (() => mkdtempSync(join(tmpdir(), 'edge-e2e-relay-')))
  const mason = async (
    args: string[],
    input?: string | Buffer
  ): Promise<ExecResult> =>
    await exec(await masonBin(), args, { input, env: relayEnv })
  let block: Promise<string> | undefined
  const blockPath = async (): Promise<string> => {
    if (block == null) {
      block = (async () => {
        const text = mustSucceed(
          'mason ssh-config',
          await mason(['ssh-config'])
        )
        const path = join(blockDir(), 'ssh-config')
        writePrivate(path, text)
        return path
      })()
      block.catch(() => {
        block = undefined
      })
    }
    return await block
  }
  const ssh = async (
    command: string,
    input?: string | Buffer
  ): Promise<ExecResult> =>
    await mason(['ssh', machineId, '--', command], input)
  return {
    ssh,
    copyTo: async (localPath, remotePath) =>
      await mason(['scp', localPath, `${machineId}:${remotePath}`]),
    syncTo: async (localDir, remoteDir) => {
      const path = await blockPath()
      // rsync splits -e on spaces and honours quotes, but not a backslash:
      if (path.includes("'"))
        throw new Blocked(
          `the ssh-config block's path ${path} contains a quote, which rsync's remote-shell option cannot carry`
        )
      return await exec(
        'rsync',
        [
          '-a',
          '--delete',
          '--exclude',
          'node_modules',
          '-e',
          ['ssh', '-F', path].map(part => `'${part}'`).join(' '),
          `${localDir.replace(/\/$/, '')}/`,
          `${machineId}@${machineId}:${remoteDir.replace(/\/$/, '')}/`
        ],
        { env: relayEnv }
      )
    },
    copyBack: async (remotePath, localPath) =>
      await mason(['scp', `${machineId}:${remotePath}`, localPath]),
    waitForSsh: async (tries, pause) => {
      let last: ExecResult | undefined
      for (let i = 0; i < tries; ++i) {
        last = await ssh('true')
        if (last.code === 0) return
        if (last.code === 127)
          throw new HarnessFault(
            `could not run mason to reach ${machineId}: ${last.stderr.trim()}`
          )
        await pause()
      }
      throw new HarnessFault(
        `${machineId} never answered through mason ssh: ${(
          last?.stderr ?? ''
        ).trim()}`
      )
    }
  }
}

/** Quotes a string for a POSIX shell. */
export function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`
}

/** Writes a file at mode 0600 atomically, making its directory 0700. */
export function writePrivate(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.new`
  writeFileSync(temporary, text, { mode: 0o600 })
  renameSync(temporary, path)
}
