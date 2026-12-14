// A directory's lock, `<dir>/edge-e2e.lock`, shared by every run on a
// machine, whichever checkout or worktree started it.
//
// Four things use it, each naming what it locks and what the holder does
// for its lines: the module cache's bare clones (cache.ts's `locked`, around
// each git command that writes to a clone or reaches origin from it); two
// kinds of claim, through cache.ts's `claim`: a composition's (compose.ts,
// from finding no build until it is requested) and a local pack's tarball
// (localPack.ts, from its first look at the dev Space through the upload);
// and a build's download directory (apps.ts).
//
// The lock is a file made by exclusive create (a hard link of a file already
// written, so it is never seen half written) holding the run id, the pid and
// when that process started. A run waits for it, polling at least once a
// second with jitter, and blocks, naming the run that holds it, when the wait
// runs out. A holder whose step has a time limit names in the lock when that
// step must end at the latest (`until`), and a waiter's wait runs on from
// then while the holder lives, so a step may run as long as its limit
// allows. A lock whose holder is gone is taken over: its pid is dead, or
// the pid now names a process that started later than the one the lock
// names (a reboot or a wrapped pid space reused it). A clone's lock also
// records each child process its step runs (git), and stays live while that
// child does, so an orphaned git is never joined by another.
//
// The lock is not re-entrant: a flow that holds a directory's lock and asks
// for it again (directly, or from promises it started) is a fault, thrown at
// once, rather than a step that would skip the lock or wait on itself.

import { AsyncLocalStorage } from 'node:async_hooks'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  linkSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import { base16 } from 'rfc4648'

import { Blocked, HarnessFault } from '../errors'

export const LOCK_FILE = 'edge-e2e.lock'

/**
 * How long a run waits for another run's clone lock, or, while the holder
 * lives, past the moment its lock names for its git step's end (`until`).
 */
export const LOCK_WAIT_MS = 10 * 60 * 1000

/**
 * The longest a waiting run goes without looking at the lock again. Each
 * wait is drawn between a quarter of this and all of it, so waiters never
 * wake in step.
 */
export const LOCK_POLL_MS = 1000

/** A process a lock names: its pid, and when it started (ISO), when known. */
export interface LockProcess {
  pid: number
  started?: string
}

export interface LockHolder extends LockProcess {
  runId: string
  /** When the lock was taken (ISO). */
  at: string
  /** The child process the holder's step runs, while it runs (clone locks). */
  child?: LockProcess
  /**
   * When the holder's step must end at the latest (ISO), when it has a time
   * limit: a git step's start plus its `timeoutMs` (noteChild), or the lock's
   * `at` plus its use's `holdMs`. A waiter's own wait is counted on from
   * then, while the holder lives.
   */
  until?: string
}

/** What a lock is for, in its wait and Blocked lines. */
export interface LockUse {
  /** What is locked: "module cache", "build 42", "composition ab12cd34". */
  label: string
  /** What the holder is doing: "its git step", "its download". */
  step: string
  /** Whether the lock records the child processes its step runs. */
  children?: boolean
  /** How long the holder's step may run in all, noted in the lock as `until`. */
  holdMs?: number
}

export interface LockOptions {
  waitMs?: number
  pollMs?: number
  /** The run that takes the lock (default: this process's run, see setLockRunId). */
  runId?: string
  pid?: number
  now?: () => Date
  pause?: (ms: number) => Promise<void>
  /** Whether a holder's process (or its child) still lives (default: holderAlive). */
  alive?: (holder: LockHolder) => boolean
  /** When a process started, for the default `alive` (default: processStarted). */
  started?: (pid: number) => number | undefined
  /** A number in [0, 1) for the wait's jitter (default Math.random). */
  random?: () => number
  say?: (line: string) => void
}

let currentRunId: string | undefined

/**
 * Names the run every lock and claim this process takes is held for, and
 * the build download's part file (a run sets it when it starts).
 */
export function setLockRunId(runId: string | undefined): void {
  currentRunId = runId
}

/** The run id a lock of this process names. */
export const lockRunId = (): string => currentRunId ?? `pid-${process.pid}`

const errorCode = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException)?.code

/** Whether a process is alive: signal 0 reaches it, or it exists under another user. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errorCode(error) === 'EPERM'
  }
}

/**
 * When a process started (ms, to the second, as ps says), or undefined. ps
 * is read in UTC, so the hour a fall-back repeats is never misread.
 */
export function processStarted(pid: number): number | undefined {
  try {
    const text = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' },
      stdio: ['ignore', 'pipe', 'ignore']
    })
      .toString()
      .trim()
    return lstartTime(text)
  } catch {
    return undefined
  }
}

/** The time a `ps -o lstart` line printed in UTC names, or undefined. */
export function lstartTime(text: string): number | undefined {
  const at = Date.parse(`${text} GMT`)
  return Number.isNaN(at) ? undefined : at
}

/** ps gives a start to the second, and a noted start is a moment late. */
const START_SLACK_MS = 2000

/**
 * Whether a process a lock names still lives: its pid is alive and, when
 * the lock noted its start, the process with that pid did not start later
 * than that. A reused pid names a newer process; a live holder's noted
 * start is always a little after the one ps gives (ps cuts it to the
 * second, and node notes it once loaded), so only a start ps puts later
 * than the noted one, by more than the slack, means the holder is gone.
 */
export function processAlive(
  named: LockProcess,
  started: (pid: number) => number | undefined = processStarted
): boolean {
  if (!pidAlive(named.pid)) return false
  if (named.started == null) return true
  const actual = started(named.pid)
  return actual == null || actual <= Date.parse(named.started) + START_SLACK_MS
}

/** Whether a lock's holder, or the child its step runs, still lives. */
export function holderAlive(
  holder: LockHolder,
  started: (pid: number) => number | undefined = processStarted
): boolean {
  return (
    processAlive(holder, started) ||
    (holder.child != null && processAlive(holder.child, started))
  )
}

/** When this process started, noted in the locks it takes. */
export const PROCESS_STARTED = new Date(Date.now() - process.uptime() * 1000)
const thisStarted = PROCESS_STARTED.toISOString()

const lockPathOf = (dir: string): string => join(dir, LOCK_FILE)

/** The holder a lock file names, or undefined when it is gone or unreadable. */
export function readHolder(lockPath: string): LockHolder | undefined {
  try {
    const parsed = JSON.parse(readFileSync(lockPath, 'utf8'))
    if (typeof parsed?.runId === 'string' && typeof parsed?.pid === 'number')
      return parsed
  } catch {}
  return undefined
}

const holderText = (holder: LockHolder | undefined): string =>
  holder == null
    ? 'an unknown run'
    : `run ${holder.runId} (pid ${holder.pid}, since ${holder.at})`

const sameHolder = (a: LockHolder, b: LockHolder): boolean =>
  a.pid === b.pid && a.at === b.at && a.runId === b.runId

/** Eight random hex digits, for a temporary file's name. */
export const randomHex = (): string =>
  base16.stringify(randomBytes(4)).toLowerCase()

/** Writes a lock file's text beside it, answering the temporary path. */
function written(lockPath: string, holder: LockHolder): string {
  const tmp = `${lockPath}.${holder.pid}-${randomHex()}`
  writeFileSync(tmp, `${JSON.stringify(holder)}\n`)
  return tmp
}

/** Makes a file at once with its whole text, or answers false when it exists. */
function tryCreate(path: string, holder: LockHolder): boolean {
  const tmp = written(path, holder)
  try {
    linkSync(tmp, path)
    return true
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false
    throw error
  } finally {
    unlinkSync(tmp)
  }
}

/** The guard file that one holder's lock is rewritten or taken over under. */
const guardOf = (lockPath: string, holder: LockHolder): string =>
  `${lockPath}.takeover-${holder.pid}-${Date.parse(holder.at)}`

/**
 * Removes a stale lock, answering whether this run did. Takeovers of one
 * stale holder go one at a time, through an exclusive-create guard named
 * for that holder (`<lock>.takeover-<pid>-<at>`). Under it the lock is read
 * again and removed only if it still names the stale holder. Nothing else
 * can change it meanwhile: a new lock cannot be made while it exists, the
 * stale holder will not release it, and a holder rewrites its lock (to note
 * a child) only under the same guard. So a live lock is never moved or
 * removed. A run that finds the guard taken answers false and polls again.
 * The guard lives for one read and one unlink; a run killed between them
 * leaves it, and the stale lock then blocks its waiters, who are told to
 * remove the lock.
 */
export function takeOver(
  lockPath: string,
  stale: LockHolder,
  me: LockHolder
): boolean {
  const guard = guardOf(lockPath, stale)
  if (!tryCreate(guard, me)) return false
  try {
    const current = readHolder(lockPath)
    if (current == null || !sameHolder(current, stale)) return false
    unlinkSync(lockPath)
    return true
  } finally {
    unlinkSync(guard)
  }
}

/** Removes the lock when it is still this holder's. */
function release(lockPath: string, holder: LockHolder): void {
  const current = readHolder(lockPath)
  if (current != null && sameHolder(current, holder)) {
    try {
      unlinkSync(lockPath)
    } catch {}
  }
}

/**
 * Takes a directory's lock, waiting for another run's, and answers the
 * holder taken. The wait runs out `waitMs` after it began, or, when a live
 * holder's lock names when its step must end (`until`), `waitMs` after that,
 * whichever is later.
 */
export async function acquire(
  dir: string,
  use: LockUse,
  options: LockOptions = {}
): Promise<LockHolder> {
  const lockPath = lockPathOf(dir)
  const { label, step } = use
  const now = options.now ?? (() => new Date())
  const pause =
    options.pause ??
    (async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  // ps is asked on every poll: a pid that dies and is reused while this run
  // waits names a new process, which only a fresh answer shows.
  const startOf = options.started ?? processStarted
  const alive =
    options.alive ?? ((holder: LockHolder) => holderAlive(holder, startOf))
  const random = options.random ?? Math.random
  const waitMs = options.waitMs ?? LOCK_WAIT_MS
  const pollMs = options.pollMs ?? LOCK_POLL_MS
  const pid = options.pid ?? process.pid
  const runId = options.runId ?? lockRunId()
  const started = now().getTime()
  let ends = started + waitMs
  let told: string | undefined
  for (;;) {
    const at = now()
    const holder: LockHolder = {
      runId,
      pid,
      ...(pid === process.pid ? { started: thisStarted } : {}),
      at: at.toISOString(),
      ...(use.holdMs == null
        ? {}
        : { until: new Date(at.getTime() + use.holdMs).toISOString() })
    }
    if (tryCreate(lockPath, holder)) return holder
    const other = readHolder(lockPath)
    const live = other != null && alive(other)
    if (other != null && !live && takeOver(lockPath, other, holder)) {
      options.say?.(
        `${label}: took over ${lockPath} from ${holderText(
          other
        )}, whose process is gone`
      )
      continue
    }
    // A live holder's step may run until its `until`; this run's own wait
    // counts from then (and never shrinks once seen):
    const until = live ? Date.parse(other.until ?? '') : NaN
    if (!Number.isNaN(until)) ends = Math.max(ends, until + waitMs)
    const looked = now().getTime()
    if (looked >= ends) {
      throw new Blocked(
        `the ${label}'s ${dir} is locked by ${holderText(
          other
        )}; waited ${Math.round(
          (looked - started) / 60000
        )} minutes for ${step}. If that run is gone, remove ${lockPath}`
      )
    }
    const line = holderText(other)
    if (told !== line) {
      told = line
      options.say?.(`${label}: waiting for ${line} to finish ${step}`)
    }
    await pause(Math.round(pollMs * (0.25 + 0.75 * random())))
  }
}

interface Held {
  dir: string
  lockPath: string
  holder: LockHolder
  children: boolean
}

const held = new AsyncLocalStorage<Held[]>()

/**
 * Notes a child process started under the locks this flow holds that
 * record their children (clone locks): the lock then lives while the child
 * does, and, for a child with a time limit (`timeoutMs`), names when it
 * must end at the latest (`until`), which its waiters wait for. execFile
 * calls it for every child it spawns. The lock file is rewritten only
 * while it still names this holder, under the guard a takeover of this
 * holder takes, so a run that took the lock over never has its lock
 * replaced by this one's.
 */
export function noteChild(pid: number | undefined, timeoutMs?: number): void {
  if (pid == null) return
  for (const entry of held.getStore() ?? []) {
    if (!entry.children) continue
    const started = Date.now()
    entry.holder.child = { pid, started: new Date(started).toISOString() }
    if (timeoutMs != null)
      entry.holder.until = new Date(started + timeoutMs).toISOString()
    // The lock still holds when this fails; only the child goes
    // unrecorded, so say so:
    const unrecorded = (why: string): void => {
      process.emitWarning(
        `could not record child ${pid} in ${entry.lockPath}: ${why}`
      )
    }
    const guard = guardOf(entry.lockPath, entry.holder)
    try {
      if (!tryCreate(guard, entry.holder)) {
        unrecorded('another run is taking the lock over')
        continue
      }
      try {
        const current = readHolder(entry.lockPath)
        if (current == null || !sameHolder(current, entry.holder))
          unrecorded('the lock no longer names this run')
        else renameSync(written(entry.lockPath, entry.holder), entry.lockPath)
      } finally {
        unlinkSync(guard)
      }
    } catch (error) {
      unrecorded(String(error))
    }
  }
}

/**
 * Runs `fn` holding a directory's lock, `<dir>/edge-e2e.lock`, passing it
 * the holder the lock names. A flow that already holds that lock may not ask
 * for it again: that throws at once.
 */
export async function withDirLock<T>(
  dir: string,
  fn: (holder: LockHolder) => Promise<T>,
  options: LockOptions & LockUse
): Promise<T> {
  const mine = held.getStore() ?? []
  if (mine.some(entry => entry.dir === dir))
    throw new HarnessFault(
      `${options.label}: this run asked for ${lockPathOf(dir)} while holding it`
    )
  const holder = await acquire(dir, options, options)
  const entry: Held = {
    dir,
    lockPath: lockPathOf(dir),
    holder,
    children: options.children === true
  }
  try {
    return await held.run([...mine, entry], async () => await fn(holder))
  } finally {
    release(entry.lockPath, holder)
  }
}
