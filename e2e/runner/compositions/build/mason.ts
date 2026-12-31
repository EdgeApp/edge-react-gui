// The builds server's client: published-build lookups, run requests (the e2e
// build and module packs), joining a run already in flight, the wait, and a
// pack run's record. It calls Mason's master through the library
// (masonClient.ts), which checks the TLS pin before a request byte is sent
// and ends a call that goes 120 s with nothing sent or received. The runner
// never names a Mason node: the requested commit's Masonfile selectors decide
// where each stage runs.

import { randomUUID } from 'node:crypto'

import type {
  Build,
  MasonMaster,
  Run,
  RunRequest as MasonRunRequest,
  RunStatus
} from '@edge.app/mason'

import { masonCodeOf } from '../../../core/device'
import { Blocked, HarnessFault, sentenceOf, wireStatusOf } from '../../errors'
import { isNotJson, type Master, outcomeOf } from '../../masonClient'
import { masterAwayOf, networkCode } from '../../masonOutage'
import { sortedPins } from './tarball'

/** How long a read rides out the builds server being away, and the waits between tries. */
export const BUILDS_OUTAGE_MS = 5 * 60 * 1000
export const BUILDS_BACKOFF_MS = [2_000, 4_000, 8_000, 16_000, 30_000]

/** The builds server stayed away past the ride: a harness error naming the outage. */
export class BuildsOutage extends HarnessFault {
  code: string
  minutes: number
  constructor(code: string, minutes: number, what: string) {
    super(
      `the builds server was unreachable for ${minutes}m (${code}) during ${what}`
    )
    this.code = code
    this.minutes = minutes
  }
}

/**
 * Makes a read; while the builds server's gateway answers it 502, 503 or 504,
 * or its connection is lost or goes silent, says one line, backs off from 2 s
 * doubling to 30 s, and tries again, for up to `limitMs`; says one line when
 * the builds server is back. Past the limit it throws `BuildsOutage`. Any
 * other failure is thrown as it is.
 */
export async function rideBuilds<T>(
  send: () => Promise<T>,
  options: {
    what: string
    sleep: (ms: number) => Promise<void>
    clock: () => number
    say: (line: string) => void
    limitMs?: number
  }
): Promise<T> {
  const limitMs = options.limitMs ?? BUILDS_OUTAGE_MS
  let started: number | undefined
  let waited = 0
  const back = (): void => {
    if (started != null)
      options.say(
        `the builds server is back after ${formatDuration(
          Math.max(options.clock() - started, waited)
        )} (${options.what})`
      )
  }
  for (let attempt = 0; ; attempt++) {
    let why: string | undefined
    try {
      const answer = await send()
      back()
      return answer
    } catch (error) {
      why = masterAwayOf(error)
      if (why == null) {
        if (wireStatusOf(error) != null) back()
        throw error
      }
    }
    started = started ?? options.clock()
    const gone = Math.max(options.clock() - started, waited)
    if (gone >= limitMs)
      throw new BuildsOutage(why, Math.round(limitMs / 60_000), options.what)
    if (attempt === 0)
      options.say(
        `the builds server is away (${why}) during ${
          options.what
        }; retrying for up to ${Math.round(limitMs / 60_000)} min`
      )
    const wait = Math.min(
      BUILDS_BACKOFF_MS[Math.min(attempt, BUILDS_BACKOFF_MS.length - 1)],
      limitMs - gone
    )
    await options.sleep(wait)
    waited += wait
  }
}

type Ask<T> = (client: MasonMaster) => Promise<T>

/**
 * The builds server, on the work key. A refused key or pin blocks, naming the
 * key's source and the permission; `what` is the call as people say it.
 */
export interface BuildsClient {
  /** The work target's origin, for run links. */
  url: string
  /** A read: it rides out the builds server being away; a refusal is a `HarnessFault`. */
  read: <T>(what: string, permission: string, ask: Ask<T>) => Promise<T>
  /** A write, sent once: it may have been taken, and its caller decides what to do next. */
  send: <T>(what: string, permission: string, ask: Ask<T>) => Promise<T>
}

export function buildsClient(options: {
  /** The master, on the work key. */
  master: Master
  /** The outage ride's clock and sleep (tests inject them), and its log. */
  sleep?: (ms: number) => Promise<void>
  clock?: () => number
  say?: (line: string) => void
  /** How long a read rides out the builds server being away. */
  outageMs?: number
}): BuildsClient {
  const {
    master,
    sleep = async ms => {
      await new Promise(resolve => setTimeout(resolve, ms))
    },
    clock = Date.now,
    say = () => undefined,
    outageMs = BUILDS_OUTAGE_MS
  } = options
  const { target } = master
  const send: BuildsClient['send'] = async (what, permission, ask) => {
    try {
      return await master.call(ask)
    } catch (error) {
      throw outcomeOf(error, { target, call: what, permission })
    }
  }
  return {
    url: target.origin,
    send,
    read: async (what, permission, ask) => {
      try {
        return await rideBuilds(async () => await send(what, permission, ask), {
          what,
          sleep,
          clock,
          say,
          limitMs: outageMs
        })
      } catch (error) {
        const status = wireStatusOf(error)
        if (status == null) throw error
        if (isNotJson(error))
          throw new HarnessFault(`Mason answered ${what} with no JSON`)
        throw new HarnessFault(
          `Mason answered ${status} to ${what}: ${sentenceOf(error)}`
        )
      }
    }
  }
}

// ---- builds ----------------------------------------------------------------

export const GUI_PROJECT = 'edge-react-gui'
export const PLATFORMS = ['ios', 'android'] as const
export type Platform = (typeof PLATFORMS)[number]

/** A published build, in the fields the runner reads. */
export type MasonBuild = Pick<
  Build,
  'id' | 'variant' | 'branch' | 'commit' | 'publishedAt' | 'run'
> & {
  platform: string
  /** The id of the app the build installs, as Mason recorded it from the build. */
  bundleId?: string
  version?: string
  buildNumber?: string
}

export type E2eBuilds = Partial<Record<Platform, MasonBuild>>

/** Whether both platforms have a build. */
export const isComplete = (
  builds: E2eBuilds
): builds is Record<Platform, MasonBuild> =>
  builds.ios != null && builds.android != null

function newestPerPlatform(rows: MasonBuild[]): E2eBuilds {
  const out: E2eBuilds = {}
  for (const row of rows) {
    if (!(PLATFORMS as readonly string[]).includes(row.platform)) continue
    const platform = row.platform as Platform
    const have = out[platform]
    if (have == null || row.publishedAt > have.publishedAt) out[platform] = row
  }
  return out
}

/** Whether an error is a failed read's own: a refusal, an outage or a broken answer. */
const isReadFailure = (error: unknown): boolean =>
  error instanceof Blocked ||
  error instanceof HarnessFault ||
  masonCodeOf(error) != null

/** The most builds Mason lists at once. */
export const BUILD_PAGE = 500

/** Lists the GUI's e2e builds, the newest first. */
async function listE2eBuilds(
  client: BuildsClient,
  limit: number,
  { branch, platform }: { branch?: string; platform?: Platform } = {}
): Promise<MasonBuild[]> {
  return await client.read(
    'the build list',
    'builds.read',
    async master =>
      await master.builds.list({
        project: GUI_PROJECT,
        branch,
        platform,
        variant: 'e2e',
        limit
      })
  )
}

/**
 * The e2e builds of `app` at a commit on a branch, newest per platform: a
 * develop build is never reused for a production run, nor the reverse. A
 * build whose app Mason did not record is not reused.
 */
export async function findE2eBuilds(
  client: BuildsClient,
  branch: string,
  commit: string,
  app: string
): Promise<E2eBuilds> {
  const rows = await listE2eBuilds(client, 50, { branch })
  return newestPerPlatform(
    rows.filter(row => row.commit === commit && row.bundleId === app)
  )
}

/**
 * The newest e2e build of `app` for one platform at a commit, whole or its
 * first digits, on any branch. One Mason does not have is a block, saying what
 * it has instead: nothing is requested for it.
 */
export async function findCommitBuild(
  client: BuildsClient,
  commit: string,
  platform: Platform,
  app: string
): Promise<MasonBuild> {
  const rows = await listE2eBuilds(client, BUILD_PAGE, { platform })
  const isAtCommit = (row: MasonBuild): boolean => row.commit.startsWith(commit)
  const atCommit = rows.filter(isAtCommit)
  const ofApp = atCommit.filter(row => row.bundleId === app)
  const commits = [...new Set(ofApp.map(row => row.commit))]
  if (commits.length > 1)
    throw new Blocked(
      `${commit} is the start of several commits with an e2e build for ${platform}: ${commits.join(
        ', '
      )}. Give more of it`
    )
  const build = newestPerPlatform(ofApp)[platform]
  if (build != null) return build
  const missing = `no e2e build of ${commit} for ${platform}`
  // Past a full page there may be older ones, so its message says how far the
  // look-up went, and not that Mason has none:
  const looked = `only the newest ${BUILD_PAGE} e2e builds were looked at`
  if (atCommit.length > 0) {
    const apps = new Set(
      atCommit.map(row => row.bundleId ?? 'an app not recorded')
    )
    throw new Blocked(
      `${missing} of the app ${app}: Mason has one of ${[...apps].join(
        ', '
      )} (add or drop --production)${
        rows.length >= BUILD_PAGE ? `; ${looked}` : ''
      }`
    )
  }
  // Only for the message, whether the other platform has one. A listing that
  // fails leaves that out, since the block is already known:
  const all = await listE2eBuilds(client, BUILD_PAGE).catch(
    (error: unknown) => {
      if (isReadFailure(error)) return undefined
      throw error
    }
  )
  const other = all?.find(isAtCommit)
  const isFull = [rows, all].some(list => (list?.length ?? 0) >= BUILD_PAGE)
  const found =
    all == null
      ? []
      : other != null
      ? [`Mason has one for ${other.platform}`]
      : isFull
      ? ['none was found']
      : ['Mason has none of that commit']
  const said = [...found, ...(isFull ? [looked] : [])].join('; ')
  throw new Blocked(
    `${missing}${
      said === '' ? '' : `: ${said}`
    }. Mason keeps a build two weeks. To make one, check out a branch that is on origin and whose HEAD is that commit, and run npm run -s e2e -- build${
      app === PRODUCTION_APP ? ' --production' : ''
    }`
  )
}

/** The e2e builds a finished run published; a missing platform is a harness error. */
export async function runBuilds(
  client: BuildsClient,
  run: string
): Promise<Record<Platform, MasonBuild>> {
  const builds = newestPerPlatform(
    await client.read(
      'the build list',
      'builds.read',
      async master => await master.builds.list({ run, variant: 'e2e' })
    )
  )
  for (const platform of PLATFORMS) {
    if (builds[platform] == null) {
      throw new HarnessFault(
        `Mason run ${run} published no ${platform} e2e build`
      )
    }
  }
  return builds as Record<Platform, MasonBuild>
}

// ---- requests ----------------------------------------------------------------

const E2E_PARAM = /\be2e\s*:\s*\{[^}]*type\s*:\s*'boolean'/
const PRODUCTION_PARAM = /\bproduction\s*:\s*\{[^}]*type\s*:\s*'boolean'/

/** The app an e2e build is, unless the run asks for production. */
export const DEVELOP_APP = 'app.edge.develop'
/** The app a `--production` e2e build is, and any e2e build of a Masonfile without the production param. */
export const PRODUCTION_APP = 'co.edgesecure.app'

/** An e2e run's request params, and the app its builds are. */
export interface E2eRequest {
  app: string
  params: RunRequest['params']
}

/**
 * The params an e2e build request sends, and the app it builds, by the
 * GUI commit's Masonfile. A Masonfile with the production param builds the
 * develop app unless asked for production; the request always says which,
 * so a develop request never joins a production run in flight. One without
 * it (before the develop app) builds the production app, and cannot be
 * asked for it.
 */
export function e2eRequestOf(
  masonfile: string,
  production: boolean,
  ref: string
): E2eRequest {
  if (!PRODUCTION_PARAM.test(masonfile)) {
    if (production)
      throw new Blocked(
        `${ref} has no production e2e build: its Masonfile declares no production param (its e2e builds are always ${PRODUCTION_APP}); drop --production`
      )
    return { app: PRODUCTION_APP, params: { e2e: true } }
  }
  return {
    app: production ? PRODUCTION_APP : DEVELOP_APP,
    params: { e2e: true, production }
  }
}

/** The block for a GUI ref whose Masonfile has no e2e param. */
export const noE2e = (ref: string): Blocked =>
  new Blocked(
    `${ref} has no e2e build variant: its Masonfile declares no e2e param`
  )

/**
 * The branches whose Masonfile refuses the e2e variant (Masonfile.ts's
 * E2E_REFUSED_BRANCHES, refuseE2eOn): the store branches, and coinhub.
 */
export const E2E_REFUSED_BRANCHES = ['master', 'beta', 'staging', 'coinhub']

/**
 * The refused branches whose tree is not Edge's: coinhub's project builds
 * CoinHub's wallet, which the develop app's deploy patches do not apply to,
 * so a build branch made from it keeps that project and fails on a worker.
 */
const OTHER_APP_BRANCHES = ['coinhub']

/**
 * Blocks a build on a branch its Masonfile refuses the e2e variant on,
 * before Mason is asked (and before any pack or push): the run's setup would
 * fail on a worker, a harness error after a queued run. A build of the GUI
 * ref itself (`ownRef`) is blocked on every refused branch. A build branch
 * (`ref` is the GUI ref it was made from) is blocked when made from coinhub,
 * whose project it keeps, but not when made from a store branch: Mason
 * refuses a store branch by its name, which an `e2e-build_…` branch does not
 * carry, and its tree is Edge's. A Masonfile without the production param,
 * from before the refusal, refuses no branch.
 */
export function refuseE2eBranch(
  masonfile: string,
  ref: string,
  options: { ownRef: boolean }
): void {
  const refused = options.ownRef ? E2E_REFUSED_BRANCHES : OTHER_APP_BRANCHES
  if (PRODUCTION_PARAM.test(masonfile) && refused.includes(ref))
    throw new Blocked(
      `${ref} refuses the e2e variant: its Masonfile builds e2e on no store branch, nor coinhub (refuseE2eOn); run e2e from another branch`
    )
}

/** Blocks unless the GUI commit's Masonfile declares the e2e param. */
export function requireE2eParam(
  masonfile: string | undefined,
  ref: string
): asserts masonfile is string {
  if (masonfile == null || !E2E_PARAM.test(masonfile)) throw noE2e(ref)
}

/** A run request, with every field the runner always sends. */
export type RunRequest = Required<
  Pick<MasonRunRequest, 'project' | 'branch' | 'commit' | 'params'>
>

export type RunKind = 'build' | 'pack'

/**
 * Requests a run, answering its id. `ref` names the GUI ref in the no-e2e
 * block. It is one attempt: the library sends it again only when the
 * connection was refused, so that nothing had arrived. A request that met no
 * answer is thrown as it is, and may have been taken.
 */
export async function requestRun(
  client: BuildsClient,
  run: RunRequest,
  kind: RunKind,
  ref: string,
  requestId?: string
): Promise<string> {
  let answer: Run
  try {
    answer = await client.send(
      `the ${kind} request`,
      'runs.request',
      async master => await master.runs.request(run, { requestId })
    )
  } catch (error) {
    const status = wireStatusOf(error)
    if (status == null) throw error
    if (isNotJson(error))
      throw new HarnessFault(`Mason answered a ${kind} request with no JSON`)
    const sentence = sentenceOf(error)
    if (
      status === 400 &&
      sentence.includes('Unknown parameter e2e') &&
      kind === 'build'
    )
      throw noE2e(ref)
    throw new HarnessFault(
      `Mason refused the ${kind} request (${status}): ${sentence}`
    )
  }
  if (typeof answer?.id !== 'string')
    throw new HarnessFault(`Mason answered a ${kind} request with no run id`)
  return answer.id
}

const sameValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

/**
 * A queued or running run for the same project, branch and commit whose
 * params hold every requested param with the requested value. Mason stores
 * a run's params with its workflow's defaults filled in, so the match is a
 * subset, never equality.
 */
export async function activeRun(
  client: BuildsClient,
  run: RunRequest,
  options: { finished?: boolean } = {}
): Promise<string | undefined> {
  // Queued first: a run that moves from queued to running between the two
  // listings is then still found. After a lost request, a run that already
  // finished for the same commit and params is the one asked for, too.
  const statuses: RunStatus[] = ['queued', 'running']
  if (options.finished === true) statuses.push('succeeded', 'unstable')
  for (const status of statuses) {
    const rows = await client.read(
      'the run list',
      'runs.read',
      async master =>
        await master.runs.list({
          project: run.project,
          branch: run.branch,
          status
        })
    )
    const match = rows.find(
      row =>
        (row.requested_commit ?? row.commit_sha) === run.commit &&
        Object.entries(run.params).every(([name, value]) =>
          sameValue(row.params?.[name], value)
        )
    )
    if (match != null) return String(match.id)
  }
  return undefined
}

export interface WaitContext {
  client: BuildsClient
  say: (line: string) => void
  now: () => Date
  /** Waits between polls (30 seconds). */
  pause: () => Promise<void>
  timeoutMinutes: number
}

/** `1m05s`, or `12s`. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return minutes === 0
    ? `${rest}s`
    : `${minutes}m${String(rest).padStart(2, '0')}s`
}

const FINISHED = ['succeeded', 'unstable']
const FAILED = ['failed', 'cancelled', 'timed_out', 'interrupted']

/** Polls a run until it finishes, fails or the limit passes. */
export async function waitRun(
  ctx: WaitContext,
  kind: RunKind,
  id: string,
  ref: string
): Promise<Run> {
  const start = ctx.now().getTime()
  for (;;) {
    let run: Run
    try {
      run = await ctx.client.read(
        `the look at Mason run ${id}`,
        'runs.read',
        async master => await master.runs.get(id)
      )
    } catch (error) {
      if (error instanceof BuildsOutage)
        throw new HarnessFault(
          `the builds server was unreachable for ${error.minutes}m (${error.code}) while waiting on Mason run ${id}`
        )
      throw error
    }
    const status = String(run?.status)
    if (FINISHED.includes(status)) {
      const took =
        typeof run.started === 'number' && typeof run.finished === 'number'
          ? run.finished - run.started
          : ctx.now().getTime() - start
      ctx.say(`Mason run ${id} ${status} in ${formatDuration(took)}`)
      return run
    }
    if (FAILED.includes(status)) {
      const reason = String(run.reason ?? status)
      if (kind === 'build' && reason.includes('Unknown parameter e2e'))
        throw noE2e(ref)
      throw new HarnessFault(
        `${kind} failed (Mason run ${id}): ${reason} ${ctx.client.url}/runs/${id}`
      )
    }
    if (ctx.now().getTime() - start >= ctx.timeoutMinutes * 60000) {
      throw new HarnessFault(
        `${kind} did not finish in ${ctx.timeoutMinutes} minutes (Mason run ${id})`
      )
    }
    await ctx.pause()
  }
}

/**
 * Joins a matching run in flight, or requests one; answers its id and which.
 *
 * A request whose answer was lost may have been taken, so the run is looked
 * for before it is asked again, under the same request id. The look is made
 * once, at once, and an empty one proves nothing: Mason lists a run only when
 * its fetch of the repository ends, up to 30 minutes later, and does not
 * answer a repeated id with the first run. So a run Mason took that is not
 * yet listed is asked for twice, and both build the same commit with the same
 * params: the second costs a worker's time, and either one's builds serve.
 * Any answer, a gateway's status included, is never followed by a second
 * request.
 */
export async function startRun(
  ctx: WaitContext,
  run: RunRequest,
  kind: RunKind,
  ref: string
): Promise<{ id: string; joined: boolean }> {
  const joined = await activeRun(ctx.client, run)
  if (joined != null) {
    ctx.say(`joining Mason run ${joined}`)
    return { id: joined, joined: true }
  }
  const requestId = randomUUID()
  let id: string
  try {
    id = await requestRun(ctx.client, run, kind, ref, requestId)
  } catch (error) {
    // An answer is a fault or a block by now, whatever its words are:
    const code =
      error instanceof HarnessFault || error instanceof Blocked
        ? undefined
        : networkCode(error)
    if (code == null) throw error
    ctx.say(
      `the ${kind} request failed on the network (${code}); looking for it on the builds server before asking again`
    )
    const taken = await activeRun(ctx.client, run, { finished: true })
    if (taken != null) {
      ctx.say(`joining Mason run ${taken}`)
      return { id: taken, joined: true }
    }
    id = await requestRun(ctx.client, run, kind, ref, requestId)
  }
  ctx.say(`requested Mason run ${id} (${kind} ${run.project} ${run.branch})`)
  return { id, joined: false }
}

/** Joins a matching run in flight, or requests one; answers its id. */
export async function ensureRun(
  ctx: WaitContext,
  run: RunRequest,
  kind: RunKind,
  ref: string
): Promise<string> {
  return (await startRun(ctx, run, kind, ref)).id
}

// ---- packs -----------------------------------------------------------------

/** The Masonfile's pack record: the upload stage's output. */
export interface MasonPackRecord {
  url: string
  sha512: string
  version: string
  commit: string
  pins: Record<string, string>
  uploaded: boolean
}

export interface PackRequest {
  /** The builds server's project slug. */
  project: string
  /** The module's ref when it is a branch, else the project's default branch. */
  branch: string
  commit: string
  /** The pins packed into it, by package name. */
  pins: Record<string, string>
  /** Each pin's sha512 integrity, by package name, which the pack checks its lockfile against. */
  pinsIntegrity: Record<string, string>
  /** The tarball URL the pack must answer. */
  url: string
  /** The module's ref, for messages. */
  ref: string
}

/** The run request for a pack: `pack` true, and the sorted pins and their sha512s as JSON. */
export const packRunRequest = (pack: PackRequest): RunRequest => ({
  project: pack.project,
  branch: pack.branch,
  commit: pack.commit,
  params: {
    pack: true,
    pins: JSON.stringify(sortedPins(pack.pins)),
    pinsIntegrity: JSON.stringify(sortedPins(pack.pinsIntegrity))
  }
})

const shown = (value: unknown): string =>
  value === undefined ? 'missing' : JSON.stringify(value)

/**
 * The pack record a finished pack run answers, from its `upload` stage's
 * output: its URL, commit and pins must be the requested ones and its
 * sha512 an integrity, or it is a harness error naming the field.
 */
export function packRecordOf(
  run: any,
  id: string,
  pack: PackRequest
): MasonPackRecord {
  const stages: any[] = Array.isArray(run?.stages) ? run.stages : []
  const output = stages.find(stage => stage?.name === 'upload')?.output
  const fail = (field: string, value: unknown, expected: string): never => {
    throw new HarnessFault(
      `Mason run ${id}'s pack record ${field} is ${shown(
        value
      )}, expected ${expected}`
    )
  }
  if (output == null || typeof output !== 'object')
    fail('(the upload stage output)', output, 'a pack record')
  if (output.url !== pack.url) fail('url', output.url, pack.url)
  if (output.commit !== pack.commit) fail('commit', output.commit, pack.commit)
  const pins = sortedPins(pack.pins)
  const got =
    output.pins != null && typeof output.pins === 'object'
      ? JSON.stringify(sortedPins(output.pins))
      : undefined
  if (got !== JSON.stringify(pins))
    fail('pins', output.pins, JSON.stringify(pins))
  const sha512: unknown = output.sha512
  if (typeof sha512 !== 'string' || !sha512.startsWith('sha512-'))
    fail('sha512', sha512, 'sha512-…')
  if (typeof output.version !== 'string')
    fail('version', output.version, 'a version')
  return {
    url: output.url,
    sha512: output.sha512,
    version: output.version,
    commit: output.commit,
    pins,
    uploaded: output.uploaded === true
  }
}

/** Requests a pack on the builds server, or joins the same pack in flight. */
export async function startPack(
  ctx: WaitContext,
  pack: PackRequest
): Promise<{ id: string; joined: boolean }> {
  return await startRun(ctx, packRunRequest(pack), 'pack', pack.ref)
}

/** Waits for a pack run and answers its checked record. */
export async function finishPack(
  ctx: WaitContext,
  id: string,
  pack: PackRequest
): Promise<MasonPackRecord> {
  const run = await waitRun(ctx, 'pack', id, pack.ref)
  return packRecordOf(run, id, pack)
}

/**
 * Packs a module on the builds server: requests `pack` with its pins (or joins the same
 * pack in flight), waits for it, and answers its checked record.
 */
export async function requestPack(
  ctx: WaitContext,
  pack: PackRequest
): Promise<{ record: MasonPackRecord; run: string; joined: boolean }> {
  const { id, joined } = await startPack(ctx, pack)
  return { record: await finishPack(ctx, id, pack), run: id, joined }
}
