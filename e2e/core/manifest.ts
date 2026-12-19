import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

import { type EdgeE2eSpec, minutesOf } from './e2eSpec'

/**
 * One scenario as `e2e/manifest.json` lists it, in TeamStation's shape, so
 * tools that read TeamStation's manifest (`kit e2e select`) read Edge's too.
 */
export interface ManifestEntry {
  /** `<spec id>#<scenario>`. */
  id: string
  title: string
  kind: EdgeE2eSpec['kind']
  covers: string[]
  stack: EdgeE2eSpec['stack']
  world: EdgeE2eSpec['world']
  funds: boolean
  fixtures: string[]
  /** Each role's needs flattened to its class, then its features, as TeamStation lists them. */
  surfaces: Record<
    string,
    { devices: Array<{ role: string; needs: string[]; simulator: 'never' }> }
  >
  apps: string[]
  secrets: string[]
  /** Edge's specs declare no cost; the AI checks' spend is in each run's result.json. */
  costUsd: number
  /** This scenario's own. */
  minutes: number
  spec: string
  /** The spec's file, from the repository root. */
  file: string
}

export interface Manifest {
  scenarios: ManifestEntry[]
}

/** A spec's scenarios as manifest entries; `file` is relative to the repository root. */
export function manifestEntries(
  spec: EdgeE2eSpec,
  file: string
): ManifestEntry[] {
  return Object.keys(spec.scenarios).map(scenario => ({
    id: `${spec.id}#${scenario}`,
    title: spec.title,
    kind: spec.kind,
    covers: [...spec.covers],
    stack: spec.stack,
    world: spec.world,
    funds: spec.funds === true,
    fixtures: [...(spec.fixtures ?? [])],
    surfaces: Object.fromEntries(
      Object.entries(spec.surfaces).map(([surface, needs]) => [
        surface,
        {
          devices: (needs?.devices ?? []).map(role => ({
            role: role.role,
            needs: [role.needs.class, ...(role.needs.features ?? [])],
            simulator: role.simulator
          }))
        }
      ])
    ),
    apps: [...spec.apps],
    secrets: [...(spec.secrets ?? [])],
    costUsd: 0,
    minutes: minutesOf(spec, scenario),
    spec: spec.id,
    file
  }))
}

/** The manifest of these specs, sorted by scenario id, as `manifest` writes it. */
export function renderManifest(
  e2eDir: string,
  specs: Array<{ file: string; spec: EdgeE2eSpec }>
): string {
  const root = dirname(e2eDir)
  const manifest: Manifest = {
    scenarios: specs
      .flatMap(({ file, spec }) =>
        manifestEntries(spec, relative(root, file).split(sep).join('/'))
      )
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }
  return JSON.stringify(manifest, null, 2) + '\n'
}

export function manifestPath(e2eDir: string): string {
  return join(e2eDir, 'manifest.json')
}

export function writeManifest(
  e2eDir: string,
  specs: Array<{ file: string; spec: EdgeE2eSpec }>
): string {
  const path = manifestPath(e2eDir)
  writeFileSync(path, renderManifest(e2eDir, specs))
  return path
}

/** Names a committed manifest that differs from the specs, or undefined. */
export function manifestProblem(
  e2eDir: string,
  specs: Array<{ file: string; spec: EdgeE2eSpec }>
): string | undefined {
  const path = manifestPath(e2eDir)
  const committed = existsSync(path) ? readFileSync(path, 'utf8') : ''
  if (committed !== renderManifest(e2eDir, specs)) {
    return 'manifest.json is stale: run npm run -s e2e -- manifest'
  }
}
