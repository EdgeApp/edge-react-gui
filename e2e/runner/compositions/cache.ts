// The module cache, `~/.cache/edge-e2e/modules/<repo>`: one bare clone per
// repository, one worktree per commit, and `node_modules` once per lockfile
// hash. It resolves refs to commits and archives a commit for a stack machine.
//
// It fetches over SSH with the developer's own GitHub access (an SSH agent or
// key that can read EdgeApp's repositories); the runner holds no GitHub
// token. A clone that fails for want of that access blocks, saying so.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { Blocked } from '../errors'
import { type Exec, mustSucceed } from '../exec'

export const GITHUB_OWNER = 'EdgeApp'

export interface CacheContext {
  dir: string
  exec: Exec
  say: (line: string) => void
  /** Overrides where a module is fetched from (tests use a local repository). */
  remoteFor?: (module: string) => string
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
  cwd?: string
): Promise<string> {
  const result = await ctx.exec('git', args, { cwd, env: gitEnv() })
  return mustSucceed(`git ${args[0]}`, result)
}
const git = gitIn

/** The bare clone of a module, made or fetched. */
export async function clone(
  ctx: CacheContext,
  module: string
): Promise<string> {
  const path = join(ctx.dir, `${module}.git`)
  if (!existsSync(path)) {
    mkdirSync(ctx.dir, { recursive: true })
    ctx.say(`Cloning ${module} into the module cache.`)
    const remote = ctx.remoteFor?.(module)
    try {
      await git(ctx, [
        'clone',
        '--bare',
        '--quiet',
        remote ?? remoteOf(module),
        path
      ])
    } catch (error) {
      if (remote == null) throw noGithubAccess(module)
      throw error
    }
  } else {
    await git(
      ctx,
      [
        'remote',
        'set-url',
        'origin',
        ctx.remoteFor?.(module) ?? remoteOf(module)
      ],
      path
    )
  }
  return path
}

/** Fetches every branch and tag of a module's origin, answering the bare clone. */
export async function fetchOrigin(
  ctx: CacheContext,
  module: string
): Promise<string> {
  const path = await clone(ctx, module)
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
    path
  )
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
  const has = await ctx.exec('git', ['cat-file', '-e', `${commit}^{commit}`], {
    cwd: path
  })
  if (has.code !== 0)
    await git(ctx, ['fetch', '--quiet', 'origin', commit], path)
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

/**
 * A worktree of a module at a commit, made once, detached. Its directory is
 * named by `label` (default the commit), so two uses of one commit (a pinned
 * pack, a build branch) never share a tree. An existing directory is reused
 * as it is: callers that change files reset it first.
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
    mkdirSync(join(ctx.dir, 'worktrees', module), { recursive: true })
    await git(
      ctx,
      ['worktree', 'add', '--detach', '--quiet', out, commit],
      path
    )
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
  await git(ctx, ['worktree', 'remove', '--force', path], clonePath)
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
  const has = await ctx.exec('git', ['cat-file', '-e', `${commit}^{commit}`], {
    cwd: clonePath
  })
  if (has.code !== 0)
    await git(ctx, ['fetch', '--quiet', 'origin', commit], clonePath)
  return await git(ctx, ['show', `${commit}:${path}`], clonePath)
}
