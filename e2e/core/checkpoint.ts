import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { ASKED_AGAIN, assertGone } from './assertGone'
import type { CheckpointOptions, GoldenOptions } from './context'
import type { ControlClient } from './control'
import {
  type AICheckResult,
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  type HierarchyNode,
  isCommandFailure
} from './device'
import type { DeviceClass, Platform } from './e2eSpec'
import {
  DEFAULT_MAX_DIFFERING_PERCENT,
  goldenKey,
  MAX_DIFFERING_PERCENT_LIMIT,
  otherDevicePins,
  readGoldenSuite,
  readPin
} from './goldens'
import { colourSpaceOf, inSrgb } from './imageColour'
import {
  type Box,
  compareImages,
  decodePng,
  encodePng,
  hasArea,
  type Image,
  keptPixels,
  type Region,
  statusBarBox
} from './imageMask'
import {
  appInFront,
  dropdownMessages,
  errorTexts,
  expectedErrorProblems,
  pointedAt
} from './invariants'
import {
  type AiRecord,
  BlockedError,
  CheckpointFailure,
  type CheckpointRecord,
  type GoldenRecord,
  HarnessError,
  saveRunFile
} from './result'

/** An AI check spends at most this, in US dollars, unless the checkpoint says otherwise. */
export const DEFAULT_AI_BUDGET_USD = 0.25

export interface CheckpointDeps {
  device: (role: string) => EdgeDevice
  deviceClass: (role: string) => DeviceClass
  /**
   * The role's model, OS and OS major, from the handoff; the golden key names
   * them.
   */
  deviceSpec: (role: string) => {
    model: string
    os: Platform
    osMajor: number
  }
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
  log: (line: string) => void
}

/** The checkpoint's options, refused when they could never be judged. */
function checkOptions(id: string, opts: CheckpointOptions): void {
  if (!/^[\w-]+$/.test(id)) {
    throw new HarnessError(
      `Checkpoint id ${JSON.stringify(id)} must be letters, digits, _ or -`
    )
  }
  if (
    opts.screenshot === false &&
    (opts.golden != null || opts.compare != null)
  ) {
    throw new HarnessError(
      `Checkpoint ${id}: a golden or an AI check needs a screenshot`
    )
  }
  if (opts.compare === 'ai' && (opts.prompt ?? '').trim() === '') {
    throw new HarnessError(`Checkpoint ${id}: compare 'ai' needs a prompt`)
  }
  if (opts.expectError != null && opts.allowError != null) {
    throw new HarnessError(
      `Checkpoint ${id}: an error is expected or allowed, not both`
    )
  }
  for (const name of ['expectError', 'allowError'] as const) {
    const error = opts[name]
    if (error == null) continue
    if (opts.systemScreen === true) {
      throw new HarnessError(
        `Checkpoint ${id}: a system screen looks for no error`
      )
    }
    if (error.trim() === '') {
      throw new HarnessError(`Checkpoint ${id}: ${name} names no error`)
    }
  }
  // An optional step never fails, so an optional expectation proves nothing:
  if ((opts.expect ?? []).some(entry => entry.optional === true)) {
    throw new HarnessError(`Checkpoint ${id}: an expect entry is optional`)
  }
  const { regions = [], pointRegions = [] } = opts.golden ?? {}
  for (const region of [...regions, ...pointRegions]) {
    const box = 'include' in region ? region.include : region.exclude
    if (box == null || !hasArea(box)) {
      throw new HarnessError(
        `Checkpoint ${id}: a golden region ${JSON.stringify(
          region
        )} has no area`
      )
    }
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
 * The other devices' goldens for a checkpoint this one has no pin for, each
 * with the image the runner handed: what the agent judging the run compares
 * the candidate with. None means that no device has a golden for it.
 */
function referencesFor(
  key: string,
  deps: CheckpointDeps
): NonNullable<GoldenRecord['references']> {
  const { e2eDir, goldensDir, runDir } = deps
  const references = otherDevicePins(
    e2eDir,
    readGoldenSuite(e2eDir).directory,
    key
  ).map(pin => {
    const image =
      goldensDir == null ? undefined : join(goldensDir, `${pin}.png`)
    return image == null || !existsSync(image)
      ? { key: pin }
      : { key: pin, image: relative(runDir, image) }
  })
  // The runner fetches one of them to compare with (its log says why when it
  // got none), so the others' keys would only name images that are not there:
  const handed = references.filter(({ image }) => image != null)
  return handed.length > 0 ? handed : references
}

/** Turns a box in the hierarchy's points into one in an image's pixels. */
function pointScale(
  root: HierarchyNode,
  width: number,
  height: number
): (box: Box) => Box {
  const screen = root.bounds ?? hierarchyExtent(root)
  const scaleX = screen.width > 0 ? width / screen.width : 1
  const scaleY = screen.height > 0 ? height / screen.height : 1
  return box => ({
    x: (box.x - screen.x) * scaleX,
    y: (box.y - screen.y) * scaleY,
    width: box.width * scaleX,
    height: box.height * scaleY
  })
}

/**
 * The pixels a golden compares on an image of this size: its regions, less
 * the status bar, less each `mask` element's box from the hierarchy. The
 * `pointRegions` and the mask's boxes are in the screen's points, scaled to
 * the image's pixels.
 */
async function goldenRegions(
  device: EdgeDevice,
  golden: GoldenOptions,
  os: Platform,
  width: number,
  height: number
): Promise<Region[] | string> {
  const regions: Region[] = [
    ...(golden.regions ?? []),
    { exclude: statusBarBox(os, width, height) }
  ]
  const { mask = [], pointRegions = [] } = golden
  if (mask.length === 0 && pointRegions.length === 0) return regions
  const root = await device.hierarchy()
  const toPixels = pointScale(root, width, height)
  for (const region of pointRegions) {
    regions.push(
      'include' in region
        ? { include: toPixels(region.include) }
        : { exclude: toPixels(region.exclude) }
    )
  }
  for (const selector of mask) {
    const bounds = findInHierarchy(root, selector)?.bounds
    // As Mason refuses it: a mask element that is not on screen fails the
    // golden, since what it would hide is then unknown:
    if (bounds == null) {
      return `mask element ${JSON.stringify(selector)} not found`
    }
    regions.push({ exclude: toPixels(bounds) })
  }
  return regions
}

/** The box every node of a hierarchy with no root bounds fits in. */
function hierarchyExtent(root: HierarchyNode): Box {
  let width = 0
  let height = 0
  const walk = (node: HierarchyNode): void => {
    if (node.bounds != null) {
      width = Math.max(width, node.bounds.x + node.bounds.width)
      height = Math.max(height, node.bounds.y + node.bounds.height)
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(root)
  return { x: 0, y: 0, width, height }
}

/**
 * The golden layer: the checkpoint's screenshot against the pinned image,
 * both in sRGB and masked alike, compared pixel by pixel here until Mason's
 * `assertScreenshot` takes region masks (EdgeApp/mason#45). The screenshot
 * is kept as the candidate an accept takes; the masked capture with its
 * differing pixels marked is kept beside it. Only a key with no pin is
 * unbaselined, and then the other devices' goldens are named.
 */
async function compareGolden(
  device: EdgeDevice,
  key: string,
  golden: GoldenOptions,
  os: Platform,
  deps: CheckpointDeps,
  screenshot: Uint8Array,
  capture: Image
): Promise<GoldenRecord> {
  const max = golden.maxDifferingPercent ?? DEFAULT_MAX_DIFFERING_PERCENT
  const candidate = join('goldens', `${key}.png`)
  saveRunFile(deps.runDir, candidate, screenshot)
  const unknownColours = (error: unknown): BlockedError =>
    new BlockedError(
      `golden ${key}: comparing the screenshot: ${errorMessage(error)}`
    )
  const reference = pinnedImage(key, deps)
  if (reference == null) {
    // An accept would pin it, and every later run on this phone would then
    // stop on the pin:
    try {
      colourSpaceOf(screenshot)
    } catch (error: unknown) {
      throw unknownColours(error)
    }
    return {
      key,
      verdict: 'unbaselined',
      maxDifferingPercent: max,
      candidate,
      references: referencesFor(key, deps)
    }
  }

  let pinned: Image
  try {
    pinned = inSrgb(readFileSync(reference))
  } catch (error: unknown) {
    throw new HarnessError(
      `golden ${key}: decoding the pinned image: ${errorMessage(error)}`
    )
  }
  const failed = (reason: string): GoldenRecord => ({
    key,
    verdict: 'failed',
    maxDifferingPercent: max,
    candidate,
    reason
  })
  if (pinned.width !== capture.width || pinned.height !== capture.height) {
    return failed(
      `the screenshot is ${capture.width}x${capture.height}, the golden ${pinned.width}x${pinned.height}`
    )
  }
  const regions = await goldenRegions(
    device,
    golden,
    os,
    capture.width,
    capture.height
  )
  if (typeof regions === 'string') return failed(regions)

  let colours: Image
  try {
    colours = inSrgb(screenshot, capture)
  } catch (error: unknown) {
    throw unknownColours(error)
  }
  const kept = keptPixels(capture.width, capture.height, regions)
  const compared = compareImages(pinned, colours, kept)
  // A golden that compares nothing would pass whatever the screen showed:
  if (compared.keptPixels === 0) {
    return failed('the masks leave no pixel to compare')
  }
  const diff = join('goldens', `${key}-diff.png`)
  saveRunFile(deps.runDir, diff, encodePng(compared.diff))
  const passed = compared.differingPercent <= max
  return {
    key,
    verdict: passed ? 'passed' : 'failed',
    differingPercent: compared.differingPercent,
    differingPixels: compared.differingPixels,
    keptPixels: compared.keptPixels,
    maxDifferingPercent: max,
    candidate,
    diff,
    ...(passed
      ? {}
      : {
          reason: `${compared.differingPixels} of ${compared.keptPixels} compared pixels differ`
        })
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
 * the invariants (no error text and the app in front, both unless the
 * checkpoint is of a system screen, and on the first checkpoint that the app
 * talks to the stack), then `expect`, then the golden, then the AI check. The first two
 * stop the scenario; a golden or AI miss is recorded and fails the run at its
 * end. Each checkpoint saves a screenshot, unless it says `screenshot: false`.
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
    if (!inFront && opts.systemScreen !== true) {
      problems.push(
        foreground == null
          ? 'the app is not in front'
          : `the app is not in front (${foreground} is)`
      )
    }
    if (opts.expectError != null) {
      problems.push(...expectedErrorProblems(hierarchy, opts.expectError))
    } else if (
      opts.allowError != null &&
      dropdownMessages(hierarchy).length > 0
    ) {
      problems.push(...expectedErrorProblems(hierarchy, opts.allowError))
    } else if (opts.systemScreen !== true) {
      // A system screen lists every app's notifications, and the error texts
      // are Edge's own, so there `expect` alone pins the screen:
      for (const text of errorTexts(hierarchy)) {
        problems.push(`error text on screen: ${JSON.stringify(text)}`)
      }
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

    // Another app's screen can show nothing an app checkpoint expects; a
    // system-screen checkpoint runs `expect` with another app in front:
    const checkExpect = inFront || opts.systemScreen === true
    let expectVerdict: CheckpointRecord['layers']['expect'] = 'not-available'
    if (checkExpect) {
      const before = problems.length
      for (const { absent, ...given } of opts.expect ?? []) {
        const selector = { timeout: ELEMENT_TIMEOUT_MS, ...given }
        try {
          if (absent !== true) await device.assertVisible(selector)
          else if (await assertGone(device, selector)) deps.log(ASKED_AGAIN)
        } catch (error: unknown) {
          // Only a step that ran and failed says the app is wrong; any other
          // error is the device's, the runner's or the harness's:
          if (!isCommandFailure(error)) throw error
          problems.push(
            `${absent === true ? 'visible' : 'not visible'}: ${JSON.stringify(
              given
            )}`
          )
        }
      }
      expectVerdict = problems.length === before ? 'passed' : 'failed'
    }

    // None at all with `screenshot: false`, whose screen shows what no run
    // file may hold:
    const screenshot =
      opts.screenshot === false ? undefined : `${id}-${role}.png`
    const png = screenshot == null ? undefined : await device.screenshot()
    if (screenshot != null && png != null)
      saveRunFile(deps.runDir, screenshot, png)

    const record: CheckpointRecord = {
      id,
      role,
      status: problems.length === 0 ? 'passed' : 'failed',
      layers: { invariants, expect: expectVerdict },
      problems,
      ...(screenshot == null ? {} : { screenshot })
    }
    deps.records.push(record)
    if (problems.length > 0) {
      throw new CheckpointFailure(`Checkpoint ${id}: ${problems.join('; ')}`)
    }

    if (opts.golden != null && png != null) {
      const { model, os, osMajor } = deps.deviceSpec(role)
      let capture: Image
      try {
        capture = decodePng(png)
      } catch (error: unknown) {
        problems.push(
          `golden: decoding the screenshot, whose size its key names: ${errorMessage(
            error
          )}`
        )
        record.status = 'failed'
        throw new BlockedError(`Checkpoint ${id}: ${problems.join('; ')}`)
      }
      const key = goldenKey(deps.specId, deps.scenario, id, {
        deviceClass: deps.deviceClass(role),
        model,
        width: capture.width,
        height: capture.height,
        os,
        osMajor
      })
      try {
        record.layers.golden = await compareGolden(
          device,
          key,
          opts.golden,
          os,
          deps,
          png,
          capture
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
