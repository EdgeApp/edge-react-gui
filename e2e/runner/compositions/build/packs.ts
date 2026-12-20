// The pack plan, the peer-range check, the pack cache, and running the packs.
//
// `planPacks` reads the GUI's package.json and lockfile at the GUI commit and
// each branch-named module's package.json at its commit, and answers each
// named module's planned URL and pins, the levels packs run in (deepest
// first), the GUI's root pins, and the modules dropped as the app's own.
// Every pack is recorded in the pack cache, `packs/<module>/<label>.json` in
// the testing bucket (TESTING_SPACE), so a commit is packed once from any machine. A
// branch whose commit carries the Masonfile pack workflow packs on the builds server
// (from any machine, with no DEV_SPACE); any other packs locally.

import { satisfies, validRange } from 'semver'

import { Blocked, HarnessFault } from '../../errors'
import type { SpaceKey, SpacesClient } from '../../spaces'
import {
  branchTip,
  type CacheContext,
  fileAt,
  NETWORK_TIMEOUT_MS,
  showFile
} from '../cache'
import {
  type Composition,
  GUI,
  registryEntry,
  type ResolvedModule
} from '../compositions'
import {
  LOCAL_PACK_TIMEOUT_MS,
  localPack,
  type LocalPackContext
} from './localPack'
import {
  type BuildsClient,
  finishPack,
  formatDuration,
  type PackRequest,
  startPack,
  type WaitContext
} from './mason'
import { dependsOn, pinsHash, sortedPins, tarballName } from './tarball'

export interface PlannedModule extends ResolvedModule {
  package: string
  /** The branch's package.json version, or the named version. */
  version: string
  /** The branch's package.json at its commit. */
  pkg?: Record<string, any>
  /** A branch's planned tarball URL, or a version's registry tarball. */
  url: string
  /** The pins packed into it (sorted), by package name. */
  pins: Record<string, string>
  level: number
  /** Its value in the composition hash. */
  value: string
  /** `<commit>[-p<pinsHash6>]`, for a branch. */
  label?: string
  /** Whether the GUI's package.json takes it. */
  root: boolean
  /** How a branch packs, once `packPathOf` has looked. */
  packPath?: PackPath
}

/** A branch packs on the builds server when its commit carries the pack workflow, else locally. */
export type PackPath = 'mason' | 'local'

export interface PackPlan {
  /** The modules kept, in modules.json order. */
  modules: PlannedModule[]
  /** The branch modules to pack, level by level, deepest first. */
  levels: PlannedModule[][]
  /** What the GUI's package.json pins, by package: a URL or a bare version. */
  rootPins: Record<string, string>
  /** One line per module dropped as the app's own. */
  dropped: string[]
}

export interface PlanContext {
  cache: CacheContext
  fetchFn: typeof fetch
  publicBase: string
}

const isBranch = (m: { commit?: string }): boolean => m.commit != null

/** The label a branch pack's worktree and cache record use. */
export const labelOf = (commit: string, pins: Record<string, string>): string =>
  Object.keys(pins).length > 0 ? `${commit}-p${pinsHash(pins)}` : commit

/** `<module>@<commit8>[-p<pinsHash6>]`, as a pack line names it. */
export const packNameOf = (m: PlannedModule): string =>
  `${m.module}@${(m.commit ?? '').slice(0, 8)}${
    Object.keys(m.pins).length > 0 ? `-p${pinsHash(m.pins)}` : ''
  }`

async function readJsonAt(
  ctx: PlanContext,
  module: string,
  commit: string,
  path: string
): Promise<any> {
  const text = await showFile(ctx.cache, module, commit, path)
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new HarnessFault(`${module}'s ${path} at ${commit} is not JSON`)
  }
}

/** Plans the packs of a composition and runs the peer check. */
export async function planPacks(
  ctx: PlanContext,
  composition: Composition
): Promise<PackPlan> {
  const { gui } = composition
  const guiPkg = await readJsonAt(ctx, GUI, gui.commit, 'package.json')
  const guiLock = await readJsonAt(ctx, GUI, gui.commit, 'package-lock.json')

  const planned: PlannedModule[] = []
  for (const item of composition.modules) {
    const pkgName = item.spec.package ?? item.module
    if (item.commit != null) {
      const pkg = await readJsonAt(
        ctx,
        item.module,
        item.commit,
        'package.json'
      )
      planned.push({
        ...item,
        package: pkgName,
        version: String(pkg.version),
        pkg,
        url: '',
        pins: {},
        level: 0,
        value: '',
        root: false
      })
    } else {
      const registry = item.registry!
      planned.push({
        ...item,
        package: pkgName,
        version: registry.version,
        url: registry.dist.tarball,
        pins: {},
        level: 0,
        value: `npm:${registry.version}`,
        root: false
      })
    }
  }

  // Edges: a named module D is pinned into each named branch module C that
  // its pinnedInto names, or (with "*") whose package.json names it.
  const edges = new Map<string, PlannedModule[]>() // consumer -> deeper
  const targets = new Map<string, PlannedModule[]>() // deeper -> consumers
  for (const d of planned) {
    const into = d.spec.pinnedInto ?? []
    d.root = into.includes('root')
    targets.set(d.module, [])
    for (const c of planned) {
      if (c === d || c.pkg == null) continue
      const explicit = into.includes(c.module)
      const names = dependsOn(c.pkg, d.package)
      if (explicit && !names)
        throw new Blocked(`${c.module}@${c.ref} does not depend on ${d.module}`)
      if (explicit || (into.includes('*') && names)) {
        edges.set(c.module, [...(edges.get(c.module) ?? []), d])
        targets.get(d.module)?.push(c)
      }
    }
    if (d.root && !dependsOn(guiPkg, d.package))
      throw new Blocked(`${GUI}@${gui.ref} does not depend on ${d.module}`)
  }

  peerCheck(guiLock, planned)

  // Levels: one more than the deepest module pinned into it.
  const levelOf = (m: PlannedModule, seen: string[] = []): number => {
    if (seen.includes(m.module))
      throw new HarnessFault(`modules.json pins ${m.module} into itself`)
    const deeper = edges.get(m.module) ?? []
    return deeper.length === 0
      ? 0
      : 1 + Math.max(...deeper.map(d => levelOf(d, [...seen, m.module])))
  }
  for (const m of planned) m.level = levelOf(m)
  const byLevel = [...planned].sort((a, b) => a.level - b.level)

  // URLs, deepest first, since a consumer's name hashes its pins:
  for (const m of byLevel) {
    if (!isBranch(m)) continue
    const commit = m.commit!
    const pins: Record<string, string> = {}
    for (const d of edges.get(m.module) ?? []) pins[d.package] = d.url
    m.pins = sortedPins(pins)
    m.url = `${ctx.publicBase}/${tarballName(
      m.package,
      m.version,
      commit,
      m.pins
    )}`
    m.label = labelOf(commit, m.pins)
    m.value = m.label
  }

  // The app's own, consumers first, so a module pinned only into dropped
  // modules drops with them:
  const dropped = new Set<string>()
  const lines: string[] = []
  for (const m of [...byLevel].reverse()) {
    const live = (targets.get(m.module) ?? []).filter(
      c => !dropped.has(c.module)
    )
    if (live.length > 0) continue
    if (!m.root) {
      dropped.add(m.module)
      lines.push(
        `${m.module}@${m.ref} is pinned only into dropped modules; nothing to pack`
      )
      continue
    }
    const own = await appsOwn(ctx, guiLock, m)
    if (own != null) {
      dropped.add(m.module)
      lines.push(
        `${m.module}@${m.ref} is the app's own ${own}; nothing to pack`
      )
    }
  }

  const modules = planned.filter(m => !dropped.has(m.module))
  const rootPins: Record<string, string> = {}
  for (const m of modules)
    if (m.root) rootPins[m.package] = isBranch(m) ? m.url : m.version
  const levels: PlannedModule[][] = []
  for (const m of modules.filter(isBranch)) {
    while (levels.length <= m.level) levels.push([])
    levels[m.level].push(m)
  }
  return {
    modules,
    levels: levels.filter(level => level.length > 0),
    rootPins,
    dropped: lines
  }
}

/**
 * What the app already runs for a module at the root alone, when the named
 * ref changes nothing: answers the version or URL, else undefined.
 */
async function appsOwn(
  ctx: PlanContext,
  guiLock: any,
  m: PlannedModule
): Promise<string | undefined> {
  const entry = guiLock?.packages?.[`node_modules/${m.package}`]
  if (entry == null) return undefined
  const resolved: unknown = entry.resolved
  if (typeof resolved !== 'string') return undefined
  if (resolved.startsWith('https://registry.npmjs.org/')) {
    const version = String(entry.version)
    if (!isBranch(m)) return m.version === version ? version : undefined
    if (Object.keys(m.pins).length > 0) return undefined
    const registry = await registryEntry(ctx.fetchFn, m.package, version)
    return registry?.gitHead != null && registry.gitHead === m.commit
      ? version
      : undefined
  }
  return isBranch(m) && m.url === resolved ? resolved : undefined
}

/**
 * Every consumer that declares a named module in peerDependencies must
 * admit its version: the GUI lockfile's entries, with a named consumer read
 * from its own package.json or registry entry instead.
 */
export function peerCheck(guiLock: any, planned: PlannedModule[]): void {
  const named = new Map(planned.map(m => [m.package, m]))
  const consumers: Array<{
    name: string
    label: string
    peers: Record<string, string>
  }> = []
  for (const [key, entry] of Object.entries<any>(guiLock?.packages ?? {})) {
    const at = key.lastIndexOf('node_modules/')
    if (at < 0 || entry?.peerDependencies == null) continue
    const name = key.slice(at + 'node_modules/'.length)
    if (named.has(name)) continue
    consumers.push({
      name,
      label: `${name}@${String(entry.version)}`,
      peers: entry.peerDependencies
    })
  }
  for (const m of planned) {
    const peers = m.pkg?.peerDependencies ?? m.registry?.peerDependencies
    if (peers != null)
      consumers.push({ name: m.package, label: `${m.module}@${m.ref}`, peers })
  }
  for (const n of planned) {
    for (const consumer of consumers) {
      if (consumer.name === n.package) continue
      const range = consumer.peers[n.package]
      if (range == null || validRange(range) == null) continue
      if (!satisfies(n.version, range, { includePrerelease: true })) {
        throw new Blocked(
          `${n.module} ${n.version} is outside ${consumer.label}'s peerDependencies range ${range}; name a ${consumer.name} branch that widens it`
        )
      }
    }
  }
}

// ---- the pack cache ----------------------------------------------------------

/** The Masonfile's pack record, plus where it came from. */
export interface PackRecord {
  url: string
  sha512: string
  version: string
  commit: string
  pins: Record<string, string>
  uploaded: boolean
  module: string
  via: 'mason' | 'local'
  run?: string
  recordedAt: string
}

export interface PackCache {
  s3: SpacesClient
  key: SpaceKey
  bucket: string
}

export const packCacheKey = (m: PlannedModule): string =>
  `packs/${m.module}/${String(m.label)}.json`

/** A cached record whose URL is the planned one, or undefined. */
export async function readPackRecord(
  cache: PackCache,
  m: PlannedModule
): Promise<PackRecord | undefined> {
  const bytes = await cache.s3.getObject(
    cache.key,
    cache.bucket,
    packCacheKey(m)
  )
  if (bytes == null) return undefined
  try {
    const record = JSON.parse(bytes.toString('utf8')) as PackRecord
    return record.url === m.url ? record : undefined
  } catch (error) {
    return undefined
  }
}

export async function writePackRecord(
  cache: PackCache,
  m: PlannedModule,
  record: PackRecord
): Promise<void> {
  await cache.s3.putObject(
    cache.key,
    cache.bucket,
    packCacheKey(m),
    `${JSON.stringify(record, null, 2)}\n`,
    'application/json'
  )
}

// ---- which path a pack takes -------------------------------------------------

const PACK_PARAM = /\bpack\s*:\s*\{[^}]*type\s*:\s*'boolean'/
const PINS_PARAM = /\bpins\s*:\s*\{[^}]*type\s*:\s*'text'/
const PINS_INTEGRITY_PARAM = /\bpinsIntegrity\s*:\s*\{[^}]*type\s*:\s*'text'/

/**
 * Whether a Masonfile carries the pack workflow: the `pack`, `pins` and
 * `pinsIntegrity` params. One without `pinsIntegrity` predates the check of
 * each pin's sha512, so its module packs locally.
 */
export const hasPackWorkflow = (masonfile: string | undefined): boolean =>
  masonfile != null &&
  PACK_PARAM.test(masonfile) &&
  PINS_PARAM.test(masonfile) &&
  PINS_INTEGRITY_PARAM.test(masonfile)

/**
 * How a branch module packs: on the builds server when its commit's Masonfile carries
 * the pack workflow (from any machine), else locally. Remembered on the
 * module.
 */
export async function packPathOf(
  cache: CacheContext,
  m: PlannedModule
): Promise<PackPath> {
  if (m.packPath == null) {
    // No Masonfile is no pack workflow; any other failure is thrown:
    const masonfile = await fileAt(cache, m.module, m.commit!, 'Masonfile.ts')
    m.packPath =
      m.spec.masonProject != null && hasPackWorkflow(masonfile)
        ? 'mason'
        : 'local'
  }
  return m.packPath
}

// ---- running the packs -------------------------------------------------------

export interface PackRunContext extends LocalPackContext {
  packCache: PackCache
  mason: BuildsClient
  /** Waits between polls of a pack run (30 seconds). */
  pause: () => Promise<void>
  buildTimeoutMinutes: number
}

const waitContextOf = (ctx: PackRunContext): WaitContext => ({
  client: ctx.mason,
  say: ctx.say,
  now: ctx.now,
  pause: ctx.pause,
  timeoutMinutes: ctx.buildTimeoutMinutes
})

/**
 * A module's pack request: on its branch, or a commit on the default branch.
 * `sums` holds the sha512 of every tarball a pin may name, by URL: the
 * deeper levels' packs and the registry versions.
 */
async function packRequestOf(
  ctx: PackRunContext,
  m: PlannedModule,
  sums: Map<string, string>
): Promise<PackRequest> {
  const isBranchRef = (await branchTip(ctx.cache, m.module, m.ref)) != null
  const pinsIntegrity: Record<string, string> = {}
  for (const [name, url] of Object.entries(m.pins)) {
    const sum = sums.get(url)
    if (sum == null)
      throw new HarnessFault(
        `${packNameOf(m)} pins ${name} to ${url}, whose sha512 is not known`
      )
    pinsIntegrity[name] = sum
  }
  return {
    project: String(m.spec.masonProject),
    branch: isBranchRef ? m.ref : String(m.spec.defaultBranch),
    commit: m.commit!,
    pins: m.pins,
    pinsIntegrity,
    url: m.url,
    ref: m.ref
  }
}

/** Waits for a module's pack run and records it, answering the record. */
async function finishMasonPack(
  ctx: PackRunContext,
  m: PlannedModule,
  pack: PackRequest,
  run: { id: string; joined: boolean }
): Promise<PackRecord> {
  const record = await finishPack(waitContextOf(ctx), run.id, pack)
  // A joined run is another caller's, which records it too:
  if (run.joined) {
    const theirs = await readPackRecord(ctx.packCache, m)
    if (theirs != null) return theirs
  }
  const full: PackRecord = {
    ...record,
    module: m.module,
    via: 'mason',
    run: run.id,
    recordedAt: ctx.now().toISOString()
  }
  await writePackRecord(ctx.packCache, m, full)
  return full
}

/** Packs one module locally and records it. */
async function packLocally(
  ctx: PackRunContext,
  m: PlannedModule
): Promise<PackRecord> {
  const record = await localPack(ctx, m)
  await writePackRecord(ctx.packCache, m, record)
  return record
}

/**
 * Runs the plan's packs level by level, deepest first. Within a level, each
 * pack is reused from the pack cache (`cached`), or requested on the builds server (every
 * Mason pack at once, waited for together), or packed locally (one at a
 * time, beside them). Each success is recorded even when a sibling fails;
 * the level's first failure then ends the build, and the next level starts
 * only once every pack of this one has settled.
 */
export async function runPacks(
  ctx: PackRunContext,
  plan: PackPlan,
  cached: Map<string, PackRecord>
): Promise<Map<string, PackRecord>> {
  const out = new Map<string, PackRecord>()
  // The sha512 of each tarball a pin may name, by URL: the registry's for a
  // named version, and each pack's once it is recorded.
  const sums = new Map<string, string>()
  for (const m of plan.modules) {
    const sum = m.registry?.dist.integrity
    if (!isBranch(m) && sum != null) sums.set(m.url, sum)
  }
  const recorded = (m: PlannedModule, record: PackRecord): void => {
    out.set(m.module, record)
    sums.set(record.url, record.sha512)
  }
  for (const level of plan.levels) {
    const onMason: PlannedModule[] = []
    const locals: PlannedModule[] = []
    for (const m of level) {
      const hit = cached.get(m.module)
      if (hit != null) {
        recorded(m, hit)
        ctx.say(`pack ${packNameOf(m)}: cache 0s`)
      } else if ((await packPathOf(ctx.cache, m)) === 'mason') {
        onMason.push(m)
      } else {
        locals.push(m)
      }
    }

    const failures = new Map<string, unknown>()
    const settle = async (
      m: PlannedModule,
      start: number,
      how: string,
      pack: () => Promise<PackRecord>
    ): Promise<void> => {
      try {
        const record = await pack()
        recorded(m, record)
        ctx.say(
          `pack ${packNameOf(m)}: ${how} ${formatDuration(
            ctx.now().getTime() - start
          )}${
            record.uploaded
              ? ''
              : ' (already on the dev Space; recorded without uploading)'
          }`
        )
      } catch (error) {
        failures.set(m.module, error)
      }
    }

    // Every Mason pack of the level is requested (or joined) before any is
    // waited for:
    const start = ctx.now().getTime()
    const started = await Promise.all(
      onMason.map(async m => {
        try {
          const pack = await packRequestOf(ctx, m, sums)
          return { m, pack, run: await startPack(waitContextOf(ctx), pack) }
        } catch (error) {
          failures.set(m.module, error)
          return undefined
        }
      })
    )
    await Promise.all([
      ...started.map(async item => {
        if (item == null) return
        const { m, pack, run } = item
        await settle(
          m,
          start,
          `mason run ${run.id}`,
          async () => await finishMasonPack(ctx, m, pack, run)
        )
      }),
      (async () => {
        for (const m of locals) {
          await settle(
            m,
            ctx.now().getTime(),
            'local',
            async () => await packLocally(ctx, m)
          )
        }
      })()
    ])
    const failed = level.find(m => failures.has(m.module))
    if (failed != null) throw failures.get(failed.module)
  }
  return out
}

/**
 * How long a composition's claim may be held while its holder runs the
 * plan's packs and pushes its build branch, derived from those steps'
 * limits. The claim names the moment it runs out (cache.ts's `claim`), so
 * a run waiting for it never gives up on a holder still within them. The
 * levels run one after another, each as long as the longer of its packs on
 * the builds server (waited for together, up to `buildTimeoutMinutes`) and
 * its local packs (one after another, up to LOCAL_PACK_TIMEOUT_MS each);
 * which way a module packs is looked at only under the claim, so each
 * level counts both. The push then runs for up to NETWORK_TIMEOUT_MS. The
 * looks, checks and requests around them come within the waiters' own
 * wait past that moment.
 */
export const packsAndPushMs = (
  plan: PackPlan,
  buildTimeoutMinutes: number
): number =>
  plan.levels.reduce(
    (sum, level) =>
      sum +
      Math.max(
        buildTimeoutMinutes * 60 * 1000,
        level.length * LOCAL_PACK_TIMEOUT_MS
      ),
    NETWORK_TIMEOUT_MS
  )
