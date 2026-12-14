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
  fetchOrigin,
  gitEnv,
  gitIn,
  locked,
  removeWorktree,
  worktree
} from '../cache'
import { type Composition, GUI } from '../compositions'
import type { PackPlan, PlannedModule } from './packs'
import { applyPins } from './tarball'

/** Build branches older than this are pruned. */
export const PRUNE_DAYS = 14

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
    { cwd: path, env: pushEnv(ctx) }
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
 * Commits the GUI commit with the root pins on a reset `build-<hash8>`
 * worktree and pushes it. Answers the commit, or `pushed: false` when origin
 * refused it because another machine pushed the branch first. The worktree
 * is removed afterwards, whatever happened.
 */
export async function pushBuildBranch(
  ctx: BranchContext,
  input: {
    composition: Composition
    plan: PackPlan
    hash: string
    branch: string
  }
): Promise<{ commit: string; pushed: boolean }> {
  const { composition, plan, hash, branch } = input
  const { gui } = composition
  // Each run has its own worktree, labelled with its run id (the branch's
  // last part): two runs building one composition at once never reset each
  // other's files, and no lock spans the npm install below.
  const dir = await worktree(
    ctx.cache,
    GUI,
    gui.commit,
    `build-${hash.slice(0, 8)}_${branch.split('_').pop() ?? ''}`
  )
  try {
    await gitIn(ctx.cache, ['reset', '--quiet', '--hard', gui.commit], dir)
    await gitIn(ctx.cache, ['clean', '-ffdxq', '-e', 'node_modules'], dir)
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
    // Each git command that writes to the bare clone holds its lock for
    // that command alone:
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
          ['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`],
          { cwd: dir, env: pushEnv(ctx) }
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
    await removeWorktree(ctx.cache, GUI, dir).catch(() => undefined)
  }
}

/** The identifier inside `e2e-build_<identifier>_<hash8>[_<run4>]`. */
export function identifierOfBranch(branch: string): string {
  return branch
    .replace(/^e2e-build_/, '')
    .replace(/_[0-9a-f]{8}(_[1-9A-HJ-NP-Za-km-z]{4})?$/, '')
}

/** Deletes `e2e-build_*` branches whose tips are older than 14 days. */
export async function pruneBuilds(
  ctx: BranchContext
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
  const deleted: string[] = []
  let kept = 0
  for (const line of listing.split('\n')) {
    if (line.trim() === '') continue
    const [branch, stamp] = line.trim().split(' ')
    const at = Number(stamp) * 1000
    if (at >= cutoff) {
      kept++
      continue
    }
    const result = await locked(
      ctx.cache,
      path,
      async () =>
        await ctx.exec(
          'git',
          ['push', '--quiet', 'origin', '--delete', branch],
          {
            cwd: path,
            env: pushEnv(ctx)
          }
        )
    )
    if (result.code !== 0) {
      throw new HarnessFault(
        `deleting ${branch} failed: ${lastLine(
          result.stderr !== '' ? result.stderr : result.stdout
        )}`
      )
    }
    deleted.push(branch)
    ctx.say(
      `deleted ${branch} (${Math.floor(
        (ctx.now().getTime() - at) / (24 * 3600 * 1000)
      )} days old)`
    )
  }
  ctx.say(`builds prune: deleted ${deleted.length}, kept ${kept}`)
  return { deleted, kept }
}
