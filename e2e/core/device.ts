/**
 * The device the harness and rigs drive. The runner turns Mason's device API
 * into one of these. Tests and rigs call Mason's commands with Mason's
 * fields, but never see Mason's client, a lease or a device id.
 *
 * Its command parameter types, selectors and the reads' answers are Mason's,
 * from `@edge.app/mason-types/testing`.
 */

import type {
  AICheckResult,
  AIEscalation,
  AIThresholds,
  AssertNotVisibleParams,
  AssertScreenshotParams,
  AssertVisibleParams,
  AssertWithAIParams,
  BackParams,
  ClearStateParams,
  ErrorCode,
  HierarchyNode,
  InputTextParams,
  KillAppParams,
  LaunchAppParams,
  OpenLinkParams,
  PressKeyParams,
  ScrollParams,
  ScrollUntilVisibleParams,
  Selector,
  StartRecordingParams,
  StopRecordingParams,
  SwipeParams,
  TapOnParams,
  WaitForAnimationToEndParams
} from '@edge.app/mason-types/testing'

export type {
  AICheckResult,
  AIEscalation,
  AIThresholds,
  AssertNotVisibleParams,
  AssertScreenshotParams,
  AssertVisibleParams,
  AssertWithAIParams,
  BackParams,
  ClearStateParams,
  ErrorCode,
  HierarchyNode,
  InputTextParams,
  KillAppParams,
  LaunchAppParams,
  OpenLinkParams,
  PressKeyParams,
  ScrollParams,
  ScrollUntilVisibleParams,
  Selector,
  StartRecordingParams,
  StopRecordingParams,
  SwipeParams,
  TapOnParams,
  WaitForAnimationToEndParams
}

// ---------------------------------------------------------------------------
// Edge's own: the answers and the device

/**
 * How long a step waits for its element unless it says otherwise: a rig's
 * tap or assert, and a checkpoint's `expect`. An iPhone's deep hierarchy
 * snapshot takes seconds, so nothing waits less than this.
 */
export const ELEMENT_TIMEOUT_MS = 15000

/**
 * What finds one element, as the taps and asserts take it and a screenshot
 * mask lists it: the selector fields Edge's tests use.
 */
export type ElementSelector = Pick<
  TapOnParams,
  | 'text'
  | 'id'
  | 'textContains'
  | 'textRegex'
  | 'index'
  | 'enabled'
  | 'childOf'
  | 'below'
  | 'above'
  | 'leftOf'
  | 'rightOf'
  | 'containsChild'
  | 'optional'
  | 'timeout'
  | 'label'
>

/**
 * `assertScreenshot`'s `data` with `requireBaseline` or `captureOut`
 * (rest.md, Screenshot comparison), passing or failing. `code` is absent
 * after a comparison, and names what stopped one: `BASELINE_MISSING`,
 * `SIZE_MISMATCH`.
 */
export interface ScreenshotCompareData {
  code?: string
  matchPercentage: number
  differingPixels: number
  totalPixels: number
  diffPath?: string
  capturePath?: string
}

/** What a command answers: its step result's fields the harness reads. */
export interface CommandResult {
  /** The command's output: the recording's path, an AI check's verdict, … */
  data?: unknown
  message?: string
  /**
   * The files the step's output fields wrote (a `captureOut`, say), as paths
   * `GET …/artifacts/{path}` serves: `outputs/<…>`, relative to the report.
   */
  outputs?: string[]
}

/** A recording or output file the device wrote, and its live screen. */
export interface MediaClient {
  /** A file under the attached session's report directory, by its path there. */
  artifact: (path: string) => Promise<Uint8Array>
  /** The live screen as fragmented MP4, read for `seconds`. */
  stream: (opts: { seconds: number; fps?: number }) => Promise<Uint8Array>
}

type Command<P> = (params: P) => Promise<CommandResult>

/**
 * One attached device. Each command posts Mason's command of that name with
 * these fields; the reads are Mason's screenshot, hierarchy and state routes.
 */
export interface EdgeDevice {
  tapOn: Command<TapOnParams>
  inputText: Command<InputTextParams>
  pressKey: Command<PressKeyParams>
  swipe: Command<SwipeParams>
  scroll: Command<ScrollParams>
  scrollUntilVisible: Command<ScrollUntilVisibleParams>
  assertVisible: Command<AssertVisibleParams>
  assertNotVisible: Command<AssertNotVisibleParams>
  /** `path` names a local reference image; the runner's adapter uploads it. */
  assertScreenshot: Command<AssertScreenshotParams>
  assertWithAI: Command<AssertWithAIParams>
  startRecording: Command<StartRecordingParams>
  stopRecording: Command<StopRecordingParams>
  waitForAnimationToEnd: Command<WaitForAnimationToEndParams>
  back: Command<BackParams>
  openLink: Command<OpenLinkParams>
  launchApp: Command<LaunchAppParams>
  killApp: Command<KillAppParams>
  /**
   * Erases the app's data, saved stack included. The runner calls it before
   * the stack link; a spec calls it only through `launchOffStack`
   * (`rigs/launch.ts`), to check the app off a stack.
   */
  clearState: Command<ClearStateParams>
  /** A PNG of the screen. */
  screenshot: () => Promise<Uint8Array>
  hierarchy: () => Promise<HierarchyNode>
  /** The app id in front, or undefined when the device could not tell in time. */
  foregroundApp: () => Promise<string | undefined>
  media: MediaClient
}

/**
 * Mason refused or failed a call: `code` is its error code. A step that ran
 * and failed is `COMMAND_FAILED`, and `data` is that step's own output when it
 * has one (a screenshot comparison's numbers), and `outputs` the files it
 * wrote. The harness counts `COMMAND_FAILED` as the app's failure and any
 * other code as the device's or the runner's, a harness error. The runner may
 * throw its own class of this name; the harness matches by name.
 */
export class DeviceError extends Error {
  code: ErrorCode | string
  data?: unknown
  outputs?: string[]

  constructor(
    code: ErrorCode | string,
    message?: string,
    data?: unknown,
    outputs?: string[]
  ) {
    super(message ?? code)
    this.name = 'DeviceError'
    this.code = code
    this.data = data
    this.outputs = outputs
  }
}

/**
 * A step that ran and failed: the app's failure, and the only device error
 * that is. By name and code, since the runner may throw its own class.
 */
export function isStepFailure(error: unknown): boolean {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown }
  return name === 'DeviceError' && code === 'COMMAND_FAILED'
}

/** Every text an element or its descendants show, depth first. */
export function hierarchyTexts(node: HierarchyNode): string[] {
  const out: string[] = []
  const walk = (n: HierarchyNode): void => {
    if (n.text != null && n.text !== '') out.push(n.text)
    for (const child of n.children ?? []) walk(child)
  }
  walk(node)
  return out
}

/** The first element showing exactly this text, or with this id. */
export function findInHierarchy(
  node: HierarchyNode,
  selector: ElementSelector
): HierarchyNode | undefined {
  const matches = (n: HierarchyNode): boolean =>
    (selector.text != null && n.text === selector.text) ||
    (selector.id != null && n.id === selector.id)
  if (matches(node)) return node
  for (const child of node.children ?? []) {
    const found = findInHierarchy(child, selector)
    if (found != null) return found
  }
}
