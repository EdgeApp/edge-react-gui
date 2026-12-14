// The module cache's lock: one per bare clone, `<bare clone>/edge-e2e.lock`.
//
// Every checkout on a machine shares the module cache, so runs started at
// once (from one checkout or from several worktrees) would otherwise fetch
// into one bare clone together and fail with `cannot lock ref`. Every git
// step that writes to a bare clone (the fetch, a worktree's add and
// removal, the build branch's commit and push, a prune's delete) holds its
// lock for that one command, never across the work between commands (npm,
// packs, Mason requests, a stack), so those runs take turns on git.
//
// The lock is a file made by exclusive create (a hard link of a file already
// written, so it is never seen half written) holding the run id and pid. A
// run waits up to 10 minutes for it, takes over a lock whose pid is gone,
// and blocks, naming the run that holds it, when the wait runs out. The lock
// is re-entrant within one async flow, so a locked step may call another.
//
// The same primitive, with its own `label`, `step` and wait, makes the
// claim on a composition (compose.ts) and the lock on a build's download
// directory (apps.ts): it locks any directory.

import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import {
  linkSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import { Blocked } from '../errors'

export const LOCK_FILE = 'edge-e2e.lock'

/** How long a run waits for another run's lock. */
export const LOCK_WAIT_MS = 10 * 60 * 1000

/**
 * The longest a waiting run goes without looking at the lock again. Each
 * wait is drawn between a quarter of this and all of it, so waiters never
 * wake in step.
 */
export const LOCK_POLL_MS = 1000

export interface LockHolder {
  runId: string
  pid: number
  /** When the lock was taken (ISO). */
  at: string
}

export interface LockOptions {
  waitMs?: number
  pollMs?: number
  /** The run that takes the lock (default: this process's run, see setLockRunId). */
  runId?: string
  pid?: number
  now?: () => Date
  pause?: (ms: number) => Promise<void>
  /** Whether a pid is a live process (default: signal 0). */
  alive?: (pid: number) => boolean
  /** A number in [0, 1) for the wait's jitter (default Math.random). */
  random?: () => number
  say?: (line: string) => void
  /** What is locked, for its lines (default "module cache"). */
  label?: string
  /** What the holder is doing, for its lines (default "its git step"). */
  step?: string
}

let currentRunId: string | undefined

/** Names the run this process's locks are held for (a run sets it when it starts). */
export function setLockRunId(runId: string | undefined): void {
  currentRunId = runId
}

/** The run id a lock of this process names. */
export const lockRunId = (): string => currentRunId ?? `pid-${process.pid}`

/** Whether a process is alive: signal 0 reaches it, or it exists under another user. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error: any) {
    return error?.code === 'EPERM'
  }
}

const held = new AsyncLocalStorage<Set<string>>()

const lockPathOf = (clonePath: string): string => join(clonePath, LOCK_FILE)

/** The holder a lock file names, or undefined when it is gone or unreadable. */
export function readHolder(lockPath: string): LockHolder | undefined {
  try {
    const parsed = JSON.parse(readFileSync(lockPath, 'utf8'))
    if (typeof parsed?.runId === 'string' && typeof parsed?.pid === 'number')
      return parsed
  } catch {}
  return undefined
}

const describe = (holder: LockHolder | undefined): string =>
  holder == null
    ? 'an unknown run'
    : `run ${holder.runId} (pid ${holder.pid}, since ${holder.at})`

const errorCode = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException)?.code

/** Makes the lock file at once with its whole text, or answers false when it exists. */
function tryCreate(lockPath: string, holder: LockHolder): boolean {
  const tmp = `${lockPath}.${holder.pid}-${randomBytes(4).toString('hex')}`
  writeFileSync(tmp, `${JSON.stringify(holder)}\n`)
  try {
    linkSync(tmp, lockPath)
    return true
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false
    throw error
  } finally {
    unlinkSync(tmp)
  }
}

/**
 * Moves a stale lock aside, unless another run replaced it meanwhile: a
 * lock that turns out not to be the stale one is put back.
 */
export function takeOver(lockPath: string, stale: LockHolder): void {
  const aside = `${lockPath}.stale-${randomBytes(4).toString('hex')}`
  try {
    renameSync(lockPath, aside)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return
    throw error
  }
  const moved = readHolder(aside)
  if (
    moved != null &&
    (moved.pid !== stale.pid || moved.runId !== stale.runId)
  ) {
    // Another run took it over first; give its lock back:
    try {
      linkSync(aside, lockPath)
    } catch {}
  }
  unlinkSync(aside)
}

/** Removes the lock when it is still this holder's. */
function release(lockPath: string, holder: LockHolder): void {
  const now = readHolder(lockPath)
  if (now?.pid === holder.pid && now.at === holder.at) {
    try {
      unlinkSync(lockPath)
    } catch {}
  }
}

/** Takes a bare clone's lock, waiting for another run's, and answers the holder taken. */
export async function acquire(
  clonePath: string,
  options: LockOptions = {}
): Promise<LockHolder> {
  const lockPath = lockPathOf(clonePath)
  const now = options.now ?? (() => new Date())
  const pause =
    options.pause ??
    (async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  const alive = options.alive ?? pidAlive
  const waitMs = options.waitMs ?? LOCK_WAIT_MS
  const pollMs = options.pollMs ?? LOCK_POLL_MS
  const started = now().getTime()
  let told: string | undefined
  for (;;) {
    const holder: LockHolder = {
      runId: options.runId ?? lockRunId(),
      pid: options.pid ?? process.pid,
      at: now().toISOString()
    }
    if (tryCreate(lockPath, holder)) return holder
    const other = readHolder(lockPath)
    if (other != null && !alive(other.pid)) {
      options.say?.(
        `${
          options.label ?? 'module cache'
        }: taking over ${lockPath} from ${describe(
          other
        )}, whose process is gone`
      )
      takeOver(lockPath, other)
      continue
    }
    const waited = now().getTime() - started
    if (waited >= waitMs) {
      throw new Blocked(
        `the ${
          options.label ?? 'module cache'
        }'s ${clonePath} is locked by ${describe(other)}; waited ${Math.round(
          waitMs / 60000
        )} minutes for ${
          options.step ?? 'its git step'
        }. If that run is gone, remove ${lockPath}`
      )
    }
    const line = describe(other)
    if (told !== line) {
      told = line
      options.say?.(
        `${options.label ?? 'module cache'}: waiting for ${line} to finish ${
          options.step ?? 'its git step'
        }`
      )
    }
    const random = options.random ?? Math.random
    await pause(Math.round(pollMs * (0.25 + 0.75 * random())))
  }
}

/**
 * Runs `fn` holding a bare clone's lock. A flow that already holds it (a
 * locked step calling another) runs `fn` at once.
 */
export async function withCloneLock<T>(
  clonePath: string,
  fn: () => Promise<T>,
  options: LockOptions = {}
): Promise<T> {
  const mine = held.getStore()
  if (mine?.has(clonePath) === true) return await fn()
  const holder = await acquire(clonePath, options)
  try {
    return await held.run(new Set([...(mine ?? []), clonePath]), fn)
  } finally {
    release(lockPathOf(clonePath), holder)
  }
}
