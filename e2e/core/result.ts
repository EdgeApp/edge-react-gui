import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** A scenario's outcome. */
export type Status = 'passed' | 'failed' | 'blocked' | 'harness-error'

const EXIT_CODES: Record<Status, number> = {
  passed: 0,
  failed: 1,
  blocked: 2,
  'harness-error': 3
}

export function exitCodeFor(status: Status): number {
  return EXIT_CODES[status]
}

export interface CheckpointRecord {
  id: string
  role: string
  status: 'passed' | 'failed'
  problems: string[]
  /** The screenshot, relative to the run directory. */
  screenshot?: string
}

export interface RunResult {
  spec: string
  scenario: string
  surface?: string
  status: Status
  reason?: string
  startedAt: string
  durationMs: number
  /** Role → the device's id and class. */
  devices: Record<string, { id: string; deviceClass: string }>
  /** Module → commit. */
  composition: Record<string, string>
  build?: { masonRunId: string; buildId: string; branch: string }
  stack: { name: string; commits: Record<string, string> }
  checkpoints: CheckpointRecord[]
}

export function writeResult(runDir: string, result: RunResult): string {
  mkdirSync(runDir, { recursive: true })
  const path = join(runDir, 'result.json')
  writeFileSync(path, JSON.stringify(result, null, 2) + '\n')
  return path
}

/** A need the run cannot meet: exit 2, never a failure of the app. */
export class BlockedError extends Error {}

/** The harness itself broke: exit 3, never a failure of the app. */
export class HarnessError extends Error {}

/** A checkpoint found the app wrong: exit 1. */
export class CheckpointFailure extends Error {}

/**
 * JavaScript's own errors come from a spec, a rig or the harness, never from
 * the app: a bug there is a harness error, not an app regression. By name,
 * since the error may come from another realm.
 */
const PROGRAMMING_ERRORS = [
  'TypeError',
  'ReferenceError',
  'SyntaxError',
  'RangeError'
]

export function isProgrammingError(error: unknown): boolean {
  const { name } = (error ?? {}) as { name?: unknown }
  return typeof name === 'string' && PROGRAMMING_ERRORS.includes(name)
}
