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
// found), and the others find its branch and join its run, or reuse its
// builds once that run has finished (ensureBuildRun), so the composition
// is packed and built once. A claim holder's failure is the failure of the
// runs that waited for it (cache.ts's `claim`), unless it is a failure of
// the holder's own setup, or of its look at whether that work is still to
// do (ownSetup, ownLook).

import { createHash } from 'node:crypto'

import { base16 } from 'rfc4648'

import { HarnessFault } from '../../errors'
import type { Space } from '../../testingSecrets'
import {
  branchesWithPrefix,
  claim,
  fetchOrigin,
  fileAt,
  ownLook,
  ownSetup
} from '../cache'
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
  activeRun,
  type BuildsClient,
  type E2eRequest,
  e2eRequestOf,
  ensureRun,
  findE2eBuilds,
  GUI_PROJECT,
  isComplete,
  type MasonBuild,
  type Platform,
  refuseE2eBranch,
  requireE2eParam,
  runBuilds,
  type RunRequest,
  type WaitContext,
  waitRun
} from './mason'
import {
  packPathOf,
  type PackPlan,
  type PackRecord,
  packsAndPushMs,
  planPacks,
  readPackRecord,
  runPacks
} from './packs'

export interface BuildContext extends LocalPackContext, BranchContext {
  mason: BuildsClient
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
 * production param, for a production composition), and unless the ref is a
 * branch its Masonfile builds e2e on, for a build of the GUI ref itself
 * (`ownRef`), or, for a build branch, unless it is made from coinhub
 * (refuseE2eBranch); answers the request's params and the app its builds
 * are.
 */
async function e2eRequest(
  ctx: BuildContext,
  composition: Composition,
  options: { ownRef: boolean }
): Promise<E2eRequest> {
  const { ref, commit } = composition.gui
  // A commit with no Masonfile has no e2e param:
  const masonfile = await fileAt(ctx.cache, GUI, commit, 'Masonfile.ts')
  requireE2eParam(masonfile, ref)
  // The Masonfile refuses a branch by its name. A build branch made from a
  // store branch builds (its `e2e-build_…` name is no store branch's, and its
  // tree is Edge's); one made from coinhub keeps coinhub's project, whose
  // develop deploy patches fail to apply, so it is blocked as coinhub is:
  refuseE2eBranch(masonfile, ref, options)
  const request = e2eRequestOf(masonfile, composition.production, ref)
  ctx.say(`e2e app ${request.app}`)
  return request
}

/** A build requested (or a run in flight joined), to wait for. */
interface Requested {
  branch: string
  commit: string
  run: string
}

/** What a claim answers: complete builds to reuse, or a build to wait for. */
type Claimed = BuildAnswer | Requested

/**
 * A branch and the commit its builds are for: one to build on, or one whose
 * complete builds are reused.
 */
interface Branch {
  branch: string
  commit: string
}

const reusedAnswer = (
  composition: Composition,
  hash: string | undefined,
  { branch, commit }: Branch,
  builds: Record<Platform, MasonBuild>
): BuildAnswer => ({
  composition,
  hash,
  branch,
  commit,
  run: builds.ios.run ?? builds.android.run ?? '-',
  builds,
  reused: true
})

/**
 * Joins the build run in flight for a branch commit (`activeRun`, which
 * matches on its params, `production` among them), else requests one
 * (`ensureRun`; not mason.ts's `requestRun`, which always posts a new run).
 * A run in flight when the caller looked for complete builds may have
 * finished since, and is in flight no more: so when none is, `reused` (the
 * caller's look for complete builds) looks again before a build is
 * requested, and a build that just finished is reused, not built twice.
 */
async function ensureBuildRun(
  ctx: BuildContext,
  composition: Composition,
  { branch, commit }: Branch,
  request: E2eRequest,
  reused?: () => Promise<BuildAnswer | undefined>
): Promise<Claimed> {
  const run: RunRequest = {
    project: GUI_PROJECT,
    branch,
    commit,
    params: request.params
  }
  if (reused != null) {
    // Looks, whose failure is this run's alone (ownLook):
    const joined = await ownLook(async () => await activeRun(ctx.mason, run))
    if (joined != null) {
      ctx.say(`joining Mason run ${joined}`)
      return { branch, commit, run: joined }
    }
    const done = await ownLook(reused)
    if (done != null) return done
  }
  // (ensureRun looks for a run in flight once more before it requests one)
  const id = await ensureRun(
    waitContext(ctx),
    run,
    'build',
    composition.gui.ref
  )
  return { branch, commit, run: id }
}

/** Answers a claim's reused builds, or waits for the build it requested. */
async function answerOf(
  ctx: BuildContext,
  composition: Composition,
  hash: string | undefined,
  claimed: Claimed
): Promise<BuildAnswer> {
  if ('builds' in claimed) return claimed
  const { branch, commit, run } = claimed
  await waitRun(waitContext(ctx), 'build', run, composition.gui.ref)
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
    const request = await e2eRequest(ctx, composition, { ownRef: true })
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
  const request = await e2eRequest(ctx, composition, { ownRef: false })

  // A branch of this composition with complete builds is reused at once:
  const found = await findBranch(ctx, composition, plan, hash, request)
  if (found != null && 'builds' in found) return found

  // Otherwise claim the composition, so runs of it started at once pack,
  // push and request it once. Under the claim the branch is looked for
  // again: a run that waited finds the claimer's branch, its run in flight
  // joined or its builds reused if that run just finished (ensureBuildRun),
  // and builds nothing itself. Only a run that found no branch fetches
  // origin again, to see one another run pushed; one that found a branch
  // fetched seconds ago, and looks again for its builds. A look that fails
  // fails this run alone (ownLook):
  const claimed = await claimComposition<Claimed>(
    ctx,
    {
      key: hash,
      label: `composition ${hash.slice(0, 8)}`,
      holdMs: packsAndPushMs(plan, ctx.buildTimeoutMinutes)
    },
    async () => {
      const again = await ownLook(
        async () =>
          await findBranch(ctx, composition, plan, hash, request, {
            fetch: found == null
          })
      )
      if (again == null)
        return await packAndRequest(ctx, composition, plan, hash, request)
      if ('builds' in again) return again
      return await ensureBuildRun(
        ctx,
        composition,
        again,
        request,
        async () => {
          const builds = await findE2eBuilds(
            ctx.mason,
            again.branch,
            again.commit,
            request.app
          )
          return isComplete(builds)
            ? reusedAnswer(composition, hash, again, builds)
            : undefined
        }
      )
    }
  )
  return await answerOf(ctx, composition, hash, claimed)
}

/**
 * The claim key of a composition with no module `--with`: its GUI ref,
 * commit and app (production or not).
 */
export const ownRefClaimKey = (
  composition: Pick<Composition, 'gui' | 'production'>
): string =>
  `gui-${base16
    .stringify(
      createHash('sha256')
        .update(
          JSON.stringify([
            composition.gui.ref,
            composition.gui.commit,
            composition.production
          ])
        )
        .digest()
    )
    .toLowerCase()}`

/**
 * Runs `fn` holding a composition's claim, `<cache>/claims/<key>/` (cache.ts's
 * `claim`), from finding no complete build until the build is requested. A
 * holder that packs names in the claim when its packs and push must end
 * (`holdMs`, packs.ts's packsAndPushMs). A waiter waits while the holder's
 * process lives, up to `buildTimeoutMinutes`, or that long past the moment
 * the holder named; takes over a claim whose process is gone; and fails at
 * once with the holder's error when the holder failed while this run
 * waited (not when its own setup or its look failed: the waiter then runs
 * its own checks and looks itself).
 */
async function claimComposition<T>(
  ctx: BuildContext,
  what: { key: string; label: string; holdMs?: number },
  fn: () => Promise<T>
): Promise<T> {
  return await claim(
    { ...ctx.cache, say: ctx.say },
    what.key,
    {
      label: what.label,
      step: 'its build request',
      waitMs: ctx.buildTimeoutMinutes * 60 * 1000,
      holdMs: what.holdMs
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
  const own: Branch = {
    branch: composition.gui.ref,
    commit: composition.gui.commit
  }
  const reused = async (): Promise<BuildAnswer | undefined> => {
    const found = await findE2eBuilds(
      ctx.mason,
      own.branch,
      own.commit,
      request.app
    )
    return isComplete(found)
      ? reusedAnswer(composition, undefined, own, found)
      : undefined
  }
  const before = await reused()
  if (before != null) return before
  const claimed = await claimComposition<Claimed>(
    ctx,
    {
      key: ownRefClaimKey(composition),
      label: `composition ${own.branch}@${own.commit.slice(0, 8)}`
    },
    async () => await ensureBuildRun(ctx, composition, own, request, reused)
  )
  return await answerOf(ctx, composition, undefined, claimed)
}

/**
 * The composition's build branch on origin: one whose builds are complete,
 * answered as reused, else the newest, answered for the caller to build on.
 * Undefined when there is none. Fetches origin first unless `fetch` is false.
 */
async function findBranch(
  ctx: BuildContext,
  composition: Composition,
  plan: PackPlan,
  hash: string,
  request: E2eRequest,
  options: { fetch: boolean } = { fetch: true }
): Promise<BuildAnswer | Branch | undefined> {
  if (options.fetch) await fetchOrigin(ctx.cache, GUI)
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
      return reusedAnswer(composition, hash, item, found)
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
  const run4 = ctx.run4?.() ?? newRunId()
  const branch = buildBranchOf(composition, plan.modules, hash, run4)
  ctx.say(`build branch ${branch}`)

  // The checks of this run's own setup (its keys, this Mac's tools, its push
  // access) run under the claim, but a failure of theirs is not passed to
  // the runs that wait on it (ownSetup): each runs its own.
  // The pack cache's read is the testing key's check:
  const testing = await ownSetup(async () => await ctx.testingKey())
  const packCache = {
    s3: ctx.s3For(testing),
    key: testing.key,
    bucket: testing.bucket
  }
  // The pack cache's reads, like the looks below at how each module packs,
  // look at what is still to do: a failure of theirs is this run's alone
  // too (ownLook).
  const cached = new Map<string, PackRecord>()
  for (const level of plan.levels) {
    for (const m of level) {
      const record = await ownLook(
        async () => await readPackRecord(packCache, m)
      )
      if (record != null) cached.set(m.module, record)
    }
  }

  // Every check that can block, before any pack, push or Mason request.
  // buildComposition's e2eRequest has already checked the Masonfile's params.
  // (a pack on the builds server needs neither DEV_SPACE nor a Mac)
  for (const level of plan.levels)
    for (const m of level)
      if (
        !cached.has(m.module) &&
        (await ownLook(async () => await packPathOf(ctx.cache, m))) === 'local'
      )
        await ownSetup(async () => {
          await checkLocalPack(ctx, m)
        })
  await ownSetup(async () => {
    await checkPushAccess(ctx, gui.commit, branch)
  })

  await runPacks({ ...ctx, packCache, run4: () => run4 }, plan, cached)
  const pushed = await pushBuildBranch(ctx, {
    composition,
    plan,
    hash,
    branch,
    run4
  })
  if (!pushed.pushed) {
    // Only a `<run4>` drawn twice for one composition lands here:
    throw new HarnessFault(`origin refused ${branch}: it already exists`)
  }
  return await ensureBuildRun(
    ctx,
    composition,
    { branch, commit: pushed.commit },
    request
  )
}
