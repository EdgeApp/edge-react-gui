import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { CheckpointOptions, GoldenOptions } from './context'
import type { ControlClient } from './control'
import {
  type AICheckResult,
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  isStepFailure,
  type ScreenshotCompareData
} from './device'
import type { DeviceClass, Platform } from './e2eSpec'
import {
  DEFAULT_MAX_DIFFERING_PERCENT,
  goldenKey,
  MAX_DIFFERING_PERCENT_LIMIT,
  readGoldenSuite,
  readPin
} from './goldens'
import { appInFront, errorTexts, pointedAt } from './invariants'
import {
  type AiRecord,
  BlockedError,
  CheckpointFailure,
  type CheckpointRecord,
  type GoldenRecord,
  HarnessError,
  isProgrammingError,
  saveRunFile
} from './result'

/** An AI check spends at most this, in US dollars, unless the checkpoint says otherwise. */
export const DEFAULT_AI_BUDGET_USD = 0.25

export interface CheckpointDeps {
  device: (role: string) => EdgeDevice
  deviceClass: (role: string) => DeviceClass
  /** The role's OS and its major, from the handoff; the golden key names them. */
  deviceOs: (role: string) => { os: Platform; osMajor: number }
  /** The role a checkpoint checks when it names none. */
  defaultRole: () => string
  /** The app id on a device role. */
  appId: (role: string) => string
  control: ControlClient
  /** The stack's login, info and sync servers, as https URLs. */
  stackUrls: string[]
  /** Caddy's access-log offset, taken before the scenario launched the app. */
  launchOffset: number
  specId: string
  scenario: string
  /** The `e2e` directory, whose `goldens/<directory>/` holds the pins. */
  e2eDir: string
  /** The pinned images the runner fetched, `<dir>/<goldenKey>.png`. */
  goldensDir?: string
  runDir: string
  records: CheckpointRecord[]
}

/** The checkpoint's options, refused when they could never be judged. */
function checkOptions(id: string, opts: CheckpointOptions): void {
  if (!/^[\w-]+$/.test(id)) {
    throw new HarnessError(
      `Checkpoint id ${JSON.stringify(id)} must be letters, digits, _ or -`
    )
  }
  if (opts.compare === 'ai' && (opts.prompt ?? '').trim() === '') {
    throw new HarnessError(`Checkpoint ${id}: compare 'ai' needs a prompt`)
  }
  // An optional step never fails, so an optional expectation proves nothing:
  if ((opts.expect ?? []).some(entry => entry.optional === true)) {
    throw new HarnessError(`Checkpoint ${id}: an expect entry is optional`)
  }
  const max = opts.golden?.maxDifferingPercent
  if (max != null) {
    if (!(max >= 0) || max > MAX_DIFFERING_PERCENT_LIMIT) {
      throw new HarnessError(
        `Checkpoint ${id}: maxDifferingPercent must be 0 to ${MAX_DIFFERING_PERCENT_LIMIT}`
      )
    }
    if (
      max > DEFAULT_MAX_DIFFERING_PERCENT &&
      (opts.golden?.reason ?? '').trim() === ''
    ) {
      throw new HarnessError(
        `Checkpoint ${id}: maxDifferingPercent above ${DEFAULT_MAX_DIFFERING_PERCENT} needs a reason`
      )
    }
  }
}

/** The key's pinned SHA-256 from the repository, or undefined with no pin. */
function pinFor(e2eDir: string, key: string): string | undefined {
  try {
    return readPin(e2eDir, readGoldenSuite(e2eDir).directory, key)
  } catch (error: unknown) {
    throw new HarnessError(`Reading the pin of golden ${key}: ${String(error)}`)
  }
}

/**
 * The pinned image the runner handed for a key. The committed pin decides:
 * no pin is an unbaselined checkpoint (undefined), a pin without its image
 * blocks the run, and an image that is not the pinned one is a harness error.
 */
function pinnedImage(key: string, deps: CheckpointDeps): string | undefined {
  const sha = pinFor(deps.e2eDir, key)
  if (sha == null) return
  const image =
    deps.goldensDir == null ? undefined : join(deps.goldensDir, `${key}.png`)
  if (image == null || !existsSync(image)) {
    throw new BlockedError(
      `golden ${key} is pinned but the runner handed no image`
    )
  }
  let bytes: Buffer
  try {
    bytes = readFileSync(image)
  } catch (error: unknown) {
    throw new HarnessError(
      `golden ${key}: reading the runner's image ${image}: ${String(error)}`
    )
  }
  const handed = createHash('sha256').update(bytes).digest('hex')
  if (handed !== sha) {
    throw new HarnessError(
      `golden ${key}: the runner's image is not the pinned one (${handed}, pin ${sha})`
    )
  }
  return image
}

/**
 * The golden layer: Mason's `assertScreenshot` against the pinned image,
 * with the mask, and the capture kept as the candidate an accept takes.
 * Only a key with no pin is unbaselined, and it never reaches Mason.
 */
async function compareGolden(
  device: EdgeDevice,
  key: string,
  golden: GoldenOptions,
  deps: CheckpointDeps,
  screenshot: Uint8Array
): Promise<GoldenRecord> {
  const max = golden.maxDifferingPercent ?? DEFAULT_MAX_DIFFERING_PERCENT
  const candidate = join('goldens', `${key}.png`)
  const reference = pinnedImage(key, deps)
  if (reference == null) {
    saveRunFile(deps.runDir, candidate, screenshot)
    return { key, verdict: 'unbaselined', maxDifferingPercent: max, candidate }
  }

  let data: ScreenshotCompareData | undefined
  let outputs: string[] | undefined
  let message: string | undefined
  try {
    const result = await device.assertScreenshot({
      path: reference,
      mask: golden.mask,
      requireBaseline: true,
      captureOut: candidate,
      // Mason fails the step at the same bar; the harness reads the numbers:
      thresholdPercentage: 100 - max
    })
    data = result.data as ScreenshotCompareData | undefined
    outputs = result.outputs
  } catch (error: unknown) {
    if (!isStepFailure(error)) throw error
    data = (error as { data?: ScreenshotCompareData }).data
    outputs = (error as { outputs?: string[] }).outputs
    message = (error as Error).message
  }

  // Keep what Mason compared, or this checkpoint's screenshot when it kept
  // nothing. `capturePath` is a path on the device's host; the artifacts
  // route serves the step's `outputs/<…>` name for it instead:
  // A capture that cannot be fetched costs only the candidate an accept
  // would take; Mason's verdict on the screen stands:
  const output = outputs?.find(path => path.endsWith(`/${candidate}`))
  let kept: Pick<GoldenRecord, 'candidate' | 'candidateMissing'> = {
    candidate
  }
  try {
    const captured =
      output == null ? screenshot : await device.media.artifact(output)
    saveRunFile(deps.runDir, candidate, captured)
  } catch (error: unknown) {
    if (isProgrammingError(error)) throw error
    const { message: why } = (error ?? {}) as { message?: unknown }
    kept = {
      candidateMissing: typeof why === 'string' ? why : String(error)
    }
  }

  // The key is pinned and its image was handed, so a missing baseline means
  // the reference never reached Mason: the runner's fault, not a new golden:
  if (data?.code === 'BASELINE_MISSING') {
    throw new HarnessError(
      `golden ${key} is pinned but Mason has no baseline for it`
    )
  }
  if (data == null || typeof data.matchPercentage !== 'number') {
    return {
      key,
      verdict: 'failed',
      maxDifferingPercent: max,
      ...kept,
      reason: message ?? 'the comparison gave no numbers'
    }
  }
  const differingPercent = 100 - data.matchPercentage
  const passed = data.code == null && differingPercent <= max
  return {
    key,
    verdict: passed ? 'passed' : 'failed',
    differingPercent,
    maxDifferingPercent: max,
    ...kept,
    ...(passed ? {} : { reason: data.code ?? message ?? 'the screen moved' })
  }
}

/** The AI layer: Mason's `assertWithAI`, judged on the device's node. */
async function compareAi(
  device: EdgeDevice,
  prompt: string,
  budgetUsd: number
): Promise<AiRecord> {
  const result = await device.assertWithAI({ assertion: prompt, budgetUsd })
  const answer = result.data as Partial<AICheckResult> | undefined
  if (
    answer?.verdict !== 'pass' &&
    answer?.verdict !== 'fail' &&
    answer?.verdict !== 'unsure'
  ) {
    throw new HarnessError(
      `assertWithAI gave no verdict: ${JSON.stringify(answer)}`
    )
  }
  const verdicts = {
    pass: 'passed',
    fail: 'failed',
    unsure: 'needs-review'
  } as const
  return {
    prompt,
    verdict: verdicts[answer.verdict],
    answer: answer.verdict,
    confidence: answer.confidence ?? 0,
    model: answer.model ?? '',
    observed: answer.observed ?? '',
    costUsd: answer.costUsd ?? 0
  }
}

/**
 * Makes `ctx.checkpoint`, TeamStation's layers in order for one role's device:
 * the invariants (no error text, the app in front, and on the first checkpoint
 * that the app talks to the stack), then `expect`, then the golden, then the
 * AI check. The first two stop the scenario; a golden or AI miss is recorded
 * and fails the run at its end. Each checkpoint saves a screenshot.
 */
export function makeCheckpoint(
  deps: CheckpointDeps
): (id: string, opts?: CheckpointOptions) => Promise<void> {
  return async (id, opts = {}) => {
    checkOptions(id, opts)
    if (deps.records.some(record => record.id === id)) {
      throw new HarnessError(`Checkpoint ${id} is used twice in this scenario`)
    }
    const role = opts.on ?? deps.defaultRole()
    const device = deps.device(role)
    const problems: string[] = []

    const hierarchy = await device.hierarchy()
    const foreground = await device.foregroundApp()
    const inFront = appInFront(hierarchy, foreground, deps.appId(role))
    if (!inFront) {
      problems.push(
        foreground == null
          ? 'the app is not in front'
          : `the app is not in front (${foreground} is)`
      )
    }
    for (const text of errorTexts(hierarchy)) {
      problems.push(`error text on screen: ${JSON.stringify(text)}`)
    }
    if (deps.records.length === 0) {
      const log = await deps.control.serverLog('caddy', deps.launchOffset)
      if (!pointedAt(log.text, deps.stackUrls)) {
        const hosts = deps.stackUrls.map(url => new URL(url).hostname)
        problems.push(
          `the app sent no request to the stack (${hosts.join(
            ', '
          )}) since launch`
        )
      }
    }
    const invariants = problems.length === 0 ? 'passed' : 'failed'

    // Another app's screen can show nothing this checkpoint expects:
    let expectVerdict: CheckpointRecord['layers']['expect'] = 'not-available'
    if (inFront) {
      const before = problems.length
      for (const { absent, ...given } of opts.expect ?? []) {
        const selector = { timeout: ELEMENT_TIMEOUT_MS, ...given }
        try {
          if (absent === true) await device.assertNotVisible(selector)
          else await device.assertVisible(selector)
        } catch (error: unknown) {
          // Only a step that ran and failed says the app is wrong; any other
          // error is the device's, the runner's or the harness's:
          if (!isStepFailure(error)) throw error
          problems.push(
            `${absent === true ? 'visible' : 'not visible'}: ${JSON.stringify(
              given
            )}`
          )
        }
      }
      expectVerdict = problems.length === before ? 'passed' : 'failed'
    }

    const screenshot = `${id}-${role}.png`
    const png = await device.screenshot()
    saveRunFile(deps.runDir, screenshot, png)

    const record: CheckpointRecord = {
      id,
      role,
      status: problems.length === 0 ? 'passed' : 'failed',
      layers: { invariants, expect: expectVerdict },
      problems,
      screenshot
    }
    deps.records.push(record)
    if (problems.length > 0) {
      throw new CheckpointFailure(`Checkpoint ${id}: ${problems.join('; ')}`)
    }

    if (opts.golden != null) {
      const { os, osMajor } = deps.deviceOs(role)
      const key = goldenKey(
        deps.specId,
        deps.scenario,
        id,
        deps.deviceClass(role),
        os,
        osMajor
      )
      try {
        record.layers.golden = await compareGolden(
          device,
          key,
          opts.golden,
          deps,
          png
        )
      } catch (error: unknown) {
        // Whatever stopped the golden, result.json names this checkpoint and
        // its key; a device fault or a bug there is the harness's:
        const reason = errorMessage(error)
        record.layers.golden = {
          key,
          verdict: 'failed',
          maxDifferingPercent:
            opts.golden.maxDifferingPercent ?? DEFAULT_MAX_DIFFERING_PERCENT,
          reason
        }
        record.status = 'failed'
        if (error instanceof BlockedError || error instanceof HarnessError) {
          throw error
        }
        throw new HarnessError(`Checkpoint ${id}, golden ${key}: ${reason}`)
      }
      if (record.layers.golden.verdict === 'failed') {
        problems.push(
          `golden ${key}: ${record.layers.golden.reason ?? 'mismatch'}`
        )
      }
    }
    if (opts.compare === 'ai' && opts.prompt != null) {
      try {
        record.layers.ai = await compareAi(
          device,
          opts.prompt,
          opts.budgetUsd ?? DEFAULT_AI_BUDGET_USD
        )
      } catch (error: unknown) {
        // As for the golden: the record says which checkpoint's check stopped:
        const reason = errorMessage(error)
        problems.push(`AI check stopped: ${reason}`)
        record.status = 'failed'
        if (error instanceof BlockedError || error instanceof HarnessError) {
          throw error
        }
        throw new HarnessError(`Checkpoint ${id}, AI check: ${reason}`)
      }
      if (record.layers.ai.verdict === 'failed') {
        problems.push(`AI check failed: ${record.layers.ai.observed}`)
      }
    }
    record.status = checkpointStatus(record)
  }
}

/** An error's message, whatever was thrown. */
function errorMessage(error: unknown): string {
  const { message } = (error ?? {}) as { message?: unknown }
  return typeof message === 'string' ? message : String(error)
}

/** A checkpoint's verdict from its layers: failed, then unbaselined, then needs-review. */
export function checkpointStatus(
  record: CheckpointRecord
): CheckpointRecord['status'] {
  const { golden, ai } = record.layers
  if (record.problems.length > 0) return 'failed'
  if (golden?.verdict === 'unbaselined') return 'unbaselined'
  if (ai?.verdict === 'needs-review') return 'needs-review'
  return 'passed'
}
