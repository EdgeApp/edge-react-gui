/**
 * The device the harness and rigs drive. The runner turns Mason's device API
 * into one of these. Tests and rigs call Mason's commands with Mason's
 * fields, but never see Mason's client, a lease or a device id.
 *
 * Its command parameter types are copied from `@edge.app/mason-types/testing`
 * (`types/mason/testing/commands.ts` and `types.ts`) at Mason
 * `paul/masonHubJ3` 8d016a84, and the reads' answers from that commit's
 * `engine/docs/daemon/rest.md`. Once `@edge.app/mason-types` 2.0.0 is on npm,
 * the copied block below becomes an import of it, and no caller changes.
 */

// ---------------------------------------------------------------------------
// Copied from Mason 8d016a84 types/mason/testing/types.ts

/** An element selector, as in a flow file (`tapOn: {id: 'x', index: 1}`). */
export interface Selector {
  text?: string
  id?: string
  width?: number
  height?: number
  tolerance?: number
  enabled?: boolean
  selected?: boolean
  checked?: boolean
  focused?: boolean
  index?: string | number
  traits?: string
  css?: string
  placeholder?: string
  role?: string
  textContains?: string
  href?: string
  alt?: string
  title?: string
  name?: string
  testId?: string
  textRegex?: string
  nth?: number
  childOf?: Selector
  below?: Selector
  above?: Selector
  leftOf?: Selector
  rightOf?: Selector
  containsChild?: Selector
  containsDescendants?: Selector[]
  insideOf?: Selector
  point?: string
  optional?: boolean
  [key: string]: unknown
}

/**
 * The AI checks' stopping points (`assertWithAI`, `assertNoDefectsWithAI`).
 * Jev passes at a noul of `jevPass` or more (default 0.7) and fails at
 * `jevFail` or less (default 0.3); each Claude model stops on a pass or fail
 * with at least its confidence (default 0.7). A value above 1 never stops.
 */
export interface AIThresholds {
  jevPass?: number
  jevFail?: number
  haiku?: number
  sonnet?: number
  opus?: number
}

/** Failure classes. Each maps to one CLI exit code and one HTTP status. */
export type ErrorCode =
  | 'COMMAND_FAILED'
  | 'USAGE'
  | 'DAEMON_UNAVAILABLE'
  | 'DEVICE_ERROR'
  | 'BUSY'
  | 'DEVICE_EXTERNAL'
  | 'DEVICE_IN_USE'
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_NOT_ATTACHED'
  | 'INTERRUPTED'
  | 'INTERNAL'
  | 'FORBIDDEN'
  | 'PEER_UNAVAILABLE'
  | 'HUB_RUNNING'
  | 'HUB_NAME_TAKEN'
  | 'HUB_VERSION'
  | 'LEASE_REQUIRED'
  | 'LEASE_EXPIRED'
  | 'LEASE_NOT_STARTED'
  | 'CAPTURE_UNAVAILABLE'
  | 'UNSUPPORTED'

export interface HierarchyNode {
  type?: string
  id?: string
  text?: string
  bounds?: { x: number; y: number; width: number; height: number }
  /** Only present when notable: enabled false, checked for checkables, selected/focused true. */
  enabled?: boolean
  checked?: boolean
  selected?: boolean
  focused?: boolean
  children?: HierarchyNode[]
}

/** One stage an AI check asked, in order. */
export interface AIEscalation {
  /** `jev-1.14.0`, `claude-haiku-5-5`, `claude-sonnet-5-5` or `claude-opus-5-5`. */
  model: string
  verdict?: 'pass' | 'fail' | 'unsure'
  /** Jev's noul, or the model's confidence. */
  confidence?: number
  costUsd: number
  /** Why the stage did not answer or did not stop: `no-key`, `budget`, `error`, … */
  reason?: string
  /** The stage's error, when it failed (never a key). */
  error?: string
}

/**
 * What `assertWithAI` and `assertNoDefectsWithAI` answer, in the step's
 * `data`. Every verdict is a successful step: the caller decides what a
 * `fail` or an `unsure` means.
 */
export interface AICheckResult {
  verdict: 'pass' | 'fail' | 'unsure'
  confidence: number
  /** The model that answered (empty when none did). */
  model: string
  escalations: AIEscalation[]
  /** What the answering model saw on the screen. */
  observed: string
  costUsd: number
}

// ---------------------------------------------------------------------------
// Copied from Mason 8d016a84 types/mason/testing/commands.ts: the commands
// the harness and rigs use

/** Taps on an element. */
export interface TapOnParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  /** Primary selectors */
  text?: string
  /** Resource ID or accessibility ID */
  id?: string
  /** Size matching */
  width?: number
  height?: number
  tolerance?: number
  /** State filters */
  enabled?: boolean
  selected?: boolean
  checked?: boolean
  focused?: boolean
  /** Index for multiple matches (string for variable support) */
  index?: string
  /** Traits (comma-separated string, e.g., "button,heading") */
  traits?: string
  /** CSS selector for web views */
  css?: string
  /** Web-specific selectors */
  placeholder?: string
  /** Match by ARIA role (button, link, tab, etc.) */
  role?: string
  /** Partial text match (contains) */
  textContains?: string
  /** Match links by href attribute */
  href?: string
  /** Match by alt attribute (images) */
  alt?: string
  /** Match by title attribute (tooltips) */
  title?: string
  /** Match by form field name attribute */
  name?: string
  /** Match by data-testid attribute */
  testId?: string
  /** Match text by regex pattern */
  textRegex?: string
  /** Pick Nth match (0-based) when multiple elements match */
  nth?: number
  /** Relative selectors */
  childOf?: Selector
  below?: Selector
  above?: Selector
  leftOf?: Selector
  rightOf?: Selector
  containsChild?: Selector
  containsDescendants?: Selector[]
  /** Visual containment (center point inside anchor bounds) */
  insideOf?: Selector
  retryTapIfNoChange?: boolean
  waitUntilVisible?: boolean
  /** Tap point "x%, y%" */
  point?: string
  /** Swipe start "x%, y%" */
  start?: string
  /** Swipe end "x%, y%" */
  end?: string
  /** Tap repeat count */
  repeat?: number
  /** Delay between repeats (ms) */
  delay?: number
  /** Wait for UI settle (ms) */
  waitToSettleTimeoutMs?: number
  longPress?: boolean
  duration?: number
}

/** Inputs text. */
export interface InputTextParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  text?: string
  /** If true, simulate real key presses (Android native only) */
  keyPress?: boolean
  /** Resource ID or accessibility ID */
  id?: string
  /** Size matching */
  width?: number
  height?: number
  tolerance?: number
  /** State filters */
  enabled?: boolean
  selected?: boolean
  checked?: boolean
  focused?: boolean
  /** Index for multiple matches (string for variable support) */
  index?: string
  /** Traits (comma-separated string, e.g., "button,heading") */
  traits?: string
  /** CSS selector for web views */
  css?: string
  /** Web-specific selectors */
  placeholder?: string
  /** Match by ARIA role (button, link, tab, etc.) */
  role?: string
  /** Partial text match (contains) */
  textContains?: string
  /** Match links by href attribute */
  href?: string
  /** Match by alt attribute (images) */
  alt?: string
  /** Match by title attribute (tooltips) */
  title?: string
  /** Match by form field name attribute */
  name?: string
  /** Match by data-testid attribute */
  testId?: string
  /** Match text by regex pattern */
  textRegex?: string
  /** Pick Nth match (0-based) when multiple elements match */
  nth?: number
  /** Relative selectors */
  childOf?: Selector
  below?: Selector
  above?: Selector
  leftOf?: Selector
  rightOf?: Selector
  containsChild?: Selector
  containsDescendants?: Selector[]
  /** Visual containment (center point inside anchor bounds) */
  insideOf?: Selector
  retryTapIfNoChange?: boolean
  waitUntilVisible?: boolean
  /** Tap point "x%, y%" */
  point?: string
  /** Swipe start "x%, y%" */
  start?: string
  /** Swipe end "x%, y%" */
  end?: string
  /** Tap repeat count */
  repeat?: number
  /** Delay between repeats (ms) */
  delay?: number
  /** Wait for UI settle (ms) */
  waitToSettleTimeoutMs?: number
}

/** Presses a key. Native iOS supports LOCK and UNLOCK to set and verify screen lock state; UNLOCK does not bypass a passcode. On iOS (WebDriverAgent) up, down, left, right (or dpad_up, …) and escape (or esc) are hardware keys sent with XCUITest's typeKey, which needs iOS or iPadOS 17: an older device answers UNSUPPORTED for them. tab, enter, delete and space are typed into the focused field. */
export interface PressKeyParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  /** The key; escape (or esc) works on Android too (KEYCODE_ESCAPE), as in the browser and on the computer device, and on iOS with up, down, left and right (typeKey, iOS 17 or later) */
  key?: string
}

export interface SwipeParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  /** UP, DOWN, LEFT, RIGHT */
  direction?: string
  /** "x%, y%" */
  start?: string
  /** "x%, y%" */
  end?: string
  /** Absolute X start */
  startX?: number
  /** Absolute Y start */
  startY?: number
  /** Absolute X end */
  endX?: number
  /** Absolute Y end */
  endY?: number
  /** Duration in ms */
  duration?: number
  /** Speed 0-100 */
  speed?: number
  /** Fraction of screen (0-1) for direction swipes; 0 = default */
  distance?: number
  waitToSettleTimeoutMs?: number
}

/** Scrolls the screen. */
export interface ScrollParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  direction?: string
  /** Engine selects the scroll backend on Android. "" (default) and "adb" → adb input swipe (matches upstream Maestro). "agent" → driver's existing on-device gesture path (UIA2 server /appium/gestures/scroll for the uiautomator2 driver, RPC MotionEvent injection for the devicelab driver). Ignored on iOS/web. */
  engine?: string
}

/** Scrolls until element is visible. */
export interface ScrollUntilVisibleParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  element?: Selector
  /** From restricts the scroll gesture to one container, for a screen with an inner list or a horizontal carousel that a full-width swipe would miss. Empty means scroll the screen, which is the usual case. */
  from?: Selector
  direction?: string
  /** Legacy: max scroll attempts */
  maxScrolls?: number
  speed?: number
  visibilityPercentage?: number
  centerElement?: boolean
  waitToSettleTimeoutMs?: number
  /** Engine selects the scroll backend. See ScrollStep.Engine. */
  engine?: string
}

/** Asserts element is visible. */
export interface AssertVisibleParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  /** Primary selectors */
  text?: string
  /** Resource ID or accessibility ID */
  id?: string
  /** Size matching */
  width?: number
  height?: number
  tolerance?: number
  /** State filters */
  enabled?: boolean
  selected?: boolean
  checked?: boolean
  focused?: boolean
  /** Index for multiple matches (string for variable support) */
  index?: string
  /** Traits (comma-separated string, e.g., "button,heading") */
  traits?: string
  /** CSS selector for web views */
  css?: string
  /** Web-specific selectors */
  placeholder?: string
  /** Match by ARIA role (button, link, tab, etc.) */
  role?: string
  /** Partial text match (contains) */
  textContains?: string
  /** Match links by href attribute */
  href?: string
  /** Match by alt attribute (images) */
  alt?: string
  /** Match by title attribute (tooltips) */
  title?: string
  /** Match by form field name attribute */
  name?: string
  /** Match by data-testid attribute */
  testId?: string
  /** Match text by regex pattern */
  textRegex?: string
  /** Pick Nth match (0-based) when multiple elements match */
  nth?: number
  /** Relative selectors */
  childOf?: Selector
  below?: Selector
  above?: Selector
  leftOf?: Selector
  rightOf?: Selector
  containsChild?: Selector
  containsDescendants?: Selector[]
  /** Visual containment (center point inside anchor bounds) */
  insideOf?: Selector
  retryTapIfNoChange?: boolean
  waitUntilVisible?: boolean
  /** Tap point "x%, y%" */
  point?: string
  /** Swipe start "x%, y%" */
  start?: string
  /** Swipe end "x%, y%" */
  end?: string
  /** Tap repeat count */
  repeat?: number
  /** Delay between repeats (ms) */
  delay?: number
  /** Wait for UI settle (ms) */
  waitToSettleTimeoutMs?: number
  /** Count asserts that the selector matches exactly N visible elements (Maestro #1363). A string so flows can write `count: ${N}`; empty means the ordinary at-least-one assertion. */
  count?: string
}

/** Asserts element is not visible. */
export interface AssertNotVisibleParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  /** Primary selectors */
  text?: string
  /** Resource ID or accessibility ID */
  id?: string
  /** Size matching */
  width?: number
  height?: number
  tolerance?: number
  /** State filters */
  enabled?: boolean
  selected?: boolean
  checked?: boolean
  focused?: boolean
  /** Index for multiple matches (string for variable support) */
  index?: string
  /** Traits (comma-separated string, e.g., "button,heading") */
  traits?: string
  /** CSS selector for web views */
  css?: string
  /** Web-specific selectors */
  placeholder?: string
  /** Match by ARIA role (button, link, tab, etc.) */
  role?: string
  /** Partial text match (contains) */
  textContains?: string
  /** Match links by href attribute */
  href?: string
  /** Match by alt attribute (images) */
  alt?: string
  /** Match by title attribute (tooltips) */
  title?: string
  /** Match by form field name attribute */
  name?: string
  /** Match by data-testid attribute */
  testId?: string
  /** Match text by regex pattern */
  textRegex?: string
  /** Pick Nth match (0-based) when multiple elements match */
  nth?: number
  /** Relative selectors */
  childOf?: Selector
  below?: Selector
  above?: Selector
  leftOf?: Selector
  rightOf?: Selector
  containsChild?: Selector
  containsDescendants?: Selector[]
  /** Visual containment (center point inside anchor bounds) */
  insideOf?: Selector
  retryTapIfNoChange?: boolean
  waitUntilVisible?: boolean
  /** Tap point "x%, y%" */
  point?: string
  /** Swipe start "x%, y%" */
  start?: string
  /** Swipe end "x%, y%" */
  end?: string
  /** Tap repeat count */
  repeat?: number
  /** Delay between repeats (ms) */
  delay?: number
  /** Wait for UI settle (ms) */
  waitToSettleTimeoutMs?: number
}

/** Compares a screenshot with a reference image. */
export interface AssertScreenshotParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  path?: string
  cropOn?: Selector
  thresholdPercentage?: unknown
  /** Mask lists elements whose bounds are left out of the comparison on both images. It cannot be combined with cropOn. */
  mask?: Selector[]
  /** RequireBaseline fails with BASELINE_MISSING when the reference does not exist, instead of creating it from this capture. With --update-screenshots the missing reference is written. */
  requireBaseline?: boolean
  /** CaptureOut is where the settled frame is always written, whether the comparison passes, fails or has no baseline. It may not name the reference or its diff. */
  captureOut?: string
}

/** Judges the screenshot against a plain-words assertion: Jev, then Claude Haiku, Sonnet and Opus, until one answers with confidence. pass, fail and unsure are all a successful step, with {verdict, confidence, model, escalations, observed, costUsd} as its data. */
export interface AssertWithAIParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  /** The most the check may spend, in US dollars: the waterfall stops before a call that would pass it and answers unsure (0 = no limit of the caller's own; a daemon spending its own keys caps it at its maxBudgetUsdPerCall). */
  budgetUsd?: number
  /** Stopping points: jevPass (default 0.7), jevFail (0.3), haiku, sonnet and opus (0.7 each); a value above 1 never stops there. */
  thresholds?: AIThresholds
  assertion?: string
}

/** Starts recording the screen into the session's recordings/<name>.mp4 on the device's host, path naming the file (its directory is dropped). Android and physical iPhones record their screen capture; the browser records its screencast, encoded with FFmpeg. Its data is the file's path relative to the report. */
export interface StartRecordingParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  path?: string
}

/** Stops the running recording and saves it; path is ignored. Its data is the file's path relative to the report; on the browser it is {path, durationMs, frames}. */
export interface StopRecordingParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  path?: string
}

/** Waits for animations. */
export interface WaitForAnimationToEndParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
}

/** Presses back. */
export interface BackParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
}

/** Opens a URL. */
export interface OpenLinkParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  link?: string
  autoVerify?: boolean
  browser?: boolean
}

/** Launches an app. */
export interface LaunchAppParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  appId?: string
  clearState?: boolean
  clearKeychain?: boolean
  stopApp?: boolean
  /** Appium only: create fresh session */
  newSession?: boolean
  permissions?: Record<string, string>
  /** Launch arguments (-key value pairs) */
  arguments?: unknown
  /** Launch environment variables */
  environment?: Record<string, string>
}

/** Kills an app. */
export interface KillAppParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  appId?: string
}

/** Clears the app's data: pm clear on Android, an uninstall and reinstall on iOS. A simulator reinstalls the app it has installed; a physical iPhone or iPad reinstalls the attach's app file, else the build installApp (url and appId) last installed on it, which the device's own hub keeps. With neither it fails, naming installApp. */
export interface ClearStateParams {
  optional?: boolean
  label?: string
  timeout?: number
  /** Platform restricts this step to a single platform; when set and it doesn't match the running driver, the step is skipped (Maestro #1353). */
  platform?: string
  appId?: string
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
