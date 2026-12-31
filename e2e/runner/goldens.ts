// Goldens on the private testing bucket (`testingSpace`), reached with
// TESTING_SPACE from Mason (testingSecrets.ts):
//
//   goldens/<stage>/<dir>/<goldenKey>.<sha256>.png   the images, by hash
//   promotions/<from>.json                           what each merge did
//
// A GUI commit pins each golden in its own file,
// `e2e/goldens/<dir>/<goldenKey>.sha256`, where a golden key is
// `<spec id>#<scenario>/<checkpoint>-<device class>-<Model>-<width>x<height>-<os><major>`,
// one per model, screen size and OS major version
// (`…/settings-scrolled-ios-phone-iPhone15-1178x2556-ios27`): each draws the
// same screen another way. An image stored under the old key, without the
// model and size, is still found by its pin's hash.
// `e2e/goldens.json`
// names the directory (`edge`) and each stage's parents. A stage is a branch
// with `/` turned into `_`; `develop` and `master` are the shared ones.
//
//   - Before a run, once its devices are leased, the scenario's pins for
//     each leased device's class, model and OS major are fetched,
//     each from the first stage of the chain (the run's stage, then its
//     parents in order) that holds it, into `<runDir>/goldens-in/`. A pin in
//     none of them blocks, naming it. For a checkpoint with no such pin, one
//     other device's image is fetched, to compare its candidate with.
//   - `--accept-goldens` uploads the named checkpoints' candidates
//     (`<runDir>/goldens/<goldenKey>.png`, which the harness saves and its
//     result.json records) into the run's own stage only, never develop or
//     master, and rewrites their pin files in the GUI checkout. Nothing is
//     committed.
//   - `goldens merge --from --to [--dry-run]` copies a stage onto its parent,
//     empties it and records `promotions/<from>.json`.
//   - `goldens drop --stage` deletes a stage only once a promotion recorded
//     it, and never develop or master.

import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

import { oldKeyProblem } from '../core/goldens'
import { DEVICE_CLASSES } from './capabilities'
import { Blocked, HarnessFault } from './errors'
import modelsJson from './models.json'
import type { SpaceKey, SpacesClient } from './spaces'

/** The stages a run never writes and `drop` never deletes. */
export const SHARED = ['develop', 'master']

export const sha256Of = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex')

/** A branch's stage: `paul/newFeature` is `paul_newFeature`. */
export const stageOf = (branch: string): string => branch.replace(/\//g, '_')

/** Where an image lives in the bucket. */
export const objectKey = (
  stage: string,
  dir: string,
  goldenKey: string,
  sha: string
): string => `goldens/${stage}/${dir}/${goldenKey}.${sha}.png`

/** The OS a golden is drawn on: its name and major version. */
export type GoldenOs = 'ios' | 'android'

/**
 * What the runner knows of a golden key's device before a screenshot gives
 * its size: `<device class>-<Model>-<os><major>` (`ios-phone-iPhone15-ios27`).
 */
export const goldenVariant = (
  deviceClass: string,
  model: string,
  os: GoldenOs,
  osMajor: number
): string => `${deviceClass}-${model}-${os}${osMajor}`

/**
 * A golden key, its class one of `classes.json`'s. The class must end where
 * the `-<Model>-<width>x<height>-<os><major>` suffix starts, so
 * `ios-phone-plus` is never read as `ios-phone`.
 */
const GOLDEN_KEY = new RegExp(
  `^([\\w-]+(?:/[\\w-]+)*)#([\\w-]+)/([\\w-]+?)-(${DEVICE_CLASSES.join(
    '|'
  )})-([A-Za-z0-9]+)-(\\d+)x(\\d+)-(ios|android)(\\d+)$`
)

/** A golden key's parts, or undefined for a string that is not one. */
export function parseGoldenKey(key: string):
  | {
      specId: string
      scenario: string
      checkpoint: string
      deviceClass: string
      model: string
      width: number
      height: number
      os: GoldenOs
      osMajor: number
    }
  | undefined {
  const match = GOLDEN_KEY.exec(key)
  if (match == null) return undefined
  const [, specId, scenario, checkpoint, deviceClass, model, w, h, os, major] =
    match
  return {
    specId,
    scenario,
    checkpoint,
    deviceClass,
    model,
    width: Number(w),
    height: Number(h),
    os: os as GoldenOs,
    osMajor: Number(major)
  }
}

/** An OS version's major number (`26.6` is 26, `16` is 16), or undefined. */
export function osMajorOf(version: unknown): number | undefined {
  const match = /^\s*(\d+)/.exec(typeof version === 'string' ? version : '')
  return match == null ? undefined : Number(match[1])
}

/**
 * A device's marketing name, letters and digits only (`iPhone15`), from the
 * hardware model Mason lists (`iPhone15,4`, `SM-S911U`, `Pixel 6 Pro`), or
 * undefined for one `models.json` does not name. Mason's `name` is no source:
 * a person sets it. A "+" there is spelled `Plus`, or it would be lost here.
 */
export function modelNameOf(model: unknown): string | undefined {
  const models: Record<string, string> = modelsJson
  if (typeof model !== 'string' || !Object.hasOwn(models, model)) return
  return models[model].replace(/[^A-Za-z0-9]/g, '')
}

/** Whether a key is for one of `variants` (goldenVariant), at any screen size. */
function keyMatches(goldenKey: string, variants: string[]): boolean {
  const parsed = parseGoldenKey(goldenKey)
  if (parsed == null) return false
  const { deviceClass, model, os, osMajor } = parsed
  return variants.includes(goldenVariant(deviceClass, model, os, osMajor))
}

/** The name an image was stored under before keys named the model and size. */
function oldKeyOf(goldenKey: string): string {
  return goldenKey.replace(/-[A-Za-z0-9]+-\d+x\d+(-(?:ios|android)\d+)$/, '$1')
}

/** A scenario's prefix of golden keys. */
export const scenarioPrefix = (specId: string, scenario: string): string =>
  `${specId}#${scenario}/`

// ---- The checkout's side ----

/** `e2e/goldens.json`: the goldens' directory and each stage's parents. */
export interface Suite {
  directory: string
  parents: Record<string, string[]>
}

/**
 * The checkout's `e2e/goldens.json`: `{ directory, parents }`, `*`
 * standing for any branch stage. A checkout without one reads as this; the
 * reader also takes `{ dir, stages: { <stage>: { parents } } }`. The formats
 * match `e2e/core/goldens.ts`.
 */
export const DEFAULT_SUITE: Suite = {
  directory: 'edge',
  parents: { develop: ['master'], '*': ['develop', 'master'] }
}

const isObject = (value: unknown): value is Record<string, any> =>
  value != null && typeof value === 'object' && !Array.isArray(value)

export function readSuite(checkout: string): Suite {
  const file = join(checkout, 'e2e', 'goldens.json')
  if (!existsSync(file)) return DEFAULT_SUITE
  let raw: any
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new HarnessFault(`${file} is not JSON`)
  }
  const directory = raw?.directory ?? raw?.dir
  let parents: Record<string, string[]> | undefined = isObject(raw?.parents)
    ? raw.parents
    : undefined
  if (parents == null && isObject(raw?.stages)) {
    parents = {}
    for (const [stage, entry] of Object.entries<any>(raw.stages))
      parents[stage] = Array.isArray(entry?.parents) ? entry.parents : []
  }
  if (
    typeof directory !== 'string' ||
    directory === '' ||
    directory.includes('..') ||
    parents == null
  )
    throw new HarnessFault(`${file} names no goldens directory and parents`)
  return { directory, parents }
}

/**
 * The stages a stage's goldens are looked up in, itself first. A stage the
 * parents name is a shared one: its own entry, or none (master). Any other
 * takes `*`'s.
 */
export function chainOf(suite: Suite, stage: string): string[] {
  const shared = new Set(Object.values(suite.parents).flat())
  const parents =
    suite.parents[stage] ?? (shared.has(stage) ? [] : suite.parents['*'] ?? [])
  return [...new Set([stage, ...parents])]
}

/** The pin file of a golden. */
export const pinFile = (
  checkout: string,
  suite: Suite,
  goldenKey: string
): string =>
  join(checkout, 'e2e', 'goldens', suite.directory, `${goldenKey}.sha256`)

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]
  )
}

export interface Pin {
  goldenKey: string
  sha: string
}

/**
 * The scenario's pins, for every device. One under an old key blocks, saying
 * how to rename it; pins in another form are not this runner's.
 */
export function pinsFor(checkout: string, suite: Suite, prefix: string): Pin[] {
  const root = join(checkout, 'e2e', 'goldens', suite.directory)
  return walk(join(root, prefix))
    .filter(file => file.endsWith('.sha256'))
    .map(file => {
      const goldenKey = relative(root, file)
        .split(sep)
        .join('/')
        .replace(/\.sha256$/, '')
      const old = oldKeyProblem(goldenKey)
      if (old != null) throw new Blocked(old)
      const sha = readFileSync(file, 'utf8').trim()
      if (!/^[0-9a-f]{64}$/.test(sha))
        throw new HarnessFault(`${file} holds no SHA-256`)
      return { goldenKey, sha }
    })
    .filter(pin => parseGoldenKey(pin.goldenKey) != null)
    .sort((a, b) => (a.goldenKey < b.goldenKey ? -1 : 1))
}

export function writePin(
  checkout: string,
  suite: Suite,
  goldenKey: string,
  sha: string
): string {
  const file = pinFile(checkout, suite, goldenKey)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${sha}\n`)
  return file
}

// ---- The bucket ----

export interface GoldenStore {
  get: (key: string) => Promise<Buffer | undefined>
  put: (key: string, bytes: Buffer, contentType?: string) => Promise<void>
  list: (prefix: string) => Promise<string[]>
  remove: (key: string) => Promise<void>
}

/** The testing bucket through spaces.ts's client, with TESTING_SPACE's key. */
export const goldenStore = (
  s3: SpacesClient,
  key: SpaceKey,
  bucket: string
): GoldenStore => ({
  get: async object => await s3.getObject(key, bucket, object),
  put: async (object, bytes, contentType = 'image/png') => {
    await s3.putObject(key, bucket, object, bytes, contentType)
  },
  list: async prefix => await s3.listObjects(key, bucket, prefix),
  remove: async object => {
    await s3.deleteObject(key, bucket, object)
  }
})

// ---- Before and after a run ----

export interface RunGoldens {
  checkout: string
  suite: Suite
  stage: string
  prefix: string
  /** The leased devices' `<class>-<Model>-<os><major>`s (goldenVariant). */
  variants: string[]
  say?: (line: string) => void
}

/**
 * The other devices' pins for each checkpoint that none of `variants` has a
 * pin for: those of the run's OS, or of the other OS when it has none. One
 * list for each checkpoint and OS, the pin most like the run's phones first:
 * the same class, then the same model, then the newest OS major.
 */
function referencePins(pins: Pin[], variants: string[]): Pin[][] {
  const phones = variants.flatMap(variant => {
    const match = /^(.+)-([A-Za-z0-9]+)-(ios|android)\d+$/.exec(variant)
    return match == null
      ? []
      : [{ deviceClass: match[1], model: match[2], os: match[3] }]
  })
  const rows = pins.flatMap(pin => {
    const parsed = parseGoldenKey(pin.goldenKey)
    if (parsed == null) return []
    const sameClass = phones.filter(
      ({ deviceClass }) => deviceClass === parsed.deviceClass
    )
    const likeness =
      sameClass.length === 0
        ? 0
        : sameClass.some(({ model }) => model === parsed.model)
        ? 2
        : 1
    return [{ pin, likeness, ...parsed }]
  })
  const own = new Set(
    rows
      .filter(({ pin }) => keyMatches(pin.goldenKey, variants))
      .map(row => row.checkpoint)
  )
  const ofRunOs = (os: GoldenOs): boolean =>
    phones.some(phone => phone.os === os)
  const lists = new Map<string, typeof rows>()
  for (const row of rows) {
    if (own.has(row.checkpoint)) continue
    if (
      !ofRunOs(row.os) &&
      rows.some(
        other => other.checkpoint === row.checkpoint && ofRunOs(other.os)
      )
    )
      continue
    const list = `${row.checkpoint} ${row.os}`
    lists.set(list, [...(lists.get(list) ?? []), row])
  }
  // The sort is stable, so equals stay in the order of their keys:
  return [...lists.values()].map(list =>
    list
      .sort((a, b) =>
        a.likeness === b.likeness
          ? b.osMajor - a.osMajor
          : b.likeness - a.likeness
      )
      .map(({ pin }) => pin)
  )
}

/** An image that is not the one its pin names. */
class BadBytes extends HarnessFault {}

/**
 * Fetches each of the scenario's pins for the leased devices from the first
 * stage of the chain that holds it into `<dir>/<goldenKey>.png`. A device's
 * own pin in no stage blocks, naming it, and bytes that do not match their
 * pin are refused.
 *
 * A checkpoint with no pin of the devices' own gets one image of another
 * device to compare with, however many are pinned (referencePins): the phone
 * is leased meanwhile. The run can do without that image, so one that no
 * stage holds or that does not match its pin is said, and the next pin is
 * tried. A store that cannot be read is said too, and ends the search, since
 * each read is retried for long enough already.
 */
export async function fetchGoldens(
  store: GoldenStore,
  options: RunGoldens & { dir: string }
): Promise<Array<Pin & { from: string }>> {
  const { suite, stage, dir, say = () => undefined } = options
  const chain = chainOf(suite, stage)
  const all = pinsFor(options.checkout, suite, options.prefix)
  const own = all.filter(pin => keyMatches(pin.goldenKey, options.variants))
  const references = referencePins(all, options.variants)
  const fetched: Array<Pin & { from: string }> = []
  mkdirSync(dir, { recursive: true })

  /** Fetches a pin's image and keeps it, or says why it cannot. */
  const take = async ({ goldenKey, sha }: Pin): Promise<void> => {
    // The new name in every stage first: few images still have the old one,
    // and the hash in the name makes them the same image.
    for (const name of [goldenKey, oldKeyOf(goldenKey)]) {
      for (const from of chain) {
        const bytes = await store.get(
          objectKey(from, suite.directory, name, sha)
        )
        if (bytes == null) continue
        if (sha256Of(bytes) !== sha)
          throw new BadBytes(
            `the bytes of ${goldenKey} in ${from} do not match its pin ${sha}`
          )
        const file = join(dir, `${goldenKey}.png`)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, bytes)
        fetched.push({ goldenKey, sha, from })
        return
      }
    }
    throw new Blocked(
      `golden ${goldenKey} is pinned at ${sha}, which no stage of ${chain.join(
        ' > '
      )} holds`
    )
  }

  for (const pin of own) await take(pin)

  let unread = false
  /** The first of a checkpoint's references that can be had. */
  const takeOne = async (pins: Pin[]): Promise<void> => {
    for (const pin of pins) {
      if (unread) return
      try {
        await take(pin)
        return
      } catch (error) {
        unread = !(error instanceof Blocked) && !(error instanceof BadBytes)
        say(
          `${(error as Error).message}: no image of that device to compare with`
        )
      }
    }
  }
  for (const pins of references) await takeOne(pins)

  const pinned = own.length + references.length
  say(
    fetched.length === 0
      ? `goldens: none ${pinned === 0 ? 'pinned' : 'fetched'} under ${
          options.prefix
        }`
      : `goldens: ${fetched.length} under ${options.prefix} from ${[
          ...new Set(fetched.map(row => row.from))
        ].join(', ')}`
  )
  return fetched
}

/** Refuses an accept into a shared stage, before anything runs. */
export function checkAccept(stage: string, accept: string[]): void {
  if (accept.length > 0 && SHARED.includes(stage))
    throw new Blocked(
      `--accept-goldens writes the run's own stage only, never ${stage}`
    )
}

/**
 * Uploads the accepted checkpoints' candidates into the run's stage,
 * rereads each, and rewrites their pin files in the checkout. Answers what
 * was accepted, and tells `onAccepted` of each as its pin is written. Once
 * `signal` is aborted no further checkpoint starts, and its reason is thrown.
 */
export async function acceptGoldens(
  store: GoldenStore,
  options: RunGoldens & {
    runDir: string
    /**
     * The golden keys of the candidates this run's result.json records. The
     * directory can hold an earlier run's too, of another screen size.
     */
    recorded: string[]
    accept: string[]
    signal?: AbortSignal
    onAccepted?: (goldenKey: string) => void
  }
): Promise<Array<Pin & { before?: string; file: string }>> {
  const { suite, stage, say = () => undefined } = options
  checkAccept(stage, options.accept)
  const accepted: Array<Pin & { before?: string; file: string }> = []
  const root = join(options.runDir, 'goldens')
  const candidates = options.recorded
    .filter(
      goldenKey =>
        goldenKey.startsWith(options.prefix) &&
        keyMatches(goldenKey, options.variants)
    )
    .sort()
  for (const checkpoint of options.accept) {
    options.signal?.throwIfAborted()
    let found = false
    for (const goldenKey of candidates) {
      if (parseGoldenKey(goldenKey)?.checkpoint !== checkpoint) continue
      found = true
      const bytes = readFileSync(join(root, `${goldenKey}.png`))
      const sha = sha256Of(bytes)
      const target = objectKey(stage, suite.directory, goldenKey, sha)
      await store.put(target, bytes)
      const reread = await store.get(target)
      if (reread == null || sha256Of(reread) !== sha)
        throw new HarnessFault(`${target} did not read back as ${sha}`)
      const pin = pinFile(options.checkout, suite, goldenKey)
      const before = existsSync(pin)
        ? readFileSync(pin, 'utf8').trim()
        : undefined
      const file = writePin(options.checkout, suite, goldenKey, sha)
      say(
        `accepted ${goldenKey}: ${
          before ?? 'no golden'
        } -> ${sha}, in ${stage}; rewrote ${file}`
      )
      accepted.push({ goldenKey, sha, before, file })
      options.onAccepted?.(goldenKey)
    }
    if (!found)
      say(`nothing to accept for ${checkpoint}: no candidate in this run`)
  }
  return accepted
}

// ---- Stages ----

const promotionKey = (from: string): string => `promotions/${from}.json`

/**
 * Copies every object of `goldens/<from>/` onto `goldens/<to>/` (names are
 * hashes, so nothing is replaced), empties `goldens/<from>/`, and records
 * `promotions/<from>.json`. `dryRun` says what it would copy and changes
 * nothing.
 */
export async function mergeStages(
  store: GoldenStore,
  options: {
    from: string
    to: string
    dryRun?: boolean
    now?: () => Date
    say?: (line: string) => void
    /** The GUI's `e2e/goldens.json`; DEFAULT_SUITE without one. */
    suite?: Suite
  }
): Promise<{ objects: number; copied: number }> {
  const { from, to, say = () => undefined, suite = DEFAULT_SUITE } = options
  if (from === to) throw new Blocked('goldens merge needs two different stages')
  const chain = chainOf(suite, from)
  if (!chain.slice(1).includes(to))
    throw new Blocked(
      `goldens merge copies a stage onto one of its parents only: ${to} is not in ${chain.join(
        ' > '
      )} (e2e/goldens.json)`
    )
  const source = `goldens/${from}/`
  const objects = await store.list(source)
  const missing: string[] = []
  for (const key of objects) {
    const target = `goldens/${to}/${key.slice(source.length)}`
    if ((await store.get(target)) == null) missing.push(key)
  }
  if (options.dryRun === true) {
    say(
      `dry run: would copy ${missing.length} of ${objects.length} object(s) from ${from} to ${to}, then empty ${source}`
    )
    for (const key of missing) say(`  ${key}`)
    return { objects: objects.length, copied: 0 }
  }
  for (const key of missing) {
    const bytes = await store.get(key)
    if (bytes == null)
      throw new HarnessFault(`${key} vanished during the merge`)
    await store.put(`goldens/${to}/${key.slice(source.length)}`, bytes)
  }
  for (const key of objects) await store.remove(key)
  const record = {
    from,
    to,
    objects: objects.length,
    copied: missing.length,
    at: (options.now ?? (() => new Date()))().toISOString()
  }
  await store.put(
    promotionKey(from),
    Buffer.from(`${JSON.stringify(record, null, 2)}\n`),
    'application/json'
  )
  say(
    `promoted ${objects.length} object(s) from ${from} to ${to} (${
      missing.length
    } new); ${source} is empty; recorded ${promotionKey(from)}`
  )
  return { objects: objects.length, copied: missing.length }
}

/**
 * Deletes `goldens/<stage>/` once a promotion recorded it, never develop or
 * master. Every object must also be under the promotion's `to` stage: one
 * accepted after the promotion is not, and the stage is kept, naming it.
 */
export async function dropStage(
  store: GoldenStore,
  options: { stage: string; say?: (line: string) => void }
): Promise<number> {
  const { stage, say = () => undefined } = options
  if (SHARED.includes(stage))
    throw new Blocked(`goldens drop never deletes ${stage}`)
  const recordBytes = await store.get(promotionKey(stage))
  if (recordBytes == null)
    throw new Blocked(
      `goldens/${stage}/ was never promoted (no ${promotionKey(
        stage
      )}); it is kept`
    )
  let to: unknown
  try {
    to = JSON.parse(recordBytes.toString('utf8'))?.to
  } catch (error) {
    to = undefined
  }
  if (typeof to !== 'string' || to === '')
    throw new Blocked(
      `${promotionKey(
        stage
      )} names no stage it promoted to; goldens/${stage}/ is kept`
    )
  const source = `goldens/${stage}/`
  const objects = await store.list(source)
  const promoted = new Set(await store.list(`goldens/${to}/`))
  const newer = objects.filter(
    key => !promoted.has(`goldens/${to}/${key.slice(source.length)}`)
  )
  if (newer.length > 0)
    throw new Blocked(
      `goldens/${stage}/ holds ${
        newer.length
      } object(s) not in ${to}, accepted after its promotion; kept: ${newer.join(
        ', '
      )}`
    )
  for (const key of objects) await store.remove(key)
  say(`dropped goldens/${stage}/ (${objects.length} object(s))`)
  return objects.length
}
