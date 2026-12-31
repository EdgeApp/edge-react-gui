// `lane run`: one lane of `e2e/lanes.json` on one surface, its scenarios in
// order on one build, one stack and one leased phone, with the app installed
// once, and again after a scenario whose `clearState` broke. In order:
//
//   1. read the lane and its specs, and hold it to the lane rules
//      (core/lanes.ts), to modules --with knows and to one phone on the
//      surface (planLane);
//   2. fetch the testing secrets it needs, and its secret worlds
//      (secretWorlds.ts), each once and into memory only, and check the
//      devices target lists a phone for it;
//   3. build the checkout's CLI, when a scenario calls it, and the app with
//      the lane's `with`, each once for the whole lane;
//   4. bring up one stack, in the lane's push mode, for
//      LANE_STACK_TTL_MINUTES;
//   5. run each scenario with run.ts's `runTest` on that stack and the lane's
//      phone, which restores its worlds and clears and links the app each
//      time. A scenario that fails does not stop the next. One that ends
//      before the lane has a phone does, so a phone is waited for once, and
//      so does one whose own code will not stop, since it shares the stack.
//      So does one that did not pass and whose phone's lease has ended: its
//      app, still signed in, can then no longer be stopped;
//   6. after scenarios on secret worlds, stop the app, and once the phone is
//      released look whether the worlds' accounts sent anything
//      (checkUnspent), while the stack is still up. A spend, or an account
//      nobody could read, makes the lane a harness error even when no
//      scenario asked for that account, unless one still counts as failed;
//   7. release the phone, if step 6 has not, and take the stack down unless a
//      scenario failed:
//      a failed lane's stack is kept for a re-run of that scenario alone, and
//      the app on the phone is stopped first, so it cannot sync into it. The
//      stack of a lane that could not stop it, or lost its lease, is not kept.
//
// A lane that takes funds (funds.ts) has the pool asked in step 2, and runs once
// a UTC day on a surface. Once `lane.json` is final and nothing is held, it
// brings its folders home, or leaves them to `lanes run`.
//
// A stray error (contain.ts) that comes while no scenario's own code runs,
// in a scenario's set-up say, ends steps 2 to 5 as a harness error, and steps 6
// and 7 follow. One that comes while a scenario's code runs ends that scenario.
//
// `lanes run` (runLanes) runs several lanes at once, each a `lane run` in a
// process of its own, on as many phones as are free.
//
// `<lane dir>/lane.json` (LaneResult) is written once step 1 has passed, once
// the stack is up, and after each scenario; only the last write, when the lane has ended, has
// `status` and `exitCode`. A lane that cannot do that last write ends as a
// harness error, unless a scenario failed.

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { errorMessage } from '../../src/util/errorMessage'
import { masonCodeOf } from '../core/device'
import type { EdgeE2eSpec } from '../core/e2eSpec'
import { type Lane, laneLabel, laneProblems, readLanes } from '../core/lanes'
import { type LoadedSpec, validateSpec } from '../core/validate'
import { isSecretWorld } from '../core/worlds'
import type { WorldFiles } from '../stack/world'
import {
  type AppsContext,
  clearApp,
  hideKeys,
  keyMayShow,
  putPhoneBack,
  stopApp
} from './apps'
import { describeNeed } from './capabilities'
import { parseWiths } from './compositions/compositions'
import { setLockRunId } from './compositions/dirLock'
import { Containment, ignoreOutputErrors, settles, StrayError } from './contain'
import type { DevicesClient } from './devices'
import type { EdgeCli } from './edgeCli'
import {
  Blocked,
  EXIT_CODES,
  HarnessFault,
  isRunStatus,
  type RunStatus,
  setupStatusOf,
  statusOf
} from './errors'
import type { LaneAccount } from './freshAccount'
import {
  type LaneFunds,
  openLaneFunds,
  wayHome,
  type WayHomeDeps
} from './funds'
import type { FundsAccess } from './fundsAccess'
import { osMajorOf, pinsFor, readSuite, scenarioPrefix } from './goldens'
import { needsNoCaptures, type NormalizedNeeds, readNeeds } from './harness'
import { MasonWatch, spanOf } from './masonOutage'
import { candidates, excludedSet, type Held } from './mesh'
import { findRunKeys } from './oneRun'
import { hide } from './redact'
import {
  ABANDONED_WAIT_MS,
  addCost,
  checkListed,
  type LanePhone,
  readResult,
  releaseHeld,
  releaseLeftovers,
  type RunDeps,
  runTest,
  writeHidden
} from './run'
import {
  checkUnspent,
  unreadWorld,
  type UnspentCheck,
  type WalletReading
} from './secretWorlds'
import { onInterrupt } from './signals'
import { stackSuffix, stampOf } from './stacks/names'
import { noStackKeys } from './stacks/pool'

export const LANE_JSON = 'lane.json'

/**
 * How long Mason keeps a lane's stack, which it fixes when the stack is made:
 * up to an hour for the lane, with its wait for a phone, then an hour for the
 * re-run of a scenario that failed.
 */
export const LANE_STACK_TTL_MINUTES = 120

/**
 * How many ended lanes of one `lanes run` may leave their stacks up: the
 * stack pool's names are shared by every developer.
 */
export const MAX_KEPT_STACKS = 4

/**
 * How long an interrupted `lanes run` goes on, for its lanes to end and for
 * their phones and stacks to be let go. A lane first removes its scenario's
 * images, which takes up to TAKE_OVER_MS, CLEAN_MS and twice LEAVE_MS
 * (photos.ts), 150 seconds, and stops an app that shows a key, in HIDE_KEYS_MS
 * (apps.ts), 30 more. At least 40 are left for the phone and the stack.
 */
export const INTERRUPTED_WAIT_MS = 4 * 60_000

/** A Ctrl-C, a plain `kill`, and a terminal that closes. */
const INTERRUPTS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

export interface LaneOptions {
  /** The lane's name in `lanes.json`. */
  lane: string
  surface: string
  runDir?: string
  checkout: string
  /** Runs a lane that takes funds again on the same UTC day. */
  releaseCandidate?: boolean
  /** Leaves the folders in the escrow to the caller, `lanes run`. */
  leaveFunds?: boolean
}

export interface LaneResult {
  lane: string
  id: string
  surface: string
  /** Its phone's lease label, this run's alone: `lanes run` releases by it. */
  label: string
  /** Absent until the lane has ended, as `exitCode` is. */
  status?: RunStatus
  exitCode?: number
  /**
   * Why the lane itself stopped, before or between its scenarios, or on a
   * stray error in a scenario's set-up. Else, for a harness error, the
   * wallets that the check after the last scenario holds against it.
   */
  reason?: string
  with: Record<string, string>
  /** `kept` is true only when the lane has ended and left its stack up. */
  stack?: { id: string; name: string; kept: boolean; expiresAt?: string }
  phone?: { id: string; class: string; os?: string }
  startedAt: string
  /** Elapsed, to a tenth, as each scenario's are. */
  minutes: number
  scenarios: Array<{
    /** `<spec id>#<scenario>`. */
    id: string
    /**
     * Absent until it has ended, so the one a lane died in, or a stray error
     * ended the lane in, may have none, as those after it have none. One the
     * lane stopped before, for want of a phone say, has a status, a
     * `not run: …` reason and no `runDir`.
     */
    status?: RunStatus
    reason?: string
    minutes: number
    runDir?: string
    /** Its folder in the escrow, when it took funds. */
    fundsFolder?: string
  }>
  /**
   * What the check after the last scenario says of each wallet of the secret
   * worlds its scenarios ran on; absent when there were none.
   */
  unspent?: WalletReading[]
}

export interface LaneAnswer {
  status: RunStatus
  exitCode: number
  /** Empty when the lane was refused before it had a directory. */
  laneDir: string
  reason?: string
}

/** A lane that may run on a surface: its scenarios and the one phone they need. */
export interface LanePlan {
  lane: Lane
  /** The lane's `with`, as `--with` takes them. */
  withs: string[]
  /** The phone every scenario needs. */
  role: NormalizedNeeds['surfaces'][number]['roles'][number]
  scenarios: Array<{
    id: string
    specId: string
    scenario: string
    file: string
    needs: NormalizedNeeds
  }>
}

/** What every run id of a lane on a surface starts with. */
const runIdPrefix = (lane: string, surface: string): string =>
  `lane-${lane}-${surface}-`

/** The lease label of a lane's run id, or what it starts with, given that. */
const leaseLabel = (runId: string): string => `edge-e2e ${runId}`

/** Best first: a lane's status is the worst of its scenarios' and its own. */
const WORST_LAST: RunStatus[] = [
  'passed',
  'unbaselined',
  'needs-review',
  'blocked',
  'harness-error',
  'failed'
]

export function worstStatus(statuses: RunStatus[]): RunStatus {
  return statuses.reduce<RunStatus>(
    (worst, status) =>
      WORST_LAST.indexOf(status) > WORST_LAST.indexOf(worst) ? status : worst,
    'passed'
  )
}

/** The minutes from one time to another, to a tenth. */
const minutesBetween = (from: Date, to: Date): number =>
  Math.round((to.getTime() - from.getTime()) / 6000) / 10

/** Runs a check; an error it throws then starts with what was checked. */
function checking<T>(what: string, check: () => T): T {
  try {
    return check()
  } catch (error) {
    const message = `${what}: ${errorMessage(error)}`
    throw setupStatusOf(error) === 'blocked'
      ? new Blocked(message)
      : new HarnessFault(message)
  }
}

/**
 * Reads a lane and checks that it can run on the surface, with nothing
 * procured. An unknown or empty lane, one that breaks a lane rule or builds
 * with an unknown module, a scenario without the surface, a surface of several
 * roles and scenarios that need different phones each block.
 */
export function planLane(
  load: RunDeps['load'],
  options: Pick<LaneOptions, 'lane' | 'surface' | 'checkout'>
): LanePlan {
  const e2eDir = join(options.checkout, 'e2e')
  const { lanes, problems } = readLanes(e2eDir)
  const lane = lanes.find(({ name }) => name === options.lane)
  if (lane == null)
    throw new Blocked(
      [
        `e2e/lanes.json has no lane ${options.lane}; it has ${lanes
          .map(({ name }) => name)
          .join(', ')}`,
        ...problems
      ].join('\n')
    )
  if (lane.scenarios.length === 0)
    throw new Blocked(`${laneLabel(lane)} has no scenarios yet`)
  const withs = Object.entries(lane.with ?? {}).map(
    ([module, ref]) => `${module}=${ref}`
  )
  checking(`${laneLabel(lane)}: with`, () => parseWiths(withs))

  // Only this lane's specs, so a broken spec elsewhere does not stop it:
  const specs: LoadedSpec[] = []
  const broken: string[] = []
  const needsOf = new Map<string, { file: string; needs: NormalizedNeeds }>()
  for (const specId of new Set(lane.scenarios.map(id => id.split('#')[0]))) {
    const file = join(e2eDir, 'tests', `${specId}.e2e.ts`)
    // laneProblems names the scenarios of a spec that is not there:
    if (!existsSync(file)) continue
    const { spec, harness } = checking(`${specId}: does not load`, () =>
      load(file)
    )
    const found = checking(`${specId}: could not be checked`, () =>
      validateSpec(spec, file, e2eDir)
    )
    broken.push(...found.map(problem => `${specId}: ${problem}`))
    if (found.length > 0) continue
    specs.push({ file, spec: spec as unknown as EdgeE2eSpec })
    needsOf.set(specId, { file, needs: readNeeds(harness, spec) })
  }
  const refused = broken.length > 0 ? broken : laneProblems(lane, specs)
  if (refused.length > 0) throw new Blocked(refused.join('\n'))

  const scenarios = lane.scenarios.map(id => {
    const [specId, scenario] = id.split('#')
    return { id, specId, scenario, ...needsOf.get(specId)! }
  })
  const roles = scenarios.map(({ id, needs }) => {
    const surface = needs.surfaces.find(
      ({ surface }) => surface === options.surface
    )
    if (surface == null)
      throw new Blocked(
        `${laneLabel(lane)} cannot run on ${
          options.surface
        }: ${id} does not declare it`
      )
    if (surface.roles.length !== 1)
      throw new Blocked(
        `${laneLabel(lane)} has one phone, and ${id} needs ${
          surface.roles.length
        } on ${options.surface}`
      )
    return surface.roles[0]
  })
  // The lane's phone is leased for the first scenario and kept for the rest:
  const phones = roles.map(role => describeNeed(role))
  const other = phones.findIndex(phone => phone !== phones[0])
  if (other !== -1)
    throw new Blocked(
      `${laneLabel(lane)} has one phone, and ${scenarios[other].id} needs ${
        phones[other]
      }, not the ${phones[0]} of ${scenarios[0].id}`
    )
  return { lane, withs, role: roles[0], scenarios }
}

/**
 * Whether a phone's lease has ended: run out, or released by an admin. It
 * renews the lease, since the phone's own node answers that, while a listing
 * of leases leaves out a node that is away. An answer that does not say so,
 * an outage's say, counts as a lease still held.
 */
async function leaseEnded(
  client: DevicesClient,
  held: Held,
  ttlSec: number
): Promise<boolean> {
  try {
    await client.renew(held.handle.lease.id, ttlSec)
    return false
  } catch (error) {
    return masonCodeOf(error) === 'LEASE_EXPIRED'
  }
}

/**
 * Runs one call of a lane's end in a scope of its own, where a stray error is
 * that call's failure. Outside one it would leave the call unanswered and the
 * rest of the end undone. `lanes run` makes its calls so too, when it cleans
 * up after a lane and when it lists the phones again.
 */
async function endCall<T>(
  containment: Containment,
  label: string,
  work: () => Promise<T>
): Promise<T> {
  return await containment.within(
    label,
    async () => await containment.guard(work()),
    'as the lane ended'
  )
}

/** The secret worlds a scenario ran on, and the accounts it asked for there. */
interface RanOn {
  worlds: string[]
  /** Absent without a record, which counts as every account. */
  roles?: string[]
}

/** A wallet's answer in one line, naming nothing but what `world.ts` declares. */
function readingLine(reading: WalletReading): string {
  const { world, role, wallet, type, answer, sent, reason } = reading
  const why =
    sent == null ? reason : `${sent} transaction(s) sent since the capture`
  return `world ${world}: ${role}'s ${wallet} (${type}): ${answer}${
    why == null ? '' : `, ${why}`
  }`
}

/** Whether a wallet was spent from, or nobody could look whether it was. */
const isAgainst = ({ answer }: WalletReading): boolean =>
  answer === 'spent' || answer === 'unread'

/**
 * Makes a harness error of each scenario that asked for an account with a
 * spent wallet, whatever it was, and of each passed one whose account has an
 * unread wallet. An EVM wallet that "could not check" changes none: its
 * servers are not ours, and the next check finds what this one missed.
 */
function applyReadings(
  result: LaneResult,
  ran: Map<number, RanOn>,
  say: (line: string) => void
): void {
  for (const [index, { worlds, roles }] of ran) {
    const row = result.scenarios[index]
    const own = (result.unspent ?? []).filter(
      ({ world, role }) =>
        worlds.includes(world) && (roles == null || roles.includes(role))
    )
    const isSpent = own.some(({ answer }) => answer === 'spent')
    if (!isSpent && row.status !== 'passed') continue
    const against = own.filter(isAgainst)
    if (against.length === 0) continue
    const was = `${row.status ?? 'not ended'}${
      row.reason == null ? '' : `: ${row.reason}`
    }`
    row.status = 'harness-error'
    row.reason = `${against.map(readingLine).join('; ')} (was ${was})`
    if (row.runDir == null) continue
    const { status, reason } = row
    try {
      writeHidden(row.runDir, 'result.json', {
        ...readResult(row.runDir),
        status,
        reason
      })
    } catch (error) {
      say(
        `could not write ${join(row.runDir, 'result.json')}: ${errorMessage(
          error
        )}`
      )
    }
  }
}

/** Runs one lane; answers its status and exit code. Never throws. */
export async function runLane(
  deps: RunDeps,
  options: LaneOptions
): Promise<LaneAnswer> {
  const { config, say } = deps
  const { surface, checkout } = options

  // 1. The lane:
  let plan: LanePlan
  try {
    plan = planLane(deps.load, options)
  } catch (error) {
    const status = setupStatusOf(error)
    const reason = hide(errorMessage(error))
    say(`${status}: ${reason}`)
    return { status, exitCode: EXIT_CODES[status], laneDir: '', reason }
  }
  const { lane, withs, role, scenarios } = plan
  const started = deps.now()
  const minutesSince = (from: Date): number => minutesBetween(from, deps.now())
  // This run's own, whatever --run-dir is: it labels the lane's lease, and
  // another run of the lane under the same key must not share it.
  const runId = `${runIdPrefix(lane.name, surface)}${stampOf(
    started
  )}-${stackSuffix()}`
  const laneDir = resolve(options.runDir ?? join(config.runsDir, runId))
  const phone: LanePhone = {
    label: leaseLabel(runId),
    noCaptures: scenarios.some(({ needs }) => needsNoCaptures(needs))
  }
  const laneAccount: LaneAccount = {}
  const result: LaneResult = {
    lane: lane.name,
    id: lane.id,
    surface,
    label: phone.label,
    with: lane.with ?? {},
    startedAt: started.toISOString(),
    minutes: 0,
    scenarios: scenarios.map(({ id }) => ({ id, minutes: 0 }))
  }
  const write = (): void => {
    result.minutes = minutesSince(started)
    writeHidden(laneDir, LANE_JSON, result)
  }
  /** Adds to why the lane stopped, once, and never replaces it. */
  const addReason = (why: string): void => {
    if (result.reason == null) result.reason = why
    else if (!result.reason.includes(why))
      result.reason = `${result.reason}; ${why}`
  }

  // A stray error must not end the process with the lane's stack and phone
  // still up, so the lane listens throughout. One that comes while no
  // scenario's own code runs ends the lane, since a step whose answer it took
  // away would never end:
  const containment = deps.containment ?? new Containment({ say })
  const uninstall = containment.install()
  ignoreOutputErrors()
  // A signal ends the lane without letting go of its phone and its stack,
  // which `lanes run` does for its lanes. The images its scenario put on the
  // phone go first: they can be told from other people's pictures only here.
  // So does a key or a seed on its screen, before the phone's next holder.
  const interrupt = onInterrupt({
    signals: deps.signals,
    now: deps.now,
    say,
    doing:
      "removing the scenario's images, if it added any, and a key from the screen",
    cleanUp: async () => {
      state.ending = true
      // Its code still runs, and may pay and borrow no more:
      phone.funds?.stop()
      // The pool's wallets go back beside that, and not after it:
      const returns = phone.funds?.beginReturns()
      await phone.photoLibrary?.end()
      await hideShownKey()
      await returns
    },
    beforeExit: () => {
      // Nothing after the exit says these: no `result.json` of the scenario
      // is written, and the lane's own end is never reached.
      const whys = [
        phone.photoLibrary?.fault(),
        keyFault(),
        findRunKeys(laneDir, say)
      ].flatMap(why => why ?? [])
      if (whys.length === 0) return
      say(whys.join('; '))
      for (const why of whys) addReason(why)
      write()
    },
    relayed: true
  })
  let watch: MasonWatch | undefined
  let stopped: RunStatus | undefined
  /**
   * `ending`: a stray error or a signal has ended the lane. `leasing`: a
   * scenario ran. `lost`: the lane's lease has ended. `unsettled`: what a stray
   * error ended still runs.
   */
  const state = {
    ending: false,
    leasing: false,
    lost: false,
    unsettled: false
  }
  /** The lane's secret worlds, and which scenarios ran on them. */
  const worlds = new Map<string, WorldFiles>()
  const ran = new Map<number, RanOn>()
  let funds: LaneFunds | undefined
  let edgeCli: EdgeCli | undefined
  let stack: Awaited<ReturnType<RunDeps['stackUp']>> | undefined
  const appsCtx = (devices: DevicesClient): AppsContext => ({
    devices,
    buildsDir: config.buildsDir,
    download: deps.download,
    say,
    noCaptures: phone.noCaptures
  })
  let hiding: Promise<void> | undefined
  /**
   * Stops the app of a scenario that shows a key or a seed, if it still may. A
   * signal and the lane's own end wait for the same stop.
   */
  const hideShownKey = async (): Promise<void> => {
    hiding ??= hideNow().finally(() => {
      hiding = undefined
    })
    await hiding
  }
  const hideNow = async (): Promise<void> => {
    const { app, endKeyScenario } = phone
    if (watch == null || app == null || endKeyScenario == null || state.lost)
      return
    endKeyScenario()
    if (await hideKeys(appsCtx(watch.client), app, deps.hideKeysMs))
      phone.endKeyScenario = undefined
  }
  const keyFault = (): string | undefined =>
    phone.app == null || phone.endKeyScenario == null
      ? undefined
      : keyMayShow(phone.app)
  const ended = new HarnessFault('the lane is ending')
  const goOn = (): void => {
    if (state.ending) throw ended
  }
  const steps = async (
    devices: DevicesClient,
    client: DevicesClient
  ): Promise<void> => {
    // 2. The secrets and the phones:
    const suite = readSuite(checkout)
    await deps.checkKeys({
      goldens: scenarios.some(
        ({ specId, scenario }) =>
          pinsFor(checkout, suite, scenarioPrefix(specId, scenario)).length > 0
      ),
      stack: 'up',
      specSecrets: [
        ...new Set(scenarios.flatMap(({ needs }) => needs.secrets))
      ],
      push: lane.push,
      ...(lane.funds ? { funds: true } : {})
    })
    if (lane.funds)
      funds = await openLaneFunds(deps.funds, say, {
        name: lane.name,
        surface,
        releaseCandidate: options.releaseCandidate === true
      })
    for (const world of new Set(
      scenarios.flatMap(({ needs }) => needs.fixtures.filter(isSecretWorld))
    ))
      worlds.set(world, await deps.secretWorld(checkout, world))
    checkListed(
      await client.list(),
      [role],
      excludedSet(config.excludeDevices),
      client.name
    )

    // 3. The CLI and the app, answered to every scenario from memory:
    edgeCli = scenarios.some(({ needs }) => needs.cli === true)
      ? await deps.edgeCli(checkout)
      : undefined
    goOn()
    const build = await deps.build(withs, checkout, { production: false })
    // A scenario still setting up when the lane ends takes no phone:
    const laneDevices: DevicesClient = {
      ...devices,
      list: async () => {
        goOn()
        return await devices.list()
      },
      lease: async (...args) => {
        goOn()
        return await devices.lease(...args)
      },
      attach: async (...args) => {
        goOn()
        return await devices.attach(...args)
      },
      attachDevice: async opts => {
        // The removal of a scenario's images goes on as the lane ends:
        if (phone.photoLibrary?.isEnding() !== true) goOn()
        return await devices.attachDevice(opts)
      }
    }
    const laneDeps: RunDeps = {
      ...deps,
      containment,
      // One client, and a scenario's own directory for its files:
      devices: dir => ({
        ...laneDevices,
        edgeDevice: device => devices.edgeDevice(device, dir)
      }),
      build: async () => build,
      // Asked for only by a scenario that declares `cli`, as above:
      edgeCli: async () => edgeCli!,
      secretWorld: async (_checkout, world) => worlds.get(world)!
    }

    // 4. The stack:
    goOn()
    const up = (stack = await deps.stackUp(checkout, withs, lane.push, {
      ttlMinutes: LANE_STACK_TTL_MINUTES
    }))
    result.stack = {
      id: up.id,
      name: up.handle.name,
      kept: false,
      expiresAt: up.expiresAt
    }
    say(
      `stack: ${up.handle.name} (${up.id})${
        up.expiresAt == null ? '' : `, until ${up.expiresAt}`
      }`
    )
    // By this write `lanes run` finds the stack of a lane that died in its
    // first scenario:
    write()

    // 5. The scenarios:
    for (const [
      index,
      { id, specId, scenario, file, needs }
    ] of scenarios.entries()) {
      goOn()
      state.leasing = true
      // Until it answers, it may have run on them all:
      ran.set(index, { worlds: needs.fixtures.filter(isSecretWorld) })
      const from = deps.now()
      const answer = await runTest(laneDeps, {
        file,
        scenario,
        surface,
        stack: up.id,
        withs,
        excludeDevices: [],
        acceptGoldens: [],
        runDir: join(
          laneDir,
          `${specId.replace(/[^A-Za-z0-9_-]+/g, '_')}-${scenario}`
        ),
        apps: {},
        phone,
        laneAccount,
        laneFunds: funds
      })
      ran.set(index, {
        worlds: answer.secretWorlds ?? [],
        roles: answer.accountRoles
      })
      // One that did not pass may have left the shared account changed:
      if (answer.status !== 'passed') laneAccount.account = undefined
      result.scenarios[index] = {
        id,
        status: answer.status,
        reason: answer.reason,
        minutes: minutesSince(from),
        runDir: answer.runDir,
        ...(answer.fundsFolder == null
          ? {}
          : { fundsFolder: answer.fundsFolder })
      }
      if (phone.held != null) {
        const { device } = phone.held
        const osMajor = osMajorOf(device.osVersion)
        result.phone = {
          id: device.id,
          class: role.class,
          ...(osMajor == null || device.platform == null
            ? {}
            : { os: `${device.platform}${osMajor}` })
        }
      }
      goOn()
      write()
      const { held } = phone
      // The client knows of a lease that a step found ended. It does not when
      // the lease ended under a step, which answers INTERRUPTED, as other
      // causes do, or when no step was sent after that. The renewal tells.
      state.lost =
        held != null &&
        answer.status !== 'passed' &&
        (await leaseEnded(client, held, config.leaseSeconds))
      // One a stray error or an outage ended may have been refused its own
      // cleanup, so the phone is put back for the next scenario or holder:
      const { app } = phone
      if (answer.status === 'harness-error' && app != null && !state.lost)
        try {
          await putPhoneBack(appsCtx(client), app)
        } catch (error) {
          say(`could not put ${app.deviceId} back: ${errorMessage(error)}`)
        }
      // Without a phone there is nothing to run the rest on, and waiting again
      // would cost as long. A scenario still running, or an app on a phone
      // that is no longer the lane's, could change the stack under the next:
      const reason =
        held == null
          ? answer.reason ?? 'the lane has no phone'
          : state.lost
          ? `${held.device.id} lost the lane's lease during ${id}`
          : phone.stuck === true
          ? `${id} did not stop running: ${String(answer.reason)}`
          : undefined
      if (reason == null) continue
      result.reason = reason
      for (const left of result.scenarios.slice(index + 1)) {
        left.status = state.lost ? 'harness-error' : answer.status
        left.reason = `not run: ${reason}`
      }
      break
    }
  }
  try {
    write()
    say(`lane ${laneLabel(lane)} on ${surface} in ${laneDir}`)
    setLockRunId(runId)
    // One client for the whole lane, never one for each scenario. It holds
    // the phone's lease, which another client could neither renew nor install
    // under, and it remembers the build it installed, which clearState needs
    // on an iPhone. Until it closes, this process's Mason settings name its
    // home, so two open at once could leave the wrong ones set.
    const devices = deps.devices(laneDir)
    watch = new MasonWatch(devices, {
      say,
      sleep: deps.sleep,
      clock: deps.clock
    })
    const { client } = watch
    await containment.within(
      runId,
      async () => {
        const work = steps(devices, client)
        try {
          await containment.guard(work)
        } catch (error) {
          if (!(error instanceof StrayError)) throw error
          // What a stray error ended may still make the stack or take the
          // phone that steps 6 and 7 let go of, so it stops first:
          state.ending = true
          say(`the lane stops: ${error.message}`)
          work.catch((late: unknown) => {
            if (late !== ended)
              say(`what the lane was doing then failed: ${errorMessage(late)}`)
          })
          const waitMs = deps.abandonedWaitMs ?? ABANDONED_WAIT_MS
          if (!(await settles(work, waitMs))) {
            state.unsettled = true
            say(
              `what the lane was doing still runs after ${spanOf(
                waitMs
              )}; stack status lists a stack it may leave up`
            )
          }
          throw error
        }
      },
      'during the lane'
    )
  } catch (error) {
    stopped = setupStatusOf(error)
    result.reason = watch?.reason(errorMessage(error)) ?? errorMessage(error)
  }

  // 6 and 7. The app and the phone, the secret worlds, then the stack:
  const letGo = async (
    what: string,
    /** Answers false when it failed, and said so. */
    work: () => Promise<boolean>
  ): Promise<boolean> => {
    try {
      return await endCall(containment, runId, work)
    } catch (error) {
      say(`could not ${what}: ${errorMessage(error)}`)
      return false
    }
  }
  await letGo('stop the app that shows a key', async () => {
    await hideShownKey()
    return true
  })
  const mayShow = keyFault()
  if (mayShow != null) {
    stopped = 'harness-error'
    addReason(mayShow)
  }
  const statusNow = (): RunStatus =>
    worstStatus([
      ...(stopped == null ? [] : [stopped]),
      ...result.scenarios.flatMap(row => row.status ?? [])
    ])
  const mayKeep = (): boolean =>
    statusNow() === 'failed' && result.stack != null && !state.lost
  const toCheck = [...worlds].filter(([world]) =>
    [...ran.values()].some(on => on.worlds.includes(world))
  )
  // The app, still signed in, would sync into the kept stack's worlds while a
  // re-run restores them, or into a world that is being checked:
  const { app, held } = phone
  let isAppStopped = app == null
  let isAppCleared = true
  if (
    watch != null &&
    app != null &&
    !state.lost &&
    (toCheck.length > 0 || mayKeep())
  ) {
    const ctx = appsCtx(watch.client)
    isAppStopped = await letGo(`stop the app on ${app.deviceId}`, async () => {
      await stopApp(ctx, app)
      return true
    })
    // The phone goes back to Mason next, and the app on it holds a secret
    // world's sign-in, whether or not it stopped. Not cleared, it fails the
    // lane as a failed stop does:
    if (toCheck.length > 0) {
      isAppCleared = await letGo(
        `clear the app on ${app.deviceId}`,
        async () => {
          await clearApp(ctx, app)
          return true
        }
      )
    }
    if (!isAppStopped && mayKeep())
      say('the stack is not kept: that app may still sync into its worlds')
  }
  const now = deps.clock ?? Date.now
  const stoppedAt = now()
  const client = watch?.client
  const released =
    held != null &&
    client != null &&
    (await letGo(
      `release ${held.device.id}`,
      async () => await releaseHeld(client, held, say)
    ))
  // Only a scenario asks for a lease, so a lane that stopped before its first
  // one has none to look for. One whose release failed is tried again: it
  // goes out through the first scenario's watch, which may have given up on
  // Mason long ago.
  if (client != null && state.leasing)
    await letGo("release what else the lane's label holds", async () => {
      await releaseLeftovers(client, phone.label, released ? [held] : [], say)
      return true
    })

  // The check needs the stack and not the phone. While something may still
  // change the stack, or send, its answers would mean nothing. That may also
  // be the check of the world before, so each world asks:
  const causeNow = (): string | undefined =>
    phone.stuck === true || state.unsettled
      ? 'what a stray error ended may still run'
      : state.lost
      ? "the lane's lease ended, so its app may still run"
      : !isAppStopped
      ? 'the app could not be stopped'
      : !isAppCleared
      ? "the app could not be cleared of a secret world's sign-in"
      : undefined
  const readWorld = async (
    world: string,
    files: WorldFiles
  ): Promise<WalletReading[]> => {
    const cause = causeNow()
    if (cause != null) return unreadWorld(files, cause)
    say(`world ${world}: checking that its accounts sent nothing`)
    const cancel = new AbortController()
    let check = undefined as UnspentCheck | undefined
    try {
      await endCall(containment, runId, async () => {
        const { handle, apiKeys } = stack!
        // The check's session signs with the stack's own cli pair, as a
        // scenario's does; a stack from before stacks made their own has none:
        if (apiKeys == null) throw new Blocked(noStackKeys(handle.name))
        check = checkUnspent(
          {
            say,
            now,
            sleep: deps.sleep,
            stackName: handle.name,
            control: deps.control(handle),
            // `validate` has each spec on a secret world declare `cli`:
            cli: edgeCli!,
            key: apiKeys.cli,
            nonces: deps.nonces
          },
          {
            files,
            stoppedAt,
            dir: join(laneDir, `unspent-${world}`),
            signal: cancel.signal
          }
        )
        await check.done
      })
    } catch (error) {
      const reason = `the check stopped: ${errorMessage(error)}`
      if (check == null) return unreadWorld(files, reason)
      // What a stray error cut off closes its CLI session before the stack
      // goes. What it had found by then stands, a spend above all:
      cancel.abort(new Error(reason))
      const waitMs = deps.abandonedWaitMs ?? ABANDONED_WAIT_MS
      if (!(await settles(check.done, waitMs))) {
        state.unsettled = true
        say(
          `world ${world}: the check still runs after ${spanOf(
            waitMs
          )}, so its CLI session is ended`
        )
        check.abort()
      }
    }
    return check?.readings() ?? []
  }
  if (toCheck.length > 0) {
    result.unspent = []
    for (const [world, files] of toCheck)
      result.unspent.push(...(await readWorld(world, files)))
    applyReadings(result, ran, say)
  }
  // Whichever scenario asked for the account, and even if none did: every
  // later lane would start from a world that was spent from.
  const against = (result.unspent ?? []).filter(isAgainst)
  if (against.length > 0) stopped = 'harness-error'

  let status = statusNow()
  if (against.length > 0 && status === 'harness-error')
    addReason(against.map(readingLine).join('; '))
  const keep = mayKeep() && isAppStopped && isAppCleared
  if (result.stack != null) {
    const { id, expiresAt } = result.stack
    if (keep) {
      result.stack.kept = true
      say(
        `stack ${id} is kept for a re-run${
          expiresAt == null ? '' : ` until ${expiresAt}`
        }; take it down with stack down ${id}`
      )
    } else if (
      await letGo(`take down ${id}`, async () => {
        await deps.stackDown(id)
        return true
      })
    ) {
      say(`stack ${id} is down`)
    } else {
      result.stack.kept = true
    }
  }
  // The client last: it would release a lease it still holds, too.
  if (client != null)
    await letGo('close the Mason client', async () => {
      await client.close()
      return true
    })
  // A call for funds that a spec did not await can still fail until the way
  // home is over, and may not end the process:
  if (funds == null) uninstall()
  await interrupt.exited()
  interrupt.off()

  const writeEnd = (): void => {
    result.status = status
    result.exitCode = EXIT_CODES[status]
    try {
      write()
    } catch (error) {
      // What reads lane.json would take the lane for one that never ended:
      const why = `could not write ${join(laneDir, LANE_JSON)}: ${errorMessage(
        error
      )}`
      say(why)
      stopped = worstStatus([stopped ?? 'passed', 'harness-error'])
      status = statusNow()
      addReason(why)
    }
  }
  writeEnd()
  const leaked = findRunKeys(laneDir, say)
  if (leaked != null) {
    status = 'harness-error'
    addReason(leaked)
    writeEnd()
  }
  for (const row of result.scenarios)
    say(
      `${row.id}: ${row.status ?? 'not run'} (${row.minutes} min)${
        row.reason == null ? '' : `: ${row.reason}`
      }`
    )
  for (const reading of result.unspent ?? [])
    if (reading.answer !== 'unspent') say(readingLine(reading))
  const sayEnd = (): void => {
    const why = result.reason == null ? '' : `: ${hide(result.reason)}`
    say(`lane ${laneLabel(lane)}: ${status}${why}`)
  }
  sayEnd()
  const isOurs = options.leaveFunds !== true && !interrupt.signal.aborted
  if (funds != null && isOurs) {
    const ends = await bringLanesHome(deps, async () => funds!, [
      { laneDir, result }
    ])
    const late = ends.get(laneDir)
    if (late != null) {
      status = 'harness-error'
      addReason(late)
      writeEnd()
      sayEnd()
    }
  }
  uninstall()
  const reason = result.reason == null ? undefined : hide(result.reason)
  return { status, exitCode: EXIT_CODES[status], laneDir, reason }
}

/**
 * Brings the folders of ended lanes home, all together, adds what that cost to
 * each scenario's result.json, and searches the lanes' files once more. Answers,
 * by a lane's directory, why that lane is now a harness error: a key in its
 * files, or leases that nobody asked back. Never throws.
 */
async function bringLanesHome(
  deps: WayHomeDeps,
  open: () => Promise<FundsAccess>,
  ended: Array<{ laneDir: string; result: LaneResult }>
): Promise<Map<string, string>> {
  const { say } = deps
  const faults = new Map<string, string>()
  const rows = ended.flatMap(({ result }) =>
    result.scenarios.filter(({ fundsFolder }) => fundsFolder != null)
  )
  if (rows.length === 0) return faults
  const names = rows.map(({ fundsFolder = '' }) => fundsFolder)
  let access: FundsAccess
  try {
    access = await open()
  } catch (error) {
    say(`funds: ${errorMessage(error)}`)
    for (const name of names) say(`funds: ${name}: stays under open/`)
    say('funds: escrow sweep brings home what is left')
    return faults
  }
  const home = await wayHome(access, deps, names)
  for (const { runDir, fundsFolder = '' } of rows)
    try {
      if (runDir != null) addCost(runDir, home.get(fundsFolder)?.costUsd ?? 0)
    } catch (error) {
      say(`could not add the way home's cost: ${errorMessage(error)}`)
    }
  for (const { laneDir, result } of ended) {
    const whys = new Set<string | undefined>([findRunKeys(laneDir, say)])
    // A lane that did not pass keeps its own status:
    if (result.status === 'passed')
      for (const { fundsFolder = '' } of result.scenarios)
        whys.add(home.get(fundsFolder)?.fault)
    whys.delete(undefined)
    if (whys.size > 0) faults.set(laneDir, [...whys].join('; '))
  }
  return faults
}

export interface LanesOptions {
  /** The lanes' names, in the order they start. */
  lanes: string[]
  surface: string
  /** The most lanes at once; only the free phones limit it when absent. */
  parallel?: number
  checkout: string
  /** Runs the lanes that take funds again on the same UTC day. */
  releaseCandidate?: boolean
}

export interface LanesDeps
  extends Pick<
    RunDeps,
    | 'config'
    | 'say'
    | 'now'
    | 'sleep'
    | 'clock'
    | 'load'
    | 'devices'
    | 'stackDown'
    | 'containment'
    | 'funds'
  > {
  /** Makes the stack image if it is missing, as `stack image` does. */
  stackImage: () => Promise<unknown>
  /**
   * Runs this command line in a process of its own, answering its exit code.
   * `stop` ends the process when it aborts.
   */
  laneProcess: (
    args: string[],
    line: (text: string) => void,
    stop: AbortSignal
  ) => Promise<number>
  /**
   * Where INTERRUPTS come from: this process, unless a test gives another.
   * Not `signals`, which a run's own SIGINT and SIGTERM handlers take
   * (`RunDeps`).
   */
  interrupts?: Pick<NodeJS.EventEmitter, 'on' | 'off'>
  /** INTERRUPTED_WAIT_MS, unless a test gives another. */
  interruptedWaitMs?: number
}

export interface LanesAnswer {
  status: RunStatus
  exitCode: number
}

/** Reads a lane's lane.json, or why it cannot be. */
function readLaneResult(laneDir: string): {
  json?: LaneResult
  problem?: string
} {
  const path = join(laneDir, LANE_JSON)
  if (!existsSync(path)) return { problem: 'the file is missing' }
  try {
    const json = JSON.parse(readFileSync(path, 'utf8'))
    return typeof json?.lane === 'string'
      ? { json }
      : { problem: 'the file holds no lane' }
  } catch (error) {
    return { problem: `the file cannot be read: ${errorMessage(error)}` }
  }
}

/**
 * Runs several lanes at once, each a `lane run` in a process of its own;
 * answers the worst one's status and exit code. Never throws.
 *
 * Every lane is checked first, so one that cannot run starts none. The stack
 * image is made once, before the first lane, so the lanes never each build it.
 * At most as many lanes of a phone class run at once as it then has free
 * phones, and at least one, which waits for a phone as `run` does. Once one has
 * waited in vain and none is free, the class's other lanes are not run.
 *
 * Once interrupted (INTERRUPTS) it starts no more lanes and ends those that
 * run. Each then counts as a lane that died, whose own phone and stack are let
 * go as ever, and the whole takes at most INTERRUPTED_WAIT_MS.
 *
 * From the first lane's start, no stray error (contain.ts) ends this process
 * with lanes still running, nor does a line nobody reads any more.
 */
export async function runLanes(
  deps: LanesDeps,
  options: LanesOptions
): Promise<LanesAnswer> {
  const { config, say } = deps
  const { lanes, surface, parallel = Infinity } = options
  const answer = (status: RunStatus): LanesAnswer => {
    say(`lanes: ${status}`)
    return { status, exitCode: EXIT_CODES[status] }
  }

  const runsDir = resolve(
    config.runsDir,
    `lanes-${surface}-${stampOf(deps.now())}-${stackSuffix()}`
  )
  let plans: LanePlan[]
  let opened: DevicesClient | undefined
  const closing = async (close: () => Promise<void>): Promise<void> => {
    try {
      await close()
    } catch (error) {
      say(`could not close the Mason client: ${errorMessage(error)}`)
    }
  }
  const excluded = excludedSet(config.excludeDevices)
  /** The most lanes at once, by the phone they need. */
  const limits = new Map<string, number>()
  try {
    plans = planLanes(deps.load, options)
    const client = new MasonWatch(deps.devices(runsDir), {
      say,
      sleep: deps.sleep,
      clock: deps.clock
    }).client
    opened = client
    await deps.stackImage()
    // Listed after the image, which can take long enough to build for a phone
    // to be leased or let go meanwhile:
    const listed = await client.list()
    for (const { role } of plans) {
      const phone = describeNeed(role)
      if (limits.has(phone)) continue
      const free = candidates(listed, role, { excluded }).length
      limits.set(phone, Math.max(1, free))
      say(`${free} free ${phone} on ${client.name}`)
    }
  } catch (error) {
    const status = setupStatusOf(error)
    say(`${status}: ${errorMessage(error)}`)
    await closing(async () => await opened?.close())
    return answer(status)
  }
  const client = opened
  say(`${lanes.length} lanes on ${surface} in ${runsDir}`)

  const waiting = [...plans]
  const running = new Map<LanePlan, Promise<void>>()
  const runningOn = (phone: string): LanePlan[] =>
    [...running.keys()].filter(({ role }) => describeNeed(role) === phone)

  /** The stacks ended lanes have left up. */
  let kept = 0
  const summary = new Map<string, { status: RunStatus; line: string }>()
  const notRun = ({ lane }: LanePlan, status: RunStatus, why: string): void => {
    summary.set(lane.name, {
      status,
      line: `${laneLabel(lane)}: ${status} (0 min) not run: ${why}`
    })
  }
  /**
   * After a lane waited for its phone in vain, when the next one that needs
   * such a phone would wait as long. While others of them run, their phones
   * are the only places left. With none running, the phones are listed once
   * more, and when none is free those lanes are not run.
   */
  const afterNoPhone = async ({ role }: LanePlan): Promise<void> => {
    const phone = describeNeed(role)
    const others = runningOn(phone).length - 1
    limits.set(phone, Math.max(1, others))
    if (others > 0) return
    let free: number
    try {
      const again = await endCall(
        containment,
        'lanes run',
        async () => await client.list()
      )
      free = candidates(again, role, { excluded }).length
    } catch (error) {
      say(`could not list the phones again: ${errorMessage(error)}`)
      return
    }
    say(`${free} free ${phone} on ${client.name}`)
    if (free > 0) {
      limits.set(phone, free)
      return
    }
    for (const plan of [...waiting]) {
      if (describeNeed(plan.role) !== phone) continue
      waiting.splice(waiting.indexOf(plan), 1)
      notRun(plan, 'blocked', `no free ${phone} on ${client.name}`)
    }
  }
  const runOne = async (plan: LanePlan): Promise<void> => {
    const { lane } = plan
    const sayLane = (text: string): void => {
      say(`[${lane.name}] ${text}`)
    }
    const laneDir = join(runsDir, lane.name)
    const from = deps.now()
    let ending: string
    try {
      const code = await deps.laneProcess(
        [
          ...['lane', 'run', lane.name, '--surface', surface],
          ...['--run-dir', laneDir],
          // Its way home begins only once all lanes have let go:
          ...(lane.funds ? ['--leave-funds'] : []),
          ...(lane.funds && options.releaseCandidate === true
            ? ['--release-candidate']
            : [])
        ],
        sayLane,
        stop.signal
      )
      ending = `its process ended (exit ${code})`
    } catch (error) {
      ending = `its process could not be run (${errorMessage(error)})`
    }
    const { json, problem } = readLaneResult(laneDir)
    const status = isRunStatus(json?.status) ? json.status : undefined
    const minutes = json?.minutes ?? minutesBetween(from, deps.now())
    const path = join(laneDir, LANE_JSON)
    const end = status ?? 'harness-error'
    summary.set(lane.name, {
      status: end,
      line: `${laneLabel(lane)}: ${end} (${minutes} min) ${
        status != null
          ? path
          : `${ending} with no status in ${path}${
              problem == null ? '' : `: ${problem}`
            }`
      }`
    })

    // A lane with a stack and no phone got as far as the wait for one:
    if (status === 'blocked' && json?.stack != null && json.phone == null)
      await afterNoPhone(plan)

    // Counted before anything is awaited, so two lanes ending together never
    // both take the last place:
    const stack = json?.stack
    if (status != null && stack?.kept !== true) return
    if (status != null && kept < MAX_KEPT_STACKS) {
      ++kept
      return
    }
    // A lane that died left its phone and its stack to nobody, so both go
    // before another lane takes its place. Only a label of this lane's own
    // making is released by:
    if (status == null) {
      const label = json?.label
      if (
        typeof label === 'string' &&
        label.startsWith(leaseLabel(runIdPrefix(lane.name, surface)))
      )
        try {
          await endCall(containment, lane.name, async () => {
            await releaseLeftovers(client, label, [], sayLane, 'its lane died')
          })
        } catch (error) {
          sayLane(
            `could not release the phone its label holds: ${errorMessage(
              error
            )}`
          )
        }
      if (stack == null)
        sayLane('it may have left a stack up: stack status lists yours')
    }
    if (json == null || stack == null) return
    try {
      await endCall(containment, lane.name, async () => {
        await deps.stackDown(stack.id)
      })
    } catch (error) {
      ++kept
      sayLane(
        `could not take down ${stack.id}: ${errorMessage(error)}${
          stack.expiresAt == null ? '' : `; Mason ends it at ${stack.expiresAt}`
        }`
      )
      return
    }
    sayLane(
      status != null
        ? `stack ${stack.id} is down: ${MAX_KEPT_STACKS} lanes already keep theirs`
        : `stack ${stack.id} is down: its lane died`
    )
    if (!stack.kept) return
    stack.kept = false
    try {
      writeHidden(laneDir, LANE_JSON, json)
    } catch (error) {
      sayLane(`could not write ${LANE_JSON}: ${errorMessage(error)}`)
    }
  }

  const signals: NonNullable<LanesDeps['interrupts']> =
    deps.interrupts ?? process
  const stop = new AbortController()
  const waitMs = deps.interruptedWaitMs ?? INTERRUPTED_WAIT_MS
  let limit: NodeJS.Timeout | undefined
  const tooLong = new Promise<'too long'>(resolve => {
    stop.signal.addEventListener('abort', () => {
      limit = setTimeout(() => {
        resolve('too long')
      }, waitMs)
    })
  })
  // Once: npm hands a terminal's Ctrl-C on, so it comes twice.
  const interrupt = (signal: string): void => {
    if (stop.signal.aborted) return
    say(
      `${signal}: no more lanes start, and those that run end; letting go of their phones and stacks, for up to ${spanOf(
        waitMs
      )}`
    )
    for (const plan of waiting.splice(0))
      notRun(plan, 'harness-error', `interrupted by ${signal}`)
    stop.abort()
  }
  for (const signal of INTERRUPTS) signals.on(signal, interrupt)
  const containment = deps.containment ?? new Containment({ say })
  const uninstall = containment.install()
  // A Ctrl-C ends the `tee` this output goes to as well:
  ignoreOutputErrors()

  const startable = (): LanePlan | undefined =>
    running.size >= parallel
      ? undefined
      : waiting.find(
          ({ role }) =>
            runningOn(describeNeed(role)).length <
            limits.get(describeNeed(role))!
        )
  while (waiting.length > 0 || running.size > 0) {
    for (let plan = startable(); plan != null; plan = startable()) {
      const started = plan
      waiting.splice(waiting.indexOf(started), 1)
      running.set(
        started,
        runOne(started).finally(() => running.delete(started))
      )
    }
    if ((await Promise.race([...running.values(), tooLong])) === 'too long')
      break
  }
  await Promise.race([
    closing(async () => {
      await endCall(containment, 'lanes run', async () => {
        await client.close()
      })
    }),
    tooLong
  ])
  clearTimeout(limit)
  for (const { lane } of running.keys())
    summary.set(lane.name, {
      status: 'harness-error',
      line: `${laneLabel(
        lane
      )}: harness-error interrupted, and may have left its phone leased and its stack up, as named in ${join(
        runsDir,
        lane.name,
        LANE_JSON
      )}`
    })
  for (const signal of INTERRUPTS) signals.off(signal, interrupt)
  uninstall()

  const rows = plans.map(({ lane }) => summary.get(lane.name)!)
  for (const { line } of rows) say(line)
  const end = answer(worstStatus(rows.map(({ status }) => status)))
  // A lane that died, and every one of an interrupted command, leaves its
  // folders to `escrow sweep`:
  if (stop.signal.aborted) return end
  const funded = plans
    .filter(({ lane }) => lane.funds)
    .flatMap(({ lane }) => {
      const laneDir = join(runsDir, lane.name)
      const { json: result } = readLaneResult(laneDir)
      return result != null && isRunStatus(result.status)
        ? [{ laneDir, result }]
        : []
    })
  const faults = await bringLanesHome(deps, deps.funds, funded)
  if (faults.size === 0) return end
  for (const { laneDir, result } of funded) {
    const late = faults.get(laneDir)
    if (late == null) continue
    // A key that had leaked before is in the reason already:
    if (result.reason == null) result.reason = late
    else if (!result.reason.includes(late))
      result.reason = `${result.reason}; ${late}`
    result.status = 'harness-error'
    result.exitCode = EXIT_CODES['harness-error']
    say(`${result.lane}: harness-error: ${late}`)
    try {
      writeHidden(laneDir, LANE_JSON, result)
    } catch (error) {
      say(`could not write ${LANE_JSON}: ${errorMessage(error)}`)
    }
  }
  return answer(worstStatus([end.status, 'harness-error']))
}

/** Checks every lane as `lane run` does, so one problem starts none of them. */
function planLanes(load: RunDeps['load'], options: LanesOptions): LanePlan[] {
  const { lanes, surface, checkout } = options
  const problems = [
    ...new Set(lanes.filter((name, index) => lanes.indexOf(name) !== index))
  ].map(name => `${name} is named twice`)
  const plans: LanePlan[] = []
  let fault = false
  for (const lane of new Set(lanes))
    try {
      plans.push(planLane(load, { lane, surface, checkout }))
    } catch (error) {
      if (statusOf(error) !== 'blocked') fault = true
      problems.push(errorMessage(error))
    }
  const text = problems.join('\n')
  if (fault) throw new HarnessFault(text)
  if (problems.length > 0) throw new Blocked(text)
  return plans
}
