// The module cache, `~/.cache/edge-e2e/modules/<repo>`: one bare clone per
// repository, and the worktrees runs make in them (each its own, labelled
// with its build branch's `<run4>`, and locked in git naming the run's
// process, so a later run removes one whose run is gone). It resolves refs
// to commits and archives a commit for a stack machine.
//
// It fetches over SSH with the developer's own GitHub access (an SSH agent or
// key that can read EdgeApp's repositories); the runner holds no GitHub
// token. A clone that fails for want of that access blocks, saying so.
//
// Every git step that writes to a bare clone's objects, refs or config
// holds its lock (dirLock.ts), so runs started at once from any checkout
// take turns on git. A step that reaches the network under the lock (a
// fetch, a push) is killed after NETWORK_TIMEOUT_MS, so a stalled one
// releases the lock. A new clone is made beside its place and renamed into
// it, so two first clones never collide either.

import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import { base16 } from 'rfc4648'

import { Blocked } from '../errors'
import { type Exec, mustSucceed } from '../exec'
import {
  holderAlive,
  type LockHolder,
  type LockOptions,
  lockRunId,
  PROCESS_STARTED,
  withDirLock
} from './dirLock'

export const GITHUB_OWNER = 'EdgeApp'

export interface CacheContext {
  dir: string
  exec: Exec
  say: (line: string) => void
  /** Overrides where a module is fetched from (tests use a local repository). */
  remoteFor?: (module: string) => string
  /** The clone lock's wait, clock and holder (tests shorten them). */
  lock?: LockOptions
}

/** How long a git command that reaches origin may hold a clone's lock. */
export const NETWORK_TIMEOUT_MS = 5 * 60 * 1000

/**
 * Runs `fn` holding a bare clone's lock, `<clone>/edge-e2e.lock`, which
 * records the git it runs (so an orphaned git keeps it live).
 */
export async function locked<T>(
  ctx: CacheContext,
  clonePath: string,
  fn: () => Promise<T>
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

/**
 * Runs `fn` holding a claim, `<cache>/claims/<key>/edge-e2e.lock` (the
 * directory lock, waited for up to `waitMs` while its holder lives), so runs
 * on one machine do a shared piece of work once: the first does it, and the
 * others wait, then find it done. When `fn` fails, its holder records the
 * failure in the claim before letting go. A run that takes the claim after
 * a failure recorded since it began (`since`, by default when this process
 * started: a runner process is one run) fails at once with that error,
 * naming the run that hit it, rather than doing the same failing work
 * again. A success clears the record.
 */
export async function claim<T>(
  ctx: CacheContext,
  key: string,
  use: { label: string; step: string; waitMs: number; since?: Date },
  fn: () => Promise<T>
): Promise<T> {
  const dir = join(ctx.dir, 'claims', key)
  const failedPath = join(dir, 'failed.json')
  mkdirSync(dir, { recursive: true })
  const now = ctx.lock?.now ?? (() => new Date())
  const since = (use.since ?? PROCESS_STARTED).getTime()
  return await withDirLock(
    dir,
    async () => {
      if (existsSync(failedPath)) {
        const failure: ClaimFailure = JSON.parse(
          readFileSync(failedPath, 'utf8')
        )
        if (Date.parse(failure.at) >= since) throw failureOf(use.label, failure)
      }
      try {
        const result = await fn()
        rmSync(failedPath, { force: true })
        return result
      } catch (error) {
        const failure: ClaimFailure = {
          runId: ctx.lock?.runId ?? lockRunId(),
          at: now().toISOString(),
          name: error instanceof Error ? error.name : 'Error',
          message: error instanceof Error ? error.message : String(error),
          status: (error as { status?: number })?.status
        }
        writeFileSync(failedPath, `${JSON.stringify(failure)}\n`)
        throw error
      }
    },
    {
      say: ctx.say,
      waitMs: use.waitMs,
      ...ctx.lock,
      label: use.label,
      step: use.step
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

/** Runs git with the module cache's environment, answering its output or throwing. */
export async function gitIn(
  ctx: CacheContext,
  args: string[],
  cwd?: string,
  timeoutMs?: number
): Promise<string> {
  const result = await ctx.exec('git', args, { cwd, env: gitEnv(), timeoutMs })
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
    const tmp = `${path}.tmp-${process.pid}-${base16
      .stringify(randomBytes(4))
      .toLowerCase()}`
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

/** Fetches every branch and tag of a module's origin, answering the bare clone. */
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
        '--quiet',
        '--prune',
        'origin',
        '+refs/heads/*:refs/heads/*',
        '+refs/tags/*:refs/tags/*'
      ],
      path,
      NETWORK_TIMEOUT_MS
    )
  })
  return path
}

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
        cwd: path
      })
    ).code === 0
  if (await has()) return
  await locked(ctx, path, async () => {
    if (!(await has()))
      await git(
        ctx,
        ['fetch', '--quiet', 'origin', commit],
        path,
        NETWORK_TIMEOUT_MS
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

/** The run a worktree's git lock names, when a run of this process makes it. */
function ownerReason(ctx: CacheContext): string {
  const runId = ctx.lock?.runId ?? lockRunId()
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString()
  return `edge-e2e ${runId} ${ctx.lock?.pid ?? process.pid} ${started}`
}

/**
 * Removes, under the clone's lock, the worktrees of runs that are gone (a
 * run killed or interrupted before its `finally`), then prunes what git
 * still lists of worktrees whose directories are gone.
 */
async function reclaimWorktrees(
  ctx: CacheContext,
  clonePath: string
): Promise<void> {
  const listing = await git(ctx, ['worktree', 'list', '--porcelain'], clonePath)
  const alive = ctx.lock?.alive ?? holderAlive
  let path: string | undefined
  for (const line of listing.split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice('worktree '.length)
    const owner = OWNER.exec(line.replace(/^locked /, ''))
    if (!line.startsWith('locked ') || owner == null || path == null) continue
    const holder: LockHolder = {
      runId: owner[1],
      pid: Number(owner[2]),
      started: owner[3],
      at: owner[3]
    }
    if (alive(holder)) continue
    ctx.say(`module cache: removing ${path}, left by run ${holder.runId}`)
    await git(
      ctx,
      ['worktree', 'remove', '--force', '--force', path],
      clonePath
    )
  }
  await git(ctx, ['worktree', 'prune'], clonePath)
}

/**
 * A worktree of a module at a commit, detached, at
 * `<cache>/worktrees/<module>/<label>` (default label: the commit). A run
 * labels its own worktrees with its build branch's `<run4>`, so no two runs
 * share one, and removes them when done. Each is locked in git naming the
 * run's process, and adding one first removes those whose run is gone. An
 * existing directory is answered as it is.
 */
export async function worktree(
  ctx: CacheContext,
  module: string,
  commit: string,
  label: string = commit
): Promise<string> {
  if (!SHA.test(commit))
    throw new Error(`worktree needs a full commit, not ${commit}`)
  const path = await clone(ctx, module)
  const out = join(ctx.dir, 'worktrees', module, label)
  if (!existsSync(out)) {
    await locked(ctx, path, async () => {
      if (existsSync(out)) return
      await reclaimWorktrees(ctx, path)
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
          ownerReason(ctx),
          out,
          commit
        ],
        path
      )
    })
  }
  return out
}

/** Removes a worktree made by `worktree`, with its files. */
export async function removeWorktree(
  ctx: CacheContext,
  module: string,
  path: string
): Promise<void> {
  const clonePath = await clone(ctx, module)
  await locked(ctx, clonePath, async () => {
    await git(
      ctx,
      ['worktree', 'remove', '--force', '--force', path],
      clonePath
    )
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
      `module cache: could not remove ${path} (a later run will): ${
        error instanceof Error ? error.message : String(error)
      }`
    )
  })
}

/** The hash `node_modules` is installed once per. */
export function lockfileHash(dir: string): string | undefined {
  for (const name of ['package-lock.json', 'yarn.lock']) {
    const file = join(dir, name)
    if (existsSync(file))
      return createHash('sha256')
        .update(readFileSync(file))
        .digest('hex')
        .slice(0, 16)
  }
  return undefined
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
