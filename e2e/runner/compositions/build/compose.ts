// Building a composition: resolve, reuse, pack, push, build, answer the
// build. With no app dependency named (or every one dropped as the app's
// own) the build is the GUI ref's own `e2e` build. Otherwise it is the build
// branch's, made once: an existing branch is reused, and a missing one is
// packed, pushed and built after every check that can block has passed.

import { HarnessFault } from '../../errors'
import type { Space } from '../../testingSecrets'
import { branchTip, fetchOrigin, showFile } from '../cache'
import {
  buildBranchOf,
  type Composition,
  compositionHash,
  GUI
} from '../compositions'
import {
  type BranchContext,
  checkPushAccess,
  compositionLines,
  pushBuildBranch
} from './branch'
import { checkLocalPack, type LocalPackContext } from './localPack'
import {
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

/** Blocks unless the GUI commit's Masonfile declares the e2e param. */
async function requireE2e(
  ctx: BuildContext,
  ref: string,
  commit: string
): Promise<void> {
  const masonfile = await showFile(
    ctx.cache,
    GUI,
    commit,
    'Masonfile.ts'
  ).catch(() => undefined)
  requireE2eParam(masonfile, ref)
}

/** A branch commit's builds: reused when complete, else built (a run in flight joined). */
async function buildOnBranch(
  ctx: BuildContext,
  composition: Composition,
  branch: string,
  commit: string,
  hash?: string
): Promise<BuildAnswer> {
  const found = await findE2eBuilds(ctx.mason, branch, commit)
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
  await requireE2e(ctx, composition.gui.ref, commit)
  return await requestBuild(ctx, composition, branch, commit, hash)
}

async function requestBuild(
  ctx: BuildContext,
  composition: Composition,
  branch: string,
  commit: string,
  hash?: string
): Promise<BuildAnswer> {
  const wait = waitContext(ctx)
  const run = await ensureRun(
    wait,
    { project: GUI_PROJECT, branch, commit, params: { e2e: true } },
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
    return await buildOnBranch(ctx, composition, gui.ref, gui.commit)
  }

  const hash = compositionHash(
    gui.commit,
    plan.modules.map(m => [m.module, m.value])
  )
  const branch = buildBranchOf(composition, plan.modules, hash)
  for (const line of compositionLines(composition, plan.modules)) ctx.say(line)
  ctx.say(`composition ${hash}`)
  ctx.say(`build branch ${branch}`)

  await fetchOrigin(ctx.cache, GUI)
  const tip = await branchTip(ctx.cache, GUI, branch)
  if (tip != null)
    return await buildOnBranch(ctx, composition, branch, tip, hash)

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

  // Every check that can block, before any pack, push or Mason request:
  await requireE2e(ctx, gui.ref, gui.commit)
  // (a pack on the builds server needs neither DEV_SPACE nor a Mac)
  for (const level of plan.levels)
    for (const m of level)
      if (!cached.has(m.module) && (await packPathOf(ctx.cache, m)) === 'local')
        await checkLocalPack(ctx, m)
  await checkPushAccess(ctx, gui.commit, branch)

  await runPacks({ ...ctx, packCache }, plan, cached)
  const pushed = await pushBuildBranch(ctx, {
    composition,
    plan,
    hash,
    branch
  })
  if (!pushed.pushed) {
    await fetchOrigin(ctx.cache, GUI)
    const theirs = await branchTip(ctx.cache, GUI, branch)
    if (theirs == null)
      throw new HarnessFault(`origin refused ${branch} but does not have it`)
    ctx.say(`${branch} was pushed by another machine first; using it`)
    return await buildOnBranch(ctx, composition, branch, theirs, hash)
  }
  return await requestBuild(ctx, composition, branch, pushed.commit, hash)
}
