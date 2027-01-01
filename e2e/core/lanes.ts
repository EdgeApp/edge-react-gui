import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  CLASS_SURFACE,
  DEVICE_CLASSES,
  type DeviceClass,
  minutesOf,
  PUSH_MODES,
  type PushMode,
  WORLD_KINDS,
  type WorldKind
} from './e2eSpec'
import {
  defaultLoaders,
  findSpecFiles,
  type LoadedSpec,
  type Loaders,
  type ValidateReport,
  validateTree
} from './validate'

/** The most a lane's scenarios may add up to. */
export const LANE_MINUTES = 30

/** The class a lane's iOS run leases when it names none. */
const DEFAULT_IOS_CLASS: DeviceClass = 'ios-phone'

/**
 * An ordered list of scenarios that runs on one stack and one leased phone,
 * with the app installed once: an entry of `e2e/lanes.json`.
 */
export interface Lane {
  /**
   * `LANE<n>`: names the lane for good, even if its `name` changes. A new lane
   * takes the next free number; a number is never used again.
   */
  id: string
  name: string
  world: WorldKind
  /** One of its scenarios spends from the fund pool. */
  funds: boolean
  /** The push mode its stack comes up in. */
  push: PushMode
  /** The phone its iOS run leases; `ios-phone` when absent. */
  iosClass?: DeviceClass
  /** Module → ref: what the lane's app and stack are built with. */
  with?: Record<string, string>
  /**
   * What someone who judges the lane has to know, such as the open issue that
   * fails it today. A run says it, and `lane.json` holds it.
   */
  note?: string
  /** `<spec id>#<scenario>`, in the order they run. */
  scenarios: string[]
}

export interface LanesFile {
  /** The entries that have the right shape. */
  lanes: Lane[]
  problems: string[]
}

function lanesPath(e2eDir: string): string {
  return join(e2eDir, 'lanes.json')
}

/** The class of phone the lane's iOS run leases. */
function laneIosClass(lane: Lane): DeviceClass {
  return lane.iosClass ?? DEFAULT_IOS_CLASS
}

/** A lane as people name it: `platform-rates (LANE5)`. */
export function laneLabel(lane: Pick<Lane, 'id' | 'name'>): string {
  return `${lane.name} (${lane.id})`
}

const isObject = (raw: unknown): raw is Record<string, unknown> =>
  raw != null && typeof raw === 'object' && !Array.isArray(raw)

const isText = (raw: unknown): boolean => typeof raw === 'string' && raw !== ''

const oneOf =
  (values: readonly unknown[]) =>
  (raw: unknown): boolean =>
    values.includes(raw)

const IOS_CLASSES = DEVICE_CLASSES.filter(c => CLASS_SURFACE[c] === 'ios-app')

/** Each field's check, and what to say when it fails. */
const FIELDS: Record<
  keyof Lane,
  { ok: (raw: unknown) => boolean; must: string; optional?: true }
> = {
  id: {
    ok: raw => typeof raw === 'string' && /^LANE[1-9]\d*$/.test(raw),
    must: 'must be LANE<n>'
  },
  // A lane's name goes into its run directory, its lease's label and --lanes:
  name: {
    ok: raw => typeof raw === 'string' && /^[A-Za-z0-9][\w-]*$/.test(raw),
    must: 'must be letters, digits, - and _'
  },
  world: {
    ok: oneOf(WORLD_KINDS),
    must: `must be ${WORLD_KINDS.join(' or ')}`
  },
  funds: {
    ok: raw => typeof raw === 'boolean',
    must: 'must be true or false'
  },
  push: { ok: oneOf(PUSH_MODES), must: `must be ${PUSH_MODES.join(' or ')}` },
  iosClass: {
    ok: oneOf(IOS_CLASSES),
    must: `must be ${IOS_CLASSES.join(' or ')}`,
    optional: true
  },
  with: {
    ok: raw => isObject(raw) && Object.values(raw).every(isText),
    must: 'must map modules to refs',
    optional: true
  },
  note: { ok: isText, must: 'must be a text', optional: true },
  scenarios: {
    ok: raw => Array.isArray(raw) && raw.every(isText),
    must: 'must list scenario ids'
  }
}

function shapeProblems(raw: unknown, index: number): string[] {
  if (!isObject(raw)) return [`lanes.json: lane ${index + 1} must be an object`]
  const names = [raw.name, raw.id].filter(isText)
  const label = names.length > 0 ? names.join(' ') : `lane ${index + 1}`
  const problems: string[] = []
  for (const [field, { ok, must, optional }] of Object.entries(FIELDS)) {
    if (raw[field] === undefined && optional === true) continue
    if (!ok(raw[field])) problems.push(`lanes.json: ${label}: ${field} ${must}`)
  }
  for (const field of Object.keys(raw)) {
    if (!Object.prototype.hasOwnProperty.call(FIELDS, field)) {
      problems.push(`lanes.json: ${label}: has no field ${field}`)
    }
  }
  return problems
}

/**
 * Reads `e2e/lanes.json`. A missing file, bad JSON or a wrongly shaped entry
 * is a problem, never a throw; only well-shaped lanes are answered.
 */
export function readLanes(e2eDir: string): LanesFile {
  const path = lanesPath(e2eDir)
  if (!existsSync(path)) {
    return { lanes: [], problems: ['lanes.json: does not exist'] }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error: unknown) {
    return {
      lanes: [],
      problems: [`lanes.json: cannot be read: ${String(error)}`]
    }
  }
  const entries = isObject(parsed) ? parsed.lanes : undefined
  if (!Array.isArray(entries)) {
    return { lanes: [], problems: ['lanes.json: must hold a list of lanes'] }
  }
  const lanes: Lane[] = []
  const problems: string[] = []
  entries.forEach((raw: unknown, index) => {
    const found = shapeProblems(raw, index)
    problems.push(...found)
    if (found.length === 0) lanes.push(raw as Lane)
  })
  return { lanes, problems }
}

/** Each scenario id with its spec. */
function scenarioIndex(
  specs: LoadedSpec[]
): Map<string, { spec: LoadedSpec['spec']; scenario: string }> {
  return new Map(
    specs.flatMap(({ spec }) =>
      Object.keys(spec.scenarios).map(scenario => [
        `${spec.id}#${scenario}`,
        { spec, scenario }
      ])
    )
  )
}

/**
 * What is wrong with one lane against its scenarios' specs: the rules that
 * `validate` and the runner both hold it to.
 */
export function laneProblems(lane: Lane, specs: LoadedSpec[]): string[] {
  const problems: string[] = []
  const say = (rule: string, text: string): void => {
    problems.push(`lanes.json: ${laneLabel(lane)}: ${rule}: ${text}`)
  }
  const index = scenarioIndex(specs)
  const iosClass = laneIosClass(lane)
  let minutes = 0
  let funds = false
  let unknown = false
  for (const id of lane.scenarios) {
    const found = index.get(id)
    if (found == null) {
      say('scenarios', `${id} names no scenario`)
      unknown = true
      continue
    }
    const { spec, scenario } = found
    minutes += minutesOf(spec, scenario)
    if (spec.funds === true) funds = true
    if (spec.world !== lane.world) {
      say('world', `${id} needs ${spec.world}, not the lane's ${lane.world}`)
    }
    const push = spec.stackOptions?.[scenario]?.push ?? 'capture'
    if (push !== lane.push) {
      say('push', `${id} needs ${push}, not the lane's ${lane.push}`)
    }
    const classes = new Set(
      (spec.surfaces['ios-app']?.devices ?? []).map(role => role.needs.class)
    )
    for (const cls of classes) {
      if (cls !== iosClass) {
        say('iosClass', `${id} needs ${cls}, not the lane's ${iosClass}`)
      }
    }
  }
  for (const id of new Set(lane.scenarios)) {
    const listed = lane.scenarios.filter(other => other === id).length
    if (listed > 1) say('scenarios', `${id} is listed ${listed} times`)
  }
  if (minutes > LANE_MINUTES) {
    say('minutes', `its scenarios take ${minutes}, over ${LANE_MINUTES}`)
  }
  // An empty lane keeps its mark, and an unknown scenario's is not known:
  if (lane.funds && !funds && lane.scenarios.length > 0 && !unknown) {
    say('funds', 'is true, and none of its scenarios declares funds')
  }
  if (!lane.funds && funds) {
    say('funds', 'is false, and one of its scenarios declares funds')
  }
  return problems
}

/** The lanes that list a scenario. */
export function lanesOf(lanes: Lane[], scenarioId: string): Lane[] {
  return lanes.filter(lane => lane.scenarios.includes(scenarioId))
}

/**
 * Every lane's own problems, a scenario it lists twice among them, then those
 * across lanes: an id or a name used twice, and a scenario that is not in
 * exactly one lane.
 */
export function lanesProblems(lanes: Lane[], specs: LoadedSpec[]): string[] {
  const problems = lanes.flatMap(lane => laneProblems(lane, specs))
  for (const field of ['id', 'name'] as const) {
    const values = lanes.map(lane => lane[field])
    const repeated = values.filter((v, i) => values.indexOf(v) !== i)
    for (const value of new Set(repeated)) {
      problems.push(`lanes.json: ${field} ${value} is used by more than 1 lane`)
    }
  }
  /** The lanes that list each scenario. */
  const listings = new Map<string, string[]>()
  for (const lane of lanes) {
    for (const id of new Set(lane.scenarios)) {
      listings.set(id, [...(listings.get(id) ?? []), laneLabel(lane)])
    }
  }
  for (const [id, labels] of listings) {
    if (labels.length > 1) {
      problems.push(
        `lanes.json: ${id} is listed ${labels.length} times: ${labels.join(
          ', '
        )}`
      )
    }
  }
  for (const id of scenarioIndex(specs).keys()) {
    if (!listings.has(id)) problems.push(`lanes.json: ${id} is in no lane`)
  }
  return problems
}

/**
 * `validateTree`, plus the lanes. Their rules run only once every spec is
 * valid and `lanes.json` reads, so a broken spec or entry is reported once,
 * not again as a scenario missing from its lane.
 */
export function checkTree(
  e2eDir: string,
  strict: boolean,
  loaders: Loaders = defaultLoaders
): ValidateReport {
  const { specs, problems } = validateTree(e2eDir, strict, loaders)
  const file = readLanes(e2eDir)
  const rules =
    file.problems.length === 0 && specs.length === findSpecFiles(e2eDir).length
      ? lanesProblems(file.lanes, specs)
      : []
  return { specs, problems: [...problems, ...file.problems, ...rules] }
}
