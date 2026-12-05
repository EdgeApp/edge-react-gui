import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { EdgeE2eSpec } from './e2eSpec'
import { type NormalizedNeeds, normalizedNeeds } from './harness'

/** One spec as `e2e/manifest.json` lists it. */
export interface ManifestEntry {
  id: string
  title: string
  kind: EdgeE2eSpec['kind']
  scenarios: string[]
  surfaces: NormalizedNeeds['surfaces']
  fixtures: string[]
  secrets: string[]
  covers: string[]
  minutes: number
}

export interface Manifest {
  specs: ManifestEntry[]
}

export function manifestEntry(spec: EdgeE2eSpec): ManifestEntry {
  const needs = normalizedNeeds(spec)
  return {
    id: spec.id,
    title: spec.title,
    kind: spec.kind,
    scenarios: Object.keys(spec.scenarios),
    surfaces: needs.surfaces,
    fixtures: needs.fixtures,
    secrets: needs.secrets,
    covers: [...spec.covers],
    minutes: spec.minutes
  }
}

/** The manifest of these specs, sorted by id, as `manifest` writes it. */
export function renderManifest(specs: Array<{ spec: EdgeE2eSpec }>): string {
  const manifest: Manifest = {
    specs: specs
      .map(({ spec }) => manifestEntry(spec))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }
  return JSON.stringify(manifest, null, 2) + '\n'
}

export function manifestPath(e2eDir: string): string {
  return join(e2eDir, 'manifest.json')
}

export function writeManifest(
  e2eDir: string,
  specs: Array<{ spec: EdgeE2eSpec }>
): string {
  const path = manifestPath(e2eDir)
  writeFileSync(path, renderManifest(specs))
  return path
}

/** Names a committed manifest that differs from the specs, or undefined. */
export function manifestProblem(
  e2eDir: string,
  specs: Array<{ spec: EdgeE2eSpec }>
): string | undefined {
  const path = manifestPath(e2eDir)
  const committed = existsSync(path) ? readFileSync(path, 'utf8') : ''
  if (committed !== renderManifest(specs)) {
    return 'manifest.json is stale: run npm run -s e2e -- manifest'
  }
}
