/**
 * Makes the staged CLI package's npm-shrinkwrap.json the tree the app tested,
 * and refuses to leave one that is not.
 *
 * publish:cli locks the staged package seeded with the app's package-lock.json
 * and its overrides, resolving peers as the app does, so npm keeps the
 * versions the app locked instead of taking the newest in range. Many of the
 * app's entries carry no `resolved` or `integrity` (npm leaves them out of a
 * lock resolved with legacy peers), so this fills those in from the npm
 * registry for the exact version, which the registry never changes, and
 * then checks every entry the CLI's install places:
 *
 *   - its name and version are an entry of the app's lock;
 *   - where that entry records `resolved` and `integrity`, they are the same;
 *   - otherwise it comes from https://registry.npmjs.org/, with an integrity.
 *
 * `scripts/cliShrinkwrap.ts <stage> <app package-lock.json>` fills the
 * stage's shrinkwrap in place, and exits 1 naming every entry it refuses.
 */
import fs from 'fs'
import path from 'path'

export const REGISTRY = 'https://registry.npmjs.org/'

export interface LockEntry {
  name?: string
  version?: string
  resolved?: string
  integrity?: string
  link?: boolean
  inBundle?: boolean
  extraneous?: boolean
  peer?: boolean
}

export interface Lockfile {
  packages: Record<string, LockEntry>
}

/** An entry's package name: its alias target's, or its install path's. */
export function packageName(key: string, entry: LockEntry): string {
  return (
    entry.name ??
    key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)
  )
}

/** Whether npm downloads the entry itself, so its source must be pinned. */
const downloaded = (key: string, entry: LockEntry): boolean =>
  key.startsWith('node_modules/') &&
  entry.link !== true &&
  entry.inBundle !== true &&
  entry.extraneous !== true

/**
 * Drops what the seed carried over that no install places: the app's own
 * local packages, and entries npm marks extraneous.
 */
export function dropUninstalled(lock: Lockfile): void {
  lock.packages = Object.fromEntries(
    Object.entries(lock.packages).filter(
      ([key, entry]) =>
        key === '' ||
        (key.startsWith('node_modules/') && entry.extraneous !== true)
    )
  )
}

/**
 * Fills each downloaded entry missing `resolved` or `integrity` from the
 * registry's record of its exact version.
 */
export async function fillFromRegistry(
  lock: Lockfile,
  fetchJson: (url: string) => Promise<any>,
  concurrency = 16
): Promise<number> {
  const missing = Object.entries(lock.packages).filter(
    ([key, entry]) =>
      downloaded(key, entry) &&
      entry.version != null &&
      (entry.resolved == null || entry.integrity == null)
  )
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < missing.length) {
      const [key, entry] = missing[next++]
      const name = packageName(key, entry)
      const url = `${REGISTRY}${name.replace('/', '%2f')}/${String(
        entry.version
      )}`
      const { dist } = await fetchJson(url)
      if (
        typeof dist?.tarball !== 'string' ||
        typeof dist?.integrity !== 'string'
      ) {
        throw new Error(`${url} gives no tarball and integrity`)
      }
      entry.resolved = dist.tarball
      entry.integrity = dist.integrity
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return missing.length
}

/** Every entry of the shrinkwrap the app's lock does not vouch for. */
export function shrinkwrapRefusals(app: Lockfile, wrap: Lockfile): string[] {
  const tested = new Map<string, LockEntry[]>()
  for (const [key, entry] of Object.entries(app.packages)) {
    if (key === '') continue
    const id = `${packageName(key, entry)}@${String(entry.version)}`
    tested.set(id, [...(tested.get(id) ?? []), entry])
  }
  const refusals: string[] = []
  for (const [key, entry] of Object.entries(wrap.packages)) {
    if (!downloaded(key, entry)) continue
    const id = `${packageName(key, entry)}@${String(entry.version)}`
    const where = `${key} (${id})`
    const candidates = tested.get(id) ?? []
    if (candidates.length === 0) {
      refusals.push(`${where}: not a version the app's lock holds`)
    } else if (entry.resolved == null || entry.integrity == null) {
      refusals.push(`${where}: no resolved URL and integrity`)
    } else if (
      candidates.some(
        a => a.resolved === entry.resolved && a.integrity === entry.integrity
      )
    ) {
      // The very file the app installs.
    } else if (
      candidates.some(a => a.resolved == null || a.integrity == null) &&
      entry.resolved.startsWith(REGISTRY)
    ) {
      // A version the app's lock names without its source: the registry's.
    } else {
      refusals.push(
        `${where}: ${entry.resolved} is not the source the app's lock records`
      )
    }
  }
  return refusals
}

async function main(argv: string[]): Promise<number> {
  const [stage, appLockFile] = argv
  if (stage == null || appLockFile == null) {
    console.error('usage: cliShrinkwrap.ts <stage> <app package-lock.json>')
    return 2
  }
  const file = path.join(stage, 'npm-shrinkwrap.json')
  const wrap: Lockfile = JSON.parse(fs.readFileSync(file, 'utf8'))
  const app: Lockfile = JSON.parse(fs.readFileSync(appLockFile, 'utf8'))
  dropUninstalled(wrap)
  const filled = await fillFromRegistry(wrap, async url => {
    for (let attempt = 0; ; ++attempt) {
      try {
        const response = await fetch(url)
        if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
        return await response.json()
      } catch (error: unknown) {
        if (attempt >= 2) throw error
      }
    }
  })
  fs.writeFileSync(file, JSON.stringify(wrap, null, 2) + '\n')
  const refusals = shrinkwrapRefusals(app, wrap)
  if (refusals.length > 0) {
    console.error(
      `npm-shrinkwrap.json holds ${refusals.length} entries the app's ` +
        'package-lock.json does not, so the CLI would install a tree the ' +
        'app never tested:'
    )
    for (const refusal of refusals) console.error(`  ${refusal}`)
    return 1
  }
  const count = Object.keys(wrap.packages).length - 1
  console.log(
    `npm-shrinkwrap.json: ${count} entries, each the app's (${filled} sources filled from the registry)`
  )
  return 0
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    code => {
      process.exitCode = code
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error)
      process.exitCode = 1
    }
  )
}
