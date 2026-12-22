// The pack definitions the Masonfiles share, copied from edge-core-js
// paul/masonPack's Masonfile.ts, so a local pack and a Mason pack name, pin and hash a module alike. Only the
// recipe the Masonfile reads from its own `PACK` is a parameter here.

import { createHash } from 'node:crypto'

/** Every dependency section a pin rewrites; peerDependencies keeps its range. */
export const PINNED_SECTIONS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies'
] as const

/** The pins in a stable order, as the hash and pack.json carry them. */
export function sortedPins(
  pins: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of Object.keys(pins).sort(byCodeUnit)) out[name] = pins[name]
  return out
}

/** Code-unit order, so the runner and this file sort names alike. */
export function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** The first six hex digits of the SHA-256 of the sorted pins' JSON. */
export function pinsHash(pins: Record<string, string>): string {
  return createHash('sha256')
    .update(JSON.stringify(sortedPins(pins)))
    .digest('hex')
    .slice(0, 6)
}

/**
 * Rewrites each pinned package in every section that names it, except
 * peerDependencies. A pin no section names is a mistake in the composition.
 */
export function applyPins(
  pkg: Record<string, any>,
  pins: Record<string, string>
): Record<string, any> {
  const out = { ...pkg }
  for (const [name, url] of Object.entries(pins)) {
    let found = false
    for (const section of PINNED_SECTIONS) {
      const deps = out[section]
      if (deps?.[name] == null) continue
      out[section] = { ...deps, [name]: url }
      found = true
    }
    if (!found) {
      throw new Error(
        `pins: ${String(
          pkg.name
        )} does not depend on ${name} outside peerDependencies`
      )
    }
  }
  return out
}

/** Whether a package.json names a package outside peerDependencies. */
export function dependsOn(pkg: Record<string, any>, name: string): boolean {
  return PINNED_SECTIONS.some(section => pkg[section]?.[name] != null)
}

/**
 * <package>-<version>-<commit8>[-p<pinsHash6>].tgz, with a scoped name's @
 * dropped and its / turned to -.
 */
export function tarballName(
  name: string,
  version: string,
  commit: string,
  pins: Record<string, string>
): string {
  if (!/^[0-9a-f]{8,40}$/.test(commit)) throw new Error(`bad commit ${commit}`)
  const base = name.replace(/^@/, '').replace(/\//g, '-')
  const suffix = Object.keys(pins).length > 0 ? `-p${pinsHash(pins)}` : ''
  const out = `${base}-${version}-${commit.slice(0, 8)}${suffix}.tgz`
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*\.tgz$/.test(out)) {
    throw new Error(`bad tarball name ${out}`)
  }
  return out
}

/** npm's integrity form: sha512-<base64>. */
export function integrity(data: Uint8Array): string {
  return `sha512-${createHash('sha512').update(data).digest('base64')}`
}

/**
 * Fails when a yarn library is given pins. Yarn 1 locks a tarball URL with
 * its sha1 and no integrity line, so a pin's sha512 has nothing to be checked
 * against.
 */
export function refuseYarnPins(
  installer: 'npm' | 'yarn',
  pins: Record<string, string>
): void {
  if (installer === 'yarn' && Object.keys(pins).length > 0) {
    throw new Error(
      `it installs with yarn 1, whose lockfile records no sha512 for a tarball URL to check a pin against, so its pack takes no pins (${Object.keys(
        pins
      ).join(', ')})`
    )
  }
}

/** The install that fits the lockfile, refreshed first when pins changed package.json. */
export function installCommands(
  installer: 'npm' | 'yarn',
  pinned: boolean
): string[] {
  if (installer === 'yarn') {
    // refuseYarnPins keeps pins away from a yarn install.
    return [
      'npx --yes yarn@1.22.22 install --frozen-lockfile --ignore-scripts --non-interactive'
    ]
  }
  return pinned
    ? [
        'npm install --package-lock-only --ignore-scripts --no-audit --no-fund',
        'npm ci --ignore-scripts --no-audit --no-fund'
      ]
    : ['npm ci --ignore-scripts --no-audit --no-fund']
}

/**
 * A command after the recipe's prelude, with its directories first on PATH,
 * as the shell expands them.
 */
export function withPath(
  cmd: string,
  dirs: string[] = [],
  prelude: string[] = []
): string {
  const path = dirs.length > 0 ? [`export PATH="${dirs.join(':')}:$PATH"`] : []
  return [...prelude, ...path, cmd].join('; ')
}
