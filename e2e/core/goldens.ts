import { existsSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

import {
  CLASS_SURFACE,
  DEVICE_CLASSES,
  type DeviceClass,
  type Platform,
  SURFACE_PLATFORM
} from './e2eSpec'
import { walkFiles } from './files'

/**
 * Golden images, as TeamStation's: each golden checkpoint's image lives in
 * the runner's private store, and this repository pins it by hash in
 * `e2e/goldens/<directory>/<goldenKey>.sha256`. The runner fetches the pinned
 * images into `handoff.goldens.dir` as `<goldenKey>.png`; only its accept
 * writes a pin.
 */

/** A comparison passes when at most this percent of the pixels differ. */
export const DEFAULT_MAX_DIFFERING_PERCENT = 0.1

/** Above the default a reason is required, and nothing above this is allowed. */
export const MAX_DIFFERING_PERCENT_LIMIT = 1

/**
 * `e2e/goldens.json`: the pins' folder and each stage's lookup chain. The
 * stage `*` is the chain for any stage not listed by name (a branch's).
 */
export interface GoldenSuite {
  directory: string
  parents: Record<string, string[]>
}

/**
 * The OS each device class runs, its surface's platform: a golden's key
 * names it with its major.
 */
export const CLASS_OS = Object.fromEntries(
  DEVICE_CLASSES.map(c => [c, SURFACE_PLATFORM[CLASS_SURFACE[c]]])
) as Record<DeviceClass, Platform>

/** Whether `os` is the OS `deviceClass` runs. */
export function osFitsClass(deviceClass: DeviceClass, os: string): boolean {
  return CLASS_OS[deviceClass] === os
}

/** The device a golden is drawn on, as its key names it. */
export interface GoldenDevice {
  deviceClass: DeviceClass
  /** The marketing name, letters and digits only: `iPhone15`, `Pixel6Pro`. */
  model: string
  /** The screenshot's size, in pixels. */
  width: number
  height: number
  os: Platform
  osMajor: number
}

/**
 * `<spec id>#<scenario>/<checkpoint>-<device class>-<Model>-<width>x<height>-<os><major>`,
 * e.g. `platform/devices/tour#tour/settings-scrolled-ios-phone-iPhone15-1178x2556-ios27`.
 * Another model, screen size or OS major draws the same screen another way,
 * so each has its own golden.
 */
export function goldenKey(
  specId: string,
  scenario: string,
  checkpoint: string,
  device: GoldenDevice
): string {
  const { deviceClass, model, width, height, os, osMajor } = device
  return `${specId}#${scenario}/${checkpoint}-${deviceClass}-${model}-${width}x${height}-${os}${osMajor}`
}

const CLASS_PATTERN = DEVICE_CLASSES.join('|')

/** A golden key, its class one of `DEVICE_CLASSES` and its numbers positive integers. */
const KEY_PATTERN = new RegExp(
  `^([\\w-]+(?:/[\\w-]+)*)#([\\w-]+)/([\\w-]+)-(${CLASS_PATTERN})-([A-Za-z0-9]+)-([1-9][0-9]*)x([1-9][0-9]*)-(ios|android)([1-9][0-9]*)$`
)

/** The old form of a key, which named the class and OS major alone. */
const OLD_KEY_PATTERN = new RegExp(
  `^(.+-(?:${CLASS_PATTERN}))-((?:ios|android)[1-9][0-9]*)$`
)

/** For a key in the old form, how to rename its pin; undefined for any other. */
export function oldKeyProblem(key: string): string | undefined {
  const match = OLD_KEY_PATTERN.exec(key)
  if (match == null) return
  const [, start, os] = match
  return `${key} is an old golden key, with no model or screen size: rename its pin, the content unchanged, to ${start}-<Model>-<width>x<height>-${os}.sha256 for the device that drew the image (as in ios-phone-iPhone15-1178x2556-ios27); the runner still finds the stored image`
}

/**
 * A golden key's parts, or undefined for a string that is not one: no model,
 * size or OS major, or an OS its device class does not run.
 */
export function parseGoldenKey(key: string):
  | (GoldenDevice & {
      specId: string
      scenario: string
      checkpoint: string
    })
  | undefined {
  const match = KEY_PATTERN.exec(key)
  if (match == null) return
  const [, specId, scenario, checkpoint, cls, model, w, h, osName, major] =
    match
  const deviceClass = DEVICE_CLASSES.find(known => known === cls)
  if (deviceClass == null || !osFitsClass(deviceClass, osName)) return
  const os = CLASS_OS[deviceClass]
  return {
    specId,
    scenario,
    checkpoint,
    deviceClass,
    model,
    width: Number(w),
    height: Number(h),
    os,
    osMajor: Number(major)
  }
}

/** Reads `e2e/goldens.json`, naming what is wrong with one that is malformed. */
export function readGoldenSuite(e2eDir: string): GoldenSuite {
  let text: string
  try {
    text = readFileSync(join(e2eDir, 'goldens.json'), 'utf8')
  } catch (error: unknown) {
    throw new Error(`e2e/goldens.json cannot be read: ${String(error)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error: unknown) {
    throw new Error(`e2e/goldens.json is not JSON: ${String(error)}`)
  }
  const suite = parsed as Partial<GoldenSuite> | null
  if (
    typeof suite?.directory !== 'string' ||
    !/^[a-z0-9][a-z0-9-]*$/.test(suite.directory)
  ) {
    throw new Error('e2e/goldens.json: directory is a plain folder name')
  }
  const parents: unknown = suite.parents
  if (
    parents == null ||
    typeof parents !== 'object' ||
    Array.isArray(parents) ||
    !Object.values(parents).every(
      chain =>
        Array.isArray(chain) && chain.every(stage => typeof stage === 'string')
    )
  ) {
    throw new Error(
      'e2e/goldens.json: parents maps each stage to a list of stages'
    )
  }
  return {
    directory: suite.directory,
    parents: parents as Record<string, string[]>
  }
}

/** A golden's pin file, relative to the `e2e` directory. */
export function goldenPinPath(suiteDir: string, key: string): string {
  return join('goldens', suiteDir, `${key}.sha256`)
}

/** The pinned image's SHA-256, or undefined when the checkpoint has no pin. */
export function readPin(
  e2eDir: string,
  suiteDir: string,
  key: string
): string | undefined {
  const path = join(e2eDir, goldenPinPath(suiteDir, key))
  if (!existsSync(path)) return
  const sha = readFileSync(path, 'utf8').trim()
  if (!/^[0-9a-f]{64}$/.test(sha)) {
    throw new Error(`${goldenPinPath(suiteDir, key)} holds no SHA-256`)
  }
  return sha
}

/** Every pin's golden key, from the files under `e2e/goldens/<directory>`. */
export function listPinKeys(e2eDir: string, suiteDir: string): string[] {
  const root = join(e2eDir, 'goldens', suiteDir)
  return walkFiles(root, name => name.endsWith('.sha256')).map(path =>
    relative(root, path)
      .replace(/\.sha256$/, '')
      .split(sep)
      .join('/')
  )
}

/**
 * The other devices' pins for `key`'s checkpoint: those of its OS, or of the
 * other OS when it has none.
 */
export function otherDevicePins(
  e2eDir: string,
  suiteDir: string,
  key: string
): string[] {
  const own = parseGoldenKey(key)
  const others = listPinKeys(e2eDir, suiteDir)
    .sort()
    .flatMap(pin => {
      const parts = parseGoldenKey(pin)
      return pin !== key &&
        parts?.specId === own?.specId &&
        parts?.scenario === own?.scenario &&
        parts?.checkpoint === own?.checkpoint
        ? [{ pin, os: parts?.os }]
        : []
    })
  const sameOs = others.filter(({ os }) => os === own?.os)
  return (sameOs.length > 0 ? sameOs : others).map(({ pin }) => pin)
}
