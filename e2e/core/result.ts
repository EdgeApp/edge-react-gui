import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * A scenario's outcome. `unbaselined` (a golden checkpoint with no pin) and
 * `needs-review` (an AI check that was unsure) passed every other layer, and
 * wait for a person.
 */
export type Status =
  | 'passed'
  | 'failed'
  | 'blocked'
  | 'harness-error'
  | 'unbaselined'
  | 'needs-review'

const EXIT_CODES: Record<Status, number> = {
  passed: 0,
  failed: 1,
  blocked: 2,
  'harness-error': 3,
  unbaselined: 4,
  'needs-review': 4
}

export function exitCodeFor(status: Status): number {
  return EXIT_CODES[status]
}

export interface GoldenRecord {
  key: string
  verdict: 'passed' | 'failed' | 'unbaselined'
  /** The differing pixels as a percentage of the compared ones, when a comparison ran. */
  differingPercent?: number
  differingPixels?: number
  /** The pixels compared: those the regions, the status bar and the mask left. */
  keptPixels?: number
  maxDifferingPercent: number
  /** The capture an accept takes, relative to the run directory. */
  candidate?: string
  /**
   * The capture as it was compared, masked pixels black and differing ones
   * magenta, relative to the run directory.
   */
  diff?: string
  /**
   * Unbaselined only: the other device's golden to compare the candidate
   * with, its image relative to the run directory. When the runner handed no
   * image, every other device's golden of its OS for the checkpoint, or of
   * the other OS when it has none, each without an image.
   */
  references?: Array<{ key: string; image?: string }>
  /** Why the capture could not be kept; the verdict stands without it. */
  candidateMissing?: string
  reason?: string
}

export interface AiRecord {
  prompt: string
  verdict: 'passed' | 'failed' | 'needs-review'
  /** Mason's own answer: pass, fail or unsure. */
  answer: string
  confidence: number
  model: string
  observed: string
  costUsd: number
}

export interface CheckpointRecord {
  id: string
  role: string
  /** The checkpoint's own verdict, from its layers. */
  status: 'passed' | 'failed' | 'unbaselined' | 'needs-review'
  layers: {
    invariants: 'passed' | 'failed'
    expect: 'passed' | 'failed' | 'not-available'
    golden?: GoldenRecord
    ai?: AiRecord
  }
  problems: string[]
  /** The screenshot, relative to the run directory. */
  screenshot?: string
}

export interface MediaRecord {
  name: string
  role: string
  kind: 'recording' | 'stream'
  verdict: 'saved' | 'not-available'
  /** The MP4, relative to the run directory. */
  file?: string
  reason?: string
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
  /** The role of each world account the scenario asked for. */
  accountRoles: string[]
  /** Module → commit. */
  composition: Record<string, string>
  build?: { masonRunId: string; buildId: string; branch: string }
  stack: { name: string; commits: Record<string, string> }
  checkpoints: CheckpointRecord[]
  media: MediaRecord[]
  /**
   * What the scenario's funds cost, in USD, as far as it was known when the
   * command ended. The runner adds it.
   */
  costUsd?: number
}

/** Writes `<runDir>/result.json`, through `hide` first. */
export function writeResult(
  runDir: string,
  result: RunResult,
  hide: (value: unknown) => unknown = value => value
): string {
  mkdirSync(runDir, { recursive: true })
  const path = join(runDir, 'result.json')
  writeFileSync(path, JSON.stringify(hide(result), null, 2) + '\n')
  return path
}

/**
 * Writes bytes to a file under the run directory, making its folder, as a
 * harness error when it cannot.
 */
export function saveRunFile(
  runDir: string,
  file: string,
  bytes: Uint8Array
): void {
  try {
    mkdirSync(dirname(join(runDir, file)), { recursive: true })
    writeFileSync(join(runDir, file), bytes)
  } catch (error: unknown) {
    throw new HarnessError(`Saving ${file}: ${String(error)}`)
  }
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
