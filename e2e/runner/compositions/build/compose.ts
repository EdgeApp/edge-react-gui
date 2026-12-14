// Building a composition: resolve, reuse, pack, push, build, answer the
// build. With no app dependency named (or every one dropped as the app's
// own) the build is the GUI ref's own `e2e` build. Otherwise it is a build
// branch's, `e2e-build_<identifier>_<hash8>_<run4>`: a branch of this
// composition is reused (one with complete builds first, else the newest);
// with none, a new branch with its own `<run4>` is packed, pushed and built
// after every check that can block has passed. Runs of one composition
// started at once take turns on its claim (`<cache>/claims/<key>/`), held
// from finding no complete build until the build is requested: the first
// packs, pushes and requests the build (or requests it on the branch it
// found), and the others find its branch and join its run, so the
// composition is packed and built once. A claim holder's failure is the
// failure of the runs that waited for it (cache.ts's `claim`).

import { createHash } from 'node:crypto'

import { HarnessFault } from '../../errors'
import type { Space } from '../../testingSecrets'
import { branchesWithPrefix, claim, fetchOrigin, showFile } from '../cache'
import {
  buildBranchOf,
  buildBranchPrefixOf,
  type Composition,
  compositionHash,
  GUI,
  newRunId
} from '../compositions'
import {
  type BranchContext,
  checkPushAccess,
  compositionLines,
  pushBuildBranch
} from './branch'
import { checkLocalPack, type LocalPackContext } from './localPack'
import {
  type E2eRequest,
  e2eRequestOf,
  ensureRun,
  findE2eBuilds,
  GUI_PROJECT,
  isComplete,
  type MasonBuild,
  type MasonClient,
  type Platform,
  requireE2eParam,
  runBuilds,
  type WaitContext,
  waitRun
} from './mason'
import {
  packPathOf,
  type PackPlan,
  type PackRecord,
  planPacks,
  readPackRecord,
  runPacks
} from './packs'

export interface BuildContext extends LocalPackContext, BranchContext {
  mason: MasonClient
  /** The testing bucket's key, bucket and region (TESTING_SPACE); blocks when Mason has none. */
  testingKey: () => Promise<Space>
  pause: () => Promise<void>
  buildTimeoutMinutes: number
}

export interface BuildAnswer {
  composition: Composition
  hash?: string
  branch: string
  commit: string
  run: string
  builds: Record<Platform, MasonBuild>
  reused: boolean
}

const waitContext = (ctx: BuildContext): WaitContext => ({
  client: ctx.mason,
  say: ctx.say,
  now: ctx.now,
  pause: ctx.pause,
  timeoutMinutes: ctx.buildTimeoutMinutes
})

/**
 * Blocks unless the GUI commit's Masonfile declares the e2e param (and the
 * production param, for a production composition); answers the request's
 * params and the app its builds are.
 */
async function e2eRequest(
  ctx: BuildContext,
  composition: Composition,
  commit: string
): Promise<E2eRequest> {
  const { ref } = composition.gui
  const masonfile = await showFile(
    ctx.cache,
    GUI,
    commit,
    'Masonfile.ts'
  ).catch((error: unknown) => {
    // A commit with no Masonfile has no e2e param; any other failure (a
    // fetch, the clone's lock) is its own:
    if (/does not exist in|exists on disk, but not in/.test(String(error)))
      return undefined
    throw error
  })
  requireE2eParam(masonfile, ref)
  const request = e2eRequestOf(masonfile!, composition.production, ref)
  ctx.say(`e2e app ${request.app}`)
  return request
}

/** A branch commit's builds of the run's app: reused when complete, else built (a run in flight joined). */
async function buildOnBranch(
  ctx: BuildContext,
  composition: Composition,
  branch: string,
  commit: string,
  request: E2eRequest,
  hash?: string
): Promise<BuildAnswer> {
  const found = await findE2eBuilds(ctx.mason, branch, commit, request.app)
  if (isComplete(found)) {
    return {
      composition,
      hash,
      branch,
      commit,
      run: found.ios.run ?? found.android.run ?? '-',
      builds: found,
      reused: true
    }
  }
  return await requestBuild(ctx, composition, branch, commit, request, hash)
}

async function requestBuild(
  ctx: BuildContext,
  composition: Composition,
  branch: string,
  commit: string,
  request: E2eRequest,
  hash?: string
): Promise<BuildAnswer> {
  const wait = waitContext(ctx)
  const run = await ensureRun(
    wait,
    { project: GUI_PROJECT, branch, commit, params: request.params },
    'build',
    composition.gui.ref
  )
  await waitRun(wait, 'build', run, composition.gui.ref)
  const builds = await runBuilds(ctx.mason, run)
  return { composition, hash, branch, commit, run, builds, reused: false }
}

/** Builds (or reuses) a composition's e2e build for both platforms. */
export async function buildComposition(
  ctx: BuildContext,
  composition: Composition
): Promise<BuildAnswer> {
  const { gui } = composition
  const plan =
    composition.modules.length === 0
      ? undefined
      : await planPacks(
          {
            cache: ctx.cache,
            fetchFn: ctx.fetchFn,
            publicBase: ctx.devSpace.publicBase
          },
          composition
        )
  for (const line of plan?.dropped ?? []) ctx.say(line)
  if (plan == null || plan.modules.length === 0) {
    for (const line of compositionLines(composition, [])) ctx.say(line)
    const request = await e2eRequest(ctx, composition, gui.commit)
    return await buildOwnRef(ctx, composition, request)
  }

  const hash = compositionHash(
    gui.commit,
    plan.modules.map(m => [m.module, m.value]),
    composition.production
  )
  for (const line of compositionLines(composition, plan.modules)) ctx.say(line)
  ctx.say(`composition ${hash}`)

  // A build branch keeps the GUI commit's Masonfile, which says which app
  // the request builds:
  const request = await e2eRequest(ctx, composition, gui.commit)

  // A branch of this composition is reused (see findBranch):
  const found = await findBranch(ctx, composition, plan, hash, request)
  if (found != null)
    return await onBranch(ctx, composition, found, request, hash)

  // None yet: claim the composition, so runs of it started at once pack and
  // push it once. A run that waited for the claim finds the claimer's branch
  // (its run requested, so ensureRun joins it) and builds nothing itself:
  const claimed = await claimComposition<Found | Requested>(
    ctx,
    { key: hash, label: `composition ${hash.slice(0, 8)}` },
    async () => {
      const again = await findBranch(ctx, composition, plan, hash, request)
      if (again != null) return again
      return await packAndRequest(ctx, composition, plan, hash, request)
    }
  )
  if ('requested' in claimed) {
    const wait = waitContext(ctx)
    await waitRun(wait, 'build', claimed.run, gui.ref)
    const builds = await runBuilds(ctx.mason, claimed.run)
    return {
      composition,
      hash,
      branch: claimed.branch,
      commit: claimed.commit,
      run: claimed.run,
      builds,
      reused: false
    }
  }
  return await onBranch(ctx, composition, claimed, request, hash)
}

/**
 * The claim key of a composition with no module `--with`: its GUI ref,
 * commit and app (production or not).
 */
export const ownRefClaimKey = (composition: Composition): string =>
  `gui-${createHash('sha256')
    .update(
      JSON.stringify([
        composition.gui.ref,
        composition.gui.commit,
        composition.production
      ])
    )
    .digest('hex')}`

/**
 * Runs `fn` holding a composition's claim, `<cache>/claims/<key>/` (cache.ts's
 * `claim`), from finding no complete build until the build is requested. A
 * waiter waits while the holder's process lives, up to `buildTimeoutMinutes`
 * (the holder may be packing native modules), takes over a claim whose
 * process is gone, and fails at once with the holder's error when the holder
 * failed after this run began.
 */
async function claimComposition<T>(
  ctx: BuildContext,
  what: { key: string; label: string },
  fn: () => Promise<T>
): Promise<T> {
  return await claim(
    { ...ctx.cache, say: ctx.say },
    what.key,
    {
      label: what.label,
      step: 'its build request',
      waitMs: ctx.buildTimeoutMinutes * 60 * 1000
    },
    fn
  )
}

/**
 * The GUI ref's own e2e builds of the run's app: reused when complete, else
 * requested under the composition's claim (a run in flight joined), so runs
 * of it started at once make one request.
 */
async function buildOwnRef(
  ctx: BuildContext,
  composition: Composition,
  request: E2eRequest
): Promise<BuildAnswer> {
  const { gui } = composition
  const reused = async (): Promise<BuildAnswer | undefined> => {
    const found = await findE2eBuilds(
      ctx.mason,
      gui.ref,
      gui.commit,
      request.app
    )
    if (!isComplete(found)) return undefined
    return {
      composition,
      branch: gui.ref,
      commit: gui.commit,
      run: found.ios.run ?? found.android.run ?? '-',
      builds: found,
      reused: true
    }
  }
  const before = await reused()
  if (before != null) return before
  const claimed = await claimComposition<BuildAnswer | string>(
    ctx,
    {
      key: ownRefClaimKey(composition),
      label: `composition ${gui.ref}@${gui.commit.slice(0, 8)}`
    },
    async () =>
      (await reused()) ??
      (await ensureRun(
        waitContext(ctx),
        {
          project: GUI_PROJECT,
          branch: gui.ref,
          commit: gui.commit,
          params: request.params
        },
        'build',
        gui.ref
      ))
  )
  if (typeof claimed !== 'string') return claimed
  await waitRun(waitContext(ctx), 'build', claimed, gui.ref)
  const builds = await runBuilds(ctx.mason, claimed)
  return {
    composition,
    branch: gui.ref,
    commit: gui.commit,
    run: claimed,
    builds,
    reused: false
  }
}

/** A branch this run pushed, and the build run it requested there. */
interface Requested {
  branch: string
  commit: string
  run: string
  requested: true
}

/** A branch to build on, or a reused answer. */
type Found = BuildAnswer | { branch: string; commit: string }

/** Answers a reused branch's builds, or builds on the branch found. */
async function onBranch(
  ctx: BuildContext,
  composition: Composition,
  found: Found,
  request: E2eRequest,
  hash: string
): Promise<BuildAnswer> {
  if ('builds' in found) return found
  return await buildOnBranch(
    ctx,
    composition,
    found.branch,
    found.commit,
    request,
    hash
  )
}

/**
 * The composition's build branch on origin: one whose builds are complete,
 * answered as reused, else the newest, answered for the caller to build on.
 * Undefined when there is none.
 */
async function findBranch(
  ctx: BuildContext,
  composition: Composition,
  plan: PackPlan,
  hash: string,
  request: E2eRequest
): Promise<Found | undefined> {
  await fetchOrigin(ctx.cache, GUI)
  const prefix = buildBranchPrefixOf(composition, plan.modules, hash)
  const existing = await branchesWithPrefix(ctx.cache, GUI, prefix)
  for (const item of existing) {
    const found = await findE2eBuilds(
      ctx.mason,
      item.branch,
      item.commit,
      request.app
    )
    if (isComplete(found)) {
      ctx.say(`build branch ${item.branch}`)
      return {
        composition,
        hash,
        branch: item.branch,
        commit: item.commit,
        run: found.ios.run ?? found.android.run ?? '-',
        builds: found,
        reused: true
      }
    }
  }
  if (existing.length === 0) return undefined
  ctx.say(`build branch ${existing[0].branch}`)
  return { branch: existing[0].branch, commit: existing[0].commit }
}

/**
 * Packs the composition's modules, pushes a new build branch and requests
 * its build. Answers the branch, its commit and the run requested.
 */
async function packAndRequest(
  ctx: BuildContext,
  composition: Composition,
  plan: PackPlan,
  hash: string,
  request: E2eRequest
): Promise<Requested> {
  const { gui } = composition
  // One `<run4>` for this run's branch and the worktrees it packs and
  // commits in:
  const runId = ctx.runId?.() ?? newRunId()
  const branch = buildBranchOf(composition, plan.modules, hash, runId)
  ctx.say(`build branch ${branch}`)

  // The pack cache's read is the testing key's check:
  const testing = await ctx.testingKey()
  const packCache = {
    s3: ctx.s3For(testing),
    key: testing.key,
    bucket: testing.bucket
  }
  const cached = new Map<string, PackRecord>()
  for (const level of plan.levels) {
    for (const m of level) {
      const record = await readPackRecord(packCache, m)
      if (record != null) cached.set(m.module, record)
    }
  }

  // Every check that can block, before any pack, push or Mason request
  // (the Masonfile's params were checked above):
  // (a pack on the builds server needs neither DEV_SPACE nor a Mac)
  for (const level of plan.levels)
    for (const m of level)
      if (!cached.has(m.module) && (await packPathOf(ctx.cache, m)) === 'local')
        await checkLocalPack(ctx, m)
  await checkPushAccess(ctx, gui.commit, branch)

  await runPacks({ ...ctx, packCache, runId: () => runId }, plan, cached)
  const pushed = await pushBuildBranch(ctx, {
    composition,
    plan,
    hash,
    branch,
    run4: runId
  })
  if (!pushed.pushed) {
    // Only a run id drawn twice for one composition lands here:
    throw new HarnessFault(`origin refused ${branch}: it already exists`)
  }
  const run = await ensureRun(
    waitContext(ctx),
    {
      project: GUI_PROJECT,
      branch,
      commit: pushed.commit,
      params: request.params
    },
    'build',
    gui.ref
  )
  return { branch, commit: pushed.commit, run, requested: true }
}
