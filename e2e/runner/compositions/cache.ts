// The module cache, `~/.cache/edge-e2e/modules/<repo>`: one bare clone per
// repository, and the worktrees runs make in them (each its own, labelled
// with its build branch's `<run4>`, and locked in git naming the run's
// process, so a later run removes one whose run is gone, as it does an
// unlocked one an older runner left). It resolves refs to commits and
// archives a commit for a stack machine.
//
// It fetches over SSH with the developer's own GitHub access (an SSH agent or
// key that can read EdgeApp's repositories); the runner holds no GitHub
// token. A clone that fails for want of that access blocks, saying so.
//
// Every git command that writes to a bare clone (its objects, refs, config
// or worktrees) or reaches origin from it (a fetch, a push) holds its lock
// (dirLock.ts), so runs started at once from any checkout take turns on
// git. Only git's own work is held: the files of a worktree being removed
// are deleted before the lock is taken. A step that reaches the network
// under the lock is killed once it goes NETWORK_IDLE_MS with nothing
// written (a fetch runs with `--progress` and without `--quiet`, so one
// still receiving its pack writes), so a stalled one releases the lock, and
// after NETWORK_TIMEOUT_MS in any case. git runs no automatic maintenance (it would go on in
// the background after the lock is released); a fetch runs it in the
// foreground instead, under the lock, as best effort, for up to
// MAINTENANCE_TIMEOUT_MS: one that fails is said, and the fetch stands,
// and one that runs out of time is killed with the gc it started.
// The lock names when its git step must end at the latest, and a run
// waiting for it counts its own 10 minutes from then, so it never gives up
// on a slow step that is still within its limits. A new clone is made
// beside its place and renamed into it, so two first clones never collide
// either.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, sep } from 'node:path'

import { Blocked, HarnessFault } from '../errors'
import { type Exec, type ExecOptions, mustSucceed } from '../exec'
import {
  holderAlive,
  type LockHolder,
  type LockOptions,
  PROCESS_STARTED,
  randomHex,
  withDirLock
} from './dirLock'

export const GITHUB_OWNER = 'EdgeApp'

export interface CacheContext {
  dir: string
  exec: Exec
  say: (line: string) => void
  /** Overrides where a module is fetched from (tests use a local repository). */
  remoteFor?: (module: string) => string
  /**
   * The options of every lock taken through this context: each clone's
   * lock, each claim (whose own wait this `waitMs` does not replace) and the
   * owner a worktree is locked in git under, whose liveness `alive` judges
   * (tests shorten waits, fake the clock and name the holder).
   */
  lock?: LockOptions
}

/**
 * How long a git command that reaches origin may go with nothing written
 * before it is killed. Where data flows (a fetch, the build branch's push)
 * it runs with `--progress`, which writes at least once a second while
 * anything arrives or leaves, so only a stalled one goes this long silent
 * and lets go of the lock it holds. A slow one that still moves goes on,
 * so a cache far behind on a slow link catches up. A fetch runs without
 * `--quiet`: with it, git writes nothing while the pack arrives (index-pack
 * runs without its progress), however steadily it moves.
 */
export const NETWORK_IDLE_MS = 5 * 60 * 1000

/**
 * How long a git command that reaches origin may run in all. Its lock names
 * the moment this runs out, and the runs waiting for the lock wait for it.
 */
export const NETWORK_TIMEOUT_MS = 60 * 60 * 1000

/** How long a clone's maintenance after a fetch may run in all. */
export const MAINTENANCE_TIMEOUT_MS = 30 * 60 * 1000

/** The limits of a git command that reaches origin, as `exec` takes them. */
export const NETWORK_LIMITS = {
  idleMs: NETWORK_IDLE_MS,
  timeoutMs: NETWORK_TIMEOUT_MS
}

/**
 * Runs `fn` holding a bare clone's lock, `<clone>/edge-e2e.lock`, which
 * records the git it runs (so an orphaned git keeps it live) and, for a git
 * with a time limit, when it must end at the latest (its waiters wait for
 * that).
 */
export async function locked<T>(
  ctx: CacheContext,
  clonePath: string,
  fn: (holder: LockHolder) => Promise<T>
): Promise<T> {
  return await withDirLock(clonePath, fn, {
    say: ctx.say,
    ...ctx.lock,
    label: 'module cache',
    step: 'its git step',
    children: true
  })
}

/** What a claim's holder left when its work failed: `<claim>/failed.json`. */
interface ClaimFailure {
  runId: string
  at: string
  name: string
  message: string
  status?: number
}

/** The error a claim's waiter fails with: the holder's own, naming its run. */
function failureOf(label: string, failure: ClaimFailure): Error {
  const error: Error & { status?: number } = new Error(
    `${label}: run ${failure.runId} failed it at ${failure.at} while this run waited: ${failure.message}`
  )
  error.name = failure.name
  if (failure.status != null) error.status = failure.status
  return error
}

const ownSetupFailures = new WeakSet()

/**
 * Marks an error as a failure of this run's own setup (its keys, tools,
 * environment or push access), which a claim does not pass to its waiters:
 * each runs its own checks. Answers the error.
 */
export function ownSetupFailure<E>(error: E): E {
  if (typeof error === 'object' && error != null) ownSetupFailures.add(error)
  return error
}

/** Runs a check of this run's own setup, marking what it throws as such. */
export async function ownSetup<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    throw ownSetupFailure(error)
  }
}

/**
 * Runs a claim holder's look at whether the shared work is still to do (a
 * fetch, a listing of builds or runs, a look at the dev Space), marking
 * what it throws as this run's own, as ownSetup does: a claim does not pass
 * it to its waiters, who look again themselves, so one run's network blip
 * fails that run alone.
 */
export async function ownLook<T>(fn: () => Promise<T>): Promise<T> {
  return await ownSetup(fn)
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Runs `fn` holding a claim, `<cache>/claims/<key>/edge-e2e.lock` (the
 * directory lock, waited for up to `waitMs` while its holder lives), so runs
 * on one machine do a shared piece of work once: the first does it, and the
 * others wait, then find it done. A holder whose work has a time limit
 * (`holdMs`, derived from the limits of its steps) names in the lock when
 * that work must end at the latest, and its waiters wait `waitMs` past
 * that moment while it lives, so they never give up on a holder still
 * within its limits. When `fn` fails, its holder records the
 * failure in the claim (`failed.json`, written whole or not at all) before
 * letting go; a failure of its own setup (ownSetup) or of its look at
 * whether the work is still to do (ownLook) is not recorded, so a waiter
 * runs its own checks and looks itself. A run that takes the claim after a
 * failure recorded while it waited for it (since it asked for the claim)
 * fails at once with that error, naming the run that hit it, rather than
 * doing the same failing work again; a run that asks after the failure was
 * recorded did not wait for it, and does the work itself. A success clears
 * the record, and so does a read that finds it unreadable.
 */
export async function claim<T>(
  ctx: CacheContext,
  key: string,
  use: { label: string; step: string; waitMs: number; holdMs?: number },
  fn: () => Promise<T>
): Promise<T> {
  const dir = join(ctx.dir, 'claims', key)
  const failedPath = join(dir, 'failed.json')
  mkdirSync(dir, { recursive: true })
  const now = ctx.lock?.now ?? (() => new Date())
  const recorded = (): ClaimFailure | undefined => {
    if (!existsSync(failedPath)) return undefined
    try {
      const failure = JSON.parse(readFileSync(failedPath, 'utf8'))
      if (typeof failure?.at === 'string') return failure
    } catch {}
    ctx.say(`${use.label}: removing ${failedPath}, which cannot be read`)
    rmSync(failedPath, { force: true })
    return undefined
  }
  const record = (failure: ClaimFailure): void => {
    const tmp = `${failedPath}.${randomHex()}`
    try {
      writeFileSync(tmp, `${JSON.stringify(failure)}\n`)
      renameSync(tmp, failedPath)
    } catch (error) {
      rmSync(tmp, { force: true })
      ctx.say(
        `${
          use.label
        }: could not record this run's failure in ${failedPath}: ${errorText(
          error
        )}`
      )
    }
  }
  // A failure recorded from here on is one this run waited through:
  const since = now().getTime()
  return await withDirLock(
    dir,
    async holder => {
      const failure = recorded()
      if (failure != null && Date.parse(failure.at) >= since)
        throw failureOf(use.label, failure)
      try {
        const result = await fn()
        rmSync(failedPath, { force: true })
        return result
      } catch (error) {
        if (
          typeof error !== 'object' ||
          error == null ||
          !ownSetupFailures.has(error)
        )
          record({
            runId: holder.runId,
            at: now().toISOString(),
            name: error instanceof Error ? error.name : 'Error',
            message: errorText(error),
            status: (error as { status?: number })?.status
          })
        throw error
      }
    },
    {
      say: ctx.say,
      ...ctx.lock,
      waitMs: use.waitMs,
      label: use.label,
      step: use.step,
      holdMs: use.holdMs
    }
  )
}

/** The URL a module is fetched from: always the SSH remote. */
export function remoteOf(module: string): string {
  return `git@github.com:${GITHUB_OWNER}/${module}.git`
}

/**
 * git's environment: the developer's own, never prompting, with its
 * messages in English (the runner reads some) and no automatic maintenance
 * (`maintenance.auto=false`, added to any config the environment carries),
 * which would go on in the background after the command that started it
 * is done.
 */
export function gitEnv(
  base: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const given = Number(base.GIT_CONFIG_COUNT ?? 0)
  const count = Number.isInteger(given) && given > 0 ? given : 0
  return {
    ...base,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: 'maintenance.auto',
    [`GIT_CONFIG_VALUE_${count}`]: 'false'
  }
}

/** The block a clone that failed for want of GitHub access raises. */
export const noGithubAccess = (module: string): Blocked =>
  new Blocked(
    `the module cache could not fetch ${module} over SSH: the runner uses your own GitHub access (an SSH agent or key that can read ${GITHUB_OWNER}/${module})`
  )

const SHA = /^[0-9a-f]{40}$/

/**
 * Runs git with the module cache's environment, answering its output or
 * throwing. `limits` bounds one that reaches origin (NETWORK_LIMITS).
 */
export async function gitIn(
  ctx: CacheContext,
  args: string[],
  cwd?: string,
  limits?: Pick<ExecOptions, 'idleMs' | 'timeoutMs'>
): Promise<string> {
  const result = await ctx.exec('git', args, {
    cwd,
    env: gitEnv(),
    ...limits
  })
  return mustSucceed(`git ${args[0]}`, result)
}
const git = gitIn

/**
 * The bare clone of a module. A missing one is cloned beside its place and
 * renamed in, so a run cloning it at the same moment keeps whichever clone
 * landed first (no lock: nothing shared is written until the rename). An
 * existing one is not fetched here: only origin's URL is corrected, when it
 * moved. `remote get-url` reads it with no lock; only a `set-url`, which
 * writes the clone's config, takes the lock, so the usual case takes none.
 */
export async function clone(
  ctx: CacheContext,
  module: string
): Promise<string> {
  const path = join(ctx.dir, `${module}.git`)
  const remote = ctx.remoteFor?.(module)
  const url = remote ?? remoteOf(module)
  if (!existsSync(path)) {
    mkdirSync(ctx.dir, { recursive: true })
    ctx.say(`Cloning ${module} into the module cache.`)
    const tmp = `${path}.tmp-${process.pid}-${randomHex()}`
    try {
      await git(ctx, ['clone', '--bare', '--quiet', url, tmp])
    } catch (error) {
      rmSync(tmp, { recursive: true, force: true })
      if (remote == null) throw noGithubAccess(module)
      throw error
    }
    try {
      renameSync(tmp, path)
    } catch (error) {
      rmSync(tmp, { recursive: true, force: true })
      if (!existsSync(path)) throw error
    }
    return path
  }
  const current = await ctx.exec('git', ['remote', 'get-url', 'origin'], {
    cwd: path,
    env: gitEnv()
  })
  if (current.code !== 0 || current.stdout.trim() !== url) {
    await locked(ctx, path, async () => {
      await git(ctx, ['remote', 'set-url', 'origin', url], path)
    })
  }
  return path
}

/**
 * Fetches every branch and tag of a module's origin, answering the bare
 * clone. Under the same hold of the lock it then runs the clone's automatic
 * maintenance in the foreground (`maintain`), which gitEnv keeps git from
 * starting in the background.
 */
export async function fetchOrigin(
  ctx: CacheContext,
  module: string
): Promise<string> {
  const path = await clone(ctx, module)
  await locked(ctx, path, async () => {
    await git(
      ctx,
      [
        'fetch',
        '--progress',
        '--prune',
        'origin',
        '+refs/heads/*:refs/heads/*',
        '+refs/tags/*:refs/tags/*'
      ],
      path,
      NETWORK_LIMITS
    )
    await maintain(ctx, path)
  })
  return path
}

/**
 * Runs a clone's automatic maintenance (a repack once git's thresholds are
 * passed) to its end, or for MAINTENANCE_TIMEOUT_MS at most. It is best
 * effort: a maintenance that fails (a disk too full for a repack, say) or
 * runs out of time is said, and the fetch before it stands. One that runs
 * out of time is killed with its process group, so the gc and repack it
 * started stop too, before the clone's lock goes. A kill runs none of
 * git's cleanup, and the `objects/maintenance.lock` it leaves would make
 * every later maintenance pass for done while it does nothing; so once
 * the group is gone it is removed, still under the clone's lock, and said.
 */
async function maintain(ctx: CacheContext, path: string): Promise<void> {
  const result = await ctx.exec('git', MAINTENANCE, {
    cwd: path,
    env: gitEnv(),
    timeoutMs: MAINTENANCE_TIMEOUT_MS,
    group: true
  })
  try {
    mustSucceed(`git maintenance in ${path}`, result)
  } catch (error) {
    ctx.say(`module cache: ${errorText(error)}`)
  }
  const lock = join(path, 'objects', 'maintenance.lock')
  if (result.killed == null || !existsSync(lock)) return
  if (result.killed === 'lingering') {
    ctx.say(
      `module cache: a process of the killed maintenance still runs, so ${lock} stays, and later maintenance does nothing until it is removed`
    )
    return
  }
  rmSync(lock, { force: true })
  ctx.say(
    `module cache: removed ${lock}, which the killed maintenance left, so the next one runs`
  )
}

/** The clone's automatic maintenance, run before the lock goes. */
export const MAINTENANCE = [
  '-c',
  'maintenance.autoDetach=false',
  '-c',
  'gc.autoDetach=false',
  'maintenance',
  'run',
  '--auto',
  '--quiet'
]

/** Resolves a branch, tag or commit on a module's origin to a full sha. */
export async function resolveRef(
  ctx: CacheContext,
  module: string,
  ref: string
): Promise<string> {
  const path = await fetchOrigin(ctx, module)
  const candidates = SHA.test(ref)
    ? [ref]
    : [`refs/heads/${ref}`, `refs/tags/${ref}^{commit}`, ref]
  for (const candidate of candidates) {
    const result = await ctx.exec(
      'git',
      ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`],
      {
        cwd: path,
        env: gitEnv()
      }
    )
    if (result.code === 0) return result.stdout.trim()
  }
  throw new Blocked(`${module} has no branch, tag or commit ${ref} on origin`)
}

/** Fetches a commit into a bare clone unless it is there already. */
async function fetchCommit(
  ctx: CacheContext,
  path: string,
  commit: string
): Promise<void> {
  const has = async (): Promise<boolean> =>
    (
      await ctx.exec('git', ['cat-file', '-e', `${commit}^{commit}`], {
        cwd: path,
        env: gitEnv()
      })
    ).code === 0
  if (await has()) return
  await locked(ctx, path, async () => {
    if (!(await has()))
      await git(
        ctx,
        ['fetch', '--progress', 'origin', commit],
        path,
        NETWORK_LIMITS
      )
  })
}

/** Writes `git archive` of a commit to a tarball, answering its path. */
export async function archive(
  ctx: CacheContext,
  module: string,
  commit: string,
  outDir: string
): Promise<string> {
  if (!SHA.test(commit))
    throw new Error(`archive needs a full commit, not ${commit}`)
  const path = await clone(ctx, module)
  await fetchCommit(ctx, path, commit)
  mkdirSync(outDir, { recursive: true })
  const out = join(outDir, `${module}-${commit.slice(0, 8)}.tar.gz`)
  await git(
    ctx,
    ['archive', '--format=tar.gz', `--output=${out}`, commit],
    path
  )
  return out
}

/** The tip of a branch in a module's bare clone (as last fetched), or undefined. */
export async function branchTip(
  ctx: CacheContext,
  module: string,
  branch: string
): Promise<string | undefined> {
  const path = await clone(ctx, module)
  const result = await ctx.exec(
    'git',
    ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`],
    { cwd: path, env: gitEnv() }
  )
  return result.code === 0 ? result.stdout.trim() : undefined
}

/**
 * The branches named `<prefix>` or `<prefix>_<suffix>` in the bare clone,
 * with their tips, newest commit first.
 */
export async function branchesWithPrefix(
  ctx: CacheContext,
  module: string,
  prefix: string
): Promise<Array<{ branch: string; commit: string }>> {
  const path = await clone(ctx, module)
  const result = await ctx.exec(
    'git',
    [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname:lstrip=2) %(objectname)',
      `refs/heads/${prefix}`,
      `refs/heads/${prefix}_*`
    ],
    { cwd: path, env: gitEnv() }
  )
  if (result.code !== 0) return []
  return result.stdout
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => {
      const [branch, commit] = line.trim().split(' ')
      return { branch, commit }
    })
}

/** Whether a commit is an ancestor of (or is) a branch's tip in the bare clone. */
export async function isAncestor(
  ctx: CacheContext,
  module: string,
  commit: string,
  branch: string
): Promise<boolean> {
  const path = await clone(ctx, module)
  const result = await ctx.exec(
    'git',
    ['merge-base', '--is-ancestor', commit, `refs/heads/${branch}`],
    { cwd: path, env: gitEnv() }
  )
  return result.code === 0
}

/** The lock reason a run's worktree carries: `edge-e2e <run id> <pid> <started>`. */
const OWNER = /^edge-e2e (\S+) (\d+) (\S+)$/

/** The lock reason of a worktree added under a clone lock's holder: its run and process. */
const ownerReason = (holder: LockHolder): string =>
  `edge-e2e ${holder.runId} ${holder.pid} ${
    holder.started ?? PROCESS_STARTED.toISOString()
  }`

/**
 * How long a worktree an older runner left (unlocked: that runner locked
 * none) goes untouched before a run removes it. An older runner still
 * running beside this one writes in its worktree far more often.
 */
export const UNLOCKED_STALE_MS = 24 * 3600 * 1000

/** A worktree under `<cache>/worktrees/` that no live run owns. */
interface Leftover {
  path: string
  /** Whose it was, for the line that says it is removed. */
  whose: string
}

/**
 * The worktrees of a clone that no live run owns: those locked naming a run
 * whose process is gone (a run killed or interrupted before its `finally`),
 * and those under `<cache>/worktrees/` that are not locked at all and have
 * gone untouched for UNLOCKED_STALE_MS (an older runner's). A worktree
 * locked for any other reason is left alone.
 */
async function leftovers(
  ctx: CacheContext,
  clonePath: string
): Promise<Leftover[]> {
  const root = join(ctx.dir, 'worktrees')
  if (!existsSync(root)) return []
  const roots = [root, realpathSync(root)].map(path => `${path}${sep}`)
  const listing = await git(ctx, ['worktree', 'list', '--porcelain'], clonePath)
  const alive = ctx.lock?.alive ?? holderAlive
  const now = (ctx.lock?.now ?? (() => new Date()))().getTime()
  const found: Leftover[] = []
  for (const entry of listing.split('\n\n')) {
    const lines = entry.split('\n')
    const path = lines
      .find(line => line.startsWith('worktree '))
      ?.slice('worktree '.length)
    if (path == null || !roots.some(prefix => path.startsWith(prefix))) continue
    const lock = lines.find(line => /^locked( |$)/.test(line))
    if (lock == null) {
      // Gone already: `worktree prune` drops it.
      if (!existsSync(path)) continue
      if (now - statSync(path).mtimeMs >= UNLOCKED_STALE_MS)
        found.push({ path, whose: 'an older runner' })
      continue
    }
    const owner = OWNER.exec(lock.replace(/^locked ?/, ''))
    if (owner == null) continue
    const holder: LockHolder = {
      runId: owner[1],
      pid: Number(owner[2]),
      started: owner[3],
      at: owner[3]
    }
    if (!alive(holder)) found.push({ path, whose: `run ${holder.runId}` })
  }
  return found
}

/**
 * Deletes a worktree's files but its `.git`, with no lock: they are not
 * the clone's, and deleting them (a pack's `node_modules` and build output
 * run to tens of thousands of files) would otherwise hold the clone's lock
 * for seconds to minutes. Best effort: the removal under the lock deletes
 * whatever is left.
 */
function emptyWorktree(path: string): void {
  let names: string[]
  try {
    names = readdirSync(path)
  } catch {
    return
  }
  for (const name of names) {
    if (name === '.git') continue
    try {
      rmSync(join(path, name), { recursive: true, force: true })
    } catch {}
  }
}

/**
 * Removes a worktree and its entry in the clone, under the clone's lock.
 * Its `--force` is given twice because every worktree a run adds is locked.
 */
async function removeLocked(
  ctx: CacheContext,
  clonePath: string,
  path: string
): Promise<void> {
  await git(ctx, ['worktree', 'remove', '--force', '--force', path], clonePath)
}

/**
 * Removes, under the clone's lock, the worktrees no live run owns (found
 * by leftovers, and their files deleted, before the lock was taken), then
 * prunes what git still lists of worktrees whose directories are gone. It
 * only tidies up after others, so a removal that fails is said, never
 * thrown. Every removal git refuses (of a worktree whose `.git` is gone, as
 * a removal cut short leaves one, among others) is said with git's reason,
 * then the worktree is unlocked and its directory deleted, and the prune
 * drops its entry. One another run removed meanwhile is passed over the
 * same way.
 */
async function reclaimWorktrees(
  ctx: CacheContext,
  clonePath: string,
  found: Leftover[]
): Promise<void> {
  for (const { path, whose } of found) {
    ctx.say(`module cache: removing ${path}, left by ${whose}`)
    try {
      await removeLocked(ctx, clonePath, path)
    } catch (error) {
      ctx.say(
        `module cache: git refused to remove ${path} (${errorText(
          error
        )}); deleting it`
      )
      try {
        await gitIn(ctx, ['worktree', 'unlock', path], clonePath).catch(
          () => undefined
        )
        rmSync(path, { recursive: true, force: true })
      } catch (fallback) {
        ctx.say(
          `module cache: could not delete ${path}: ${errorText(fallback)}`
        )
      }
    }
  }
  await git(ctx, ['worktree', 'prune'], clonePath)
}

/**
 * A run's own worktree of a module at a commit, detached, at
 * `<cache>/worktrees/<module>/<label>`. A run labels its worktrees with its
 * build branch's `<run4>`, so no two runs share one, and removes each when
 * done. Each is locked in git naming the run's process, and adding one
 * first removes those no live run owns. A label whose directory exists is a
 * harness fault, never a worktree to share: the run that made it removes
 * it when done.
 */
export async function worktree(
  ctx: CacheContext,
  module: string,
  commit: string,
  label: string
): Promise<string> {
  if (!SHA.test(commit))
    throw new Error(`worktree needs a full commit, not ${commit}`)
  const path = await clone(ctx, module)
  const out = join(ctx.dir, 'worktrees', module, label)
  const taken = (): HarnessFault =>
    new HarnessFault(
      `module cache: ${out} exists already, and a run's worktree is its own`
    )
  if (existsSync(out)) throw taken()
  // The leftovers' files go first, with no lock:
  const found = await leftovers(ctx, path)
  for (const left of found) emptyWorktree(left.path)
  await locked(ctx, path, async holder => {
    if (existsSync(out)) throw taken()
    await reclaimWorktrees(ctx, path, found)
    mkdirSync(join(ctx.dir, 'worktrees', module), { recursive: true })
    await git(
      ctx,
      [
        'worktree',
        'add',
        '--detach',
        '--quiet',
        '--lock',
        '--reason',
        ownerReason(holder),
        out,
        commit
      ],
      path
    )
  })
  return out
}

/**
 * Removes a worktree made by `worktree`, with its files: those first, with
 * no lock, then git's removal of the rest under the clone's lock.
 */
export async function removeWorktree(
  ctx: CacheContext,
  module: string,
  path: string
): Promise<void> {
  const clonePath = await clone(ctx, module)
  emptyWorktree(path)
  await locked(ctx, clonePath, async () => {
    await removeLocked(ctx, clonePath, path)
  })
}

/**
 * Removes a run's own worktree when it is done with it. A failure is said,
 * not thrown (the run's own result matters more), and the worktree is left
 * for a later run to remove once this one is gone.
 */
export async function discardWorktree(
  ctx: CacheContext,
  module: string,
  path: string
): Promise<void> {
  await removeWorktree(ctx, module, path).catch((error: unknown) => {
    ctx.say(
      `module cache: could not remove ${path} (a later run will): ${errorText(
        error
      )}`
    )
  })
}

/** A file's text at a commit, read from the module cache. */
export async function showFile(
  ctx: CacheContext,
  module: string,
  commit: string,
  path: string
): Promise<string> {
  const clonePath = await clone(ctx, module)
  await fetchCommit(ctx, clonePath, commit)
  return await git(ctx, ['show', `${commit}:${path}`], clonePath)
}

/**
 * A file's text at a commit, or undefined when the commit has no such
 * path. Any other failure (a fetch, the clone's lock) is thrown.
 */
export async function fileAt(
  ctx: CacheContext,
  module: string,
  commit: string,
  path: string
): Promise<string | undefined> {
  return await showFile(ctx, module, commit, path).catch((error: unknown) => {
    // git's messages are English (gitEnv):
    if (/does not exist in|exists on disk, but not in/.test(String(error)))
      return undefined
    throw error
  })
}
