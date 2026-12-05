import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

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

/** `e2e/goldens.json`: the pins' folder and each stage's lookup chain. */
export interface GoldenSuite {
  directory: string
  parents: Record<string, string[]>
}

/** `<spec id>#<scenario>/<checkpoint>-<device class>`. */
export function goldenKey(
  specId: string,
  scenario: string,
  checkpoint: string,
  deviceClass: string
): string {
  return `${specId}#${scenario}/${checkpoint}-${deviceClass}`
}

/** A golden key's parts, or undefined for a string that is not one. */
export function parseGoldenKey(key: string):
  | {
      specId: string
      scenario: string
      checkpoint: string
      deviceClass: string
    }
  | undefined {
  const match =
    /^([\w-]+(?:\/[\w-]+)*)#([\w-]+)\/([\w-]+)-((?:ios|android)-phone)$/.exec(
      key
    )
  if (match == null) return
  const [, specId, scenario, checkpoint, deviceClass] = match
  return { specId, scenario, checkpoint, deviceClass }
}

/** Reads `e2e/goldens.json`, naming what is wrong with one that is malformed. */
export function readGoldenSuite(e2eDir: string): GoldenSuite {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(join(e2eDir, 'goldens.json'), 'utf8'))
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
  const walk = (dir: string): string[] =>
    (existsSync(dir) ? readdirSync(dir) : []).sort().flatMap(name => {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) return walk(path)
      return name.endsWith('.sha256') ? [path] : []
    })
  return walk(root).map(path =>
    relative(root, path)
      .replace(/\.sha256$/, '')
      .split(sep)
      .join('/')
  )
}
