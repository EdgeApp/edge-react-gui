// The build branch: `e2e-build_<identifier>_<hash8>_<run4>` on EdgeApp/edge-react-gui,
// the GUI commit with the composition's root pins, committed by the runner
// and pushed with the machine's own git credentials (a plain `git push`,
// the developer's own access, never a token). `builds prune` deletes old ones the same way.

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { Blocked, HarnessFault } from '../../errors'
import { type Exec, mustSucceed } from '../../exec'
import {
  type CacheContext,
  clone,
  discardWorktree,
  fetchOrigin,
  gitEnv,
  gitIn,
  locked,
  NETWORK_LIMITS,
  worktree
} from '../cache'
import { type Composition, GUI } from '../compositions'
import type { PackPlan, PlannedModule } from './packs'
import { applyPins } from './tarball'

/** Build branches older than this are pruned. */
export const PRUNE_DAYS = 14

/** How many branches one prune push deletes. */
export const PRUNE_BATCH = 50

export interface BranchContext {
  cache: CacheContext
  exec: Exec
  /** The runner's own environment. */
  env: NodeJS.ProcessEnv
  say: (line: string) => void
  now: () => Date
}

/** The push's environment: the machine's own, with no prompt and no token. */
export const pushEnv = (ctx: BranchContext): NodeJS.ProcessEnv =>
  gitEnv(ctx.env)

const lastLine = (text: string): string =>
  text.trim().split('\n').slice(-1)[0] ?? ''

/** Blocks, before any work, when this machine has no git identity or cannot push to the GUI's origin. */
export async function checkPushAccess(
  ctx: BranchContext,
  guiCommit: string,
  branch: string
): Promise<void> {
  const path = await clone(ctx.cache, GUI)
  await checkIdentity(ctx, path)
  const result = await ctx.exec(
    'git',
    [
      'push',
      '--dry-run',
      '--quiet',
      'origin',
      `${guiCommit}:refs/heads/${branch}`
    ],
    // It reaches origin, and may run under a composition's claim:
    { cwd: path, env: pushEnv(ctx), ...NETWORK_LIMITS }
  )
  if (result.code !== 0) {
    throw new Blocked(
      `this machine's git credentials cannot push to EdgeApp/edge-react-gui: ${lastLine(
        result.stderr !== '' ? result.stderr : result.stdout
      )}`
    )
  }
}

/**
 * Blocks unless this machine has a git identity of its own: the build
 * branch is committed by the account that pushes it, so the runner sets no
 * author or committer and needs git to have one, as git resolves it (the
 * caller's GIT_AUTHOR_* environment, else user.name and user.email).
 */
export async function checkIdentity(
  ctx: BranchContext,
  cwd: string
): Promise<void> {
  const env = gitEnv(ctx.env)
  const read = async (variable: string, key: string): Promise<string> => {
    const set = ctx.env[variable]
    if (set != null && set.trim() !== '') return set
    const result = await ctx.exec('git', ['config', key], { cwd, env })
    return result.code === 0 ? result.stdout.trim() : ''
  }
  const name = await read('GIT_AUTHOR_NAME', 'user.name')
  const email = await read('GIT_AUTHOR_EMAIL', 'user.email')
  if (name === '' || email === '') {
    throw new Blocked(
      "this machine has no git identity: set user.name and user.email (git config --global), since the build branch is committed by this machine's own git account"
    )
  }
}

/** One line per module: `<module> <ref> owner <owner> <commit> <URL or npm:version>`. */
export function compositionLines(
  composition: Composition,
  modules: PlannedModule[]
): string[] {
  const { gui } = composition
  return [
    `${GUI} ${gui.ref} owner ${gui.owner ?? 'none'} ${gui.commit}`,
    ...modules.map(
      m =>
        `${m.module} ${m.ref} owner ${m.owner ?? 'none'} ${
          m.commit ?? m.registry?.gitHead ?? '-'
        } ${m.commit != null ? m.url : `npm:${m.version}`}`
    )
  ]
}

/**
 * Commits the GUI commit with the root pins in this run's own new
 * `build-<hash8>_<run4>` worktree and pushes it. Answers the commit, or
 * `pushed: false` when origin refused it because another machine pushed the
 * branch first. The worktree is removed afterwards, whatever happened.
 */
export async function pushBuildBranch(
  ctx: BranchContext,
  input: {
    composition: Composition
    plan: PackPlan
    hash: string
    branch: string
    /** The build branch's `<run4>`, which labels the run's worktree. */
    run4: string
  }
): Promise<{ commit: string; pushed: boolean }> {
  const { composition, plan, hash, branch, run4 } = input
  const { gui } = composition
  // Each run has its own worktree, made fresh at the GUI commit: two runs
  // building one composition at once never reset each other's files, and no
  // lock spans the npm install below.
  const dir = await worktree(
    ctx.cache,
    GUI,
    gui.commit,
    `build-${hash.slice(0, 8)}_${run4}`
  )
  try {
    const pkgPath = join(dir, 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    writeFileSync(
      pkgPath,
      `${JSON.stringify(applyPins(pkg, plan.rootPins), null, 2)}\n`
    )
    ctx.say(`build branch: npm install --package-lock-only`)
    const install = await ctx.exec(
      'npm',
      [
        'install',
        '--package-lock-only',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund'
      ],
      { cwd: dir, env: { ...ctx.env, HUSKY: '0', CI: 'true' } }
    )
    if (install.code !== 0) {
      throw new HarnessFault(
        `npm install --package-lock-only failed on ${branch}: ${lastLine(
          install.stderr !== '' ? install.stderr : install.stdout
        )}`
      )
    }
    // A git command that writes to the clone (add and commit write its
    // objects) or reaches origin from it (the push) holds the clone's lock
    // for that command alone. Reads, and the npm install in this run's own
    // worktree, take none:
    const clonePath = await clone(ctx.cache, GUI)
    const step = async <T>(fn: () => Promise<T>): Promise<T> =>
      await locked(ctx.cache, clonePath, fn)
    await step(
      async () =>
        await gitIn(
          ctx.cache,
          ['add', 'package.json', 'package-lock.json'],
          dir
        )
    )
    const body = [
      ...compositionLines(composition, plan.modules),
      '',
      `Composition ${hash}`
    ].join('\n')
    mustSucceed(
      'git commit',
      await step(
        async () =>
          await ctx.exec(
            'git',
            [
              'commit',
              '--quiet',
              '--no-verify',
              '--no-gpg-sign',
              '--allow-empty',
              '-m',
              `e2e build ${identifierOfBranch(branch)}`,
              '-m',
              body
            ],
            // The machine's own git account commits, as it pushes: no override.
            { cwd: dir, env: gitEnv(ctx.env) }
          )
      )
    )
    const commit = (await gitIn(ctx.cache, ['rev-parse', 'HEAD'], dir)).trim()
    ctx.say(`build branch: push ${branch}`)
    const push = await step(
      async () =>
        await ctx.exec(
          'git',
          [
            'push',
            '--quiet',
            '--progress',
            'origin',
            `HEAD:refs/heads/${branch}`
          ],
          { cwd: dir, env: pushEnv(ctx), ...NETWORK_LIMITS }
        )
    )
    if (push.code !== 0) {
      const text = push.stderr !== '' ? push.stderr : push.stdout
      if (/rejected|non-fast-forward|fetch first|already exists/.test(text))
        return { commit, pushed: false }
      throw new HarnessFault(`pushing ${branch} failed: ${lastLine(text)}`)
    }
    return { commit, pushed: true }
  } finally {
    await discardWorktree(ctx.cache, GUI, dir)
  }
}

/** The identifier inside `e2e-build_<identifier>_<hash8>[_<run4>]`. */
export function identifierOfBranch(branch: string): string {
  return branch
    .replace(/^e2e-build_/, '')
    .replace(/_[0-9a-f]{8}(_[1-9A-HJ-NP-Za-km-z]{4})?$/, '')
}

/** What git said of one branch a prune's push did not delete. */
interface Refused {
  branch: string
  why: string
}

/** git's error lines: what it said, rather than only its last line. */
const errorLines = (text: string): string =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
    .join(' / ')

/**
 * Deletes a batch of branches on origin in one `push --porcelain --delete`
 * under the clone's lock, answering those it deleted, those already gone
 * (git refuses the whole push for one, so the push is made again without
 * them) and those origin refused, each with git's reason.
 */
async function deleteBatch(
  ctx: BranchContext,
  path: string,
  branches: string[]
): Promise<{ deleted: string[]; gone: string[]; refused: Refused[] }> {
  const gone: string[] = []
  let left = branches
  for (;;) {
    const result = await locked(
      ctx.cache,
      path,
      async () =>
        await ctx.exec(
          'git',
          ['push', '--porcelain', 'origin', '--delete', ...left],
          { cwd: path, env: pushEnv(ctx), ...NETWORK_LIMITS }
        )
    )
    if (result.code === 0) return { deleted: left, gone, refused: [] }
    const missing = [
      ...result.stderr.matchAll(
        /unable to delete '([^']+)': remote ref does not exist/g
      )
    ]
      .map(match => match[1])
      .filter(branch => left.includes(branch))
    if (missing.length > 0) {
      gone.push(...missing)
      left = left.filter(branch => !missing.includes(branch))
      if (left.length === 0) return { deleted: [], gone, refused: [] }
      continue
    }
    // Each ref's outcome: `<flag>\t:refs/heads/<branch>\t<summary>`.
    const outcome = new Map<string, { ok: boolean; summary: string }>()
    for (const line of result.stdout.split('\n')) {
      const match = /^(.)\t:refs\/heads\/([^\t]+)\t(.*)$/.exec(line)
      if (match != null)
        outcome.set(match[2], { ok: match[1] === '-', summary: match[3] })
    }
    const said = errorLines(
      result.stderr !== '' ? result.stderr : result.stdout
    )
    return {
      deleted: left.filter(branch => outcome.get(branch)?.ok === true),
      gone,
      refused: left
        .filter(branch => outcome.get(branch)?.ok !== true)
        .map(branch => ({
          branch,
          why: outcome.get(branch)?.summary ?? said
        }))
    }
  }
}

/**
 * Deletes `e2e-build_*` branches whose tips are older than 14 days, up to
 * `batchSize` (PRUNE_BATCH) in one push, each push holding the clone's
 * lock. A branch already gone from origin (another prune's) counts as
 * deleted. Every batch is tried; the branches origin refused are thrown at
 * the end, each with what git said of it.
 */
export async function pruneBuilds(
  ctx: BranchContext,
  batchSize: number = PRUNE_BATCH
): Promise<{ deleted: string[]; kept: number }> {
  const path = await fetchOrigin(ctx.cache, GUI)
  const listing = await gitIn(
    ctx.cache,
    [
      'for-each-ref',
      '--format=%(refname:strip=2) %(committerdate:unix)',
      'refs/heads/e2e-build_*'
    ],
    path
  )
  const cutoff = ctx.now().getTime() - PRUNE_DAYS * 24 * 3600 * 1000
  const stale: Array<{ branch: string; at: number }> = []
  let kept = 0
  for (const line of listing.split('\n')) {
    if (line.trim() === '') continue
    const [branch, stamp] = line.trim().split(' ')
    const at = Number(stamp) * 1000
    if (at >= cutoff) kept++
    else stale.push({ branch, at })
  }
  const deleted: string[] = []
  const refused: Refused[] = []
  for (let i = 0; i < stale.length; i += batchSize) {
    const batch = stale.slice(i, i + batchSize)
    const done = await deleteBatch(
      ctx,
      path,
      batch.map(item => item.branch)
    )
    for (const { branch, at } of batch) {
      if (done.deleted.includes(branch))
        ctx.say(
          `deleted ${branch} (${Math.floor(
            (ctx.now().getTime() - at) / (24 * 3600 * 1000)
          )} days old)`
        )
      else if (done.gone.includes(branch))
        ctx.say(`deleted ${branch} (already gone from origin)`)
      else continue
      deleted.push(branch)
    }
    refused.push(...done.refused)
  }
  ctx.say(`builds prune: deleted ${deleted.length}, kept ${kept}`)
  if (refused.length > 0)
    throw new HarnessFault(
      refused
        .map(({ branch, why }) => `deleting ${branch} failed: ${why}`)
        .join('; ')
    )
  return { deleted, kept }
}
