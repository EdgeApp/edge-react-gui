/**
 * The device the harness and rigs drive. The runner turns Mason's client
 * into one of these; tests and rigs never see Mason, maestro-d or a serial.
 *
 * The parameter types are shaped like maestro-d's generated command types
 * (`npm/maestro-d/src/generated/commands.ts`). They are declared here until
 * Mason publishes them as `@edge.app/mason-types`; swapping the import in
 * then changes no caller.
 */

/** What finds an element on screen. */
export interface Selector {
  text?: string
  id?: string
  textContains?: string
  textRegex?: string
  index?: string | number
  enabled?: boolean
  childOf?: Selector
  below?: Selector
  above?: Selector
  leftOf?: Selector
  rightOf?: Selector
  containsChild?: Selector
}

export interface StepOptions {
  /** A step that may fail without failing the scenario. */
  optional?: boolean
  label?: string
  /** Milliseconds to wait for the element. */
  timeout?: number
}

export interface TapOnParams extends Selector, StepOptions {
  /** A point to tap instead of an element: `"x%, y%"` or `"x, y"`. */
  point?: string
  retryTapIfNoChange?: boolean
  waitUntilVisible?: boolean
}

export interface InputTextParams extends StepOptions {
  text: string
}

export interface AssertParams extends Selector, StepOptions {}

export interface ScrollParams extends StepOptions {
  direction?: 'UP' | 'DOWN' | 'LEFT' | 'RIGHT'
}

export interface AppParams extends StepOptions {
  appId: string
}

export interface LaunchAppParams extends AppParams {
  stopApp?: boolean
}

export interface OpenLinkParams extends StepOptions {
  link: string
  /** The app that should open it, when more than one could. */
  appId?: string
}

export interface PressKeyParams extends StepOptions {
  key: 'Enter' | 'Backspace' | 'Back' | 'Home' | 'Tab'
}

export interface StatusBarParams {
  time?: string
  batteryLevel?: number
  wifiBars?: number
  cellularBars?: number
}

/** One element of the normalized cross-platform view hierarchy. */
export interface HierarchyNode {
  text?: string
  id?: string
  accessibilityText?: string
  bounds?: { x: number; y: number; width: number; height: number }
  enabled?: boolean
  focused?: boolean
  children?: HierarchyNode[]
}

export interface EdgeDevice {
  tapOn: (params: TapOnParams) => Promise<void>
  inputText: (params: InputTextParams) => Promise<void>
  assertVisible: (params: AssertParams) => Promise<void>
  pressKey: (params: PressKeyParams) => Promise<void>
  scroll: (params?: ScrollParams) => Promise<void>
  back: () => Promise<void>
  openLink: (params: OpenLinkParams) => Promise<void>
  launchApp: (params: LaunchAppParams) => Promise<void>
  killApp: (params: AppParams) => Promise<void>
  /** Erases the app's data. Only the runner calls it, before the stack link. */
  clearState: (params: AppParams) => Promise<void>
  /** A PNG of the screen. */
  screenshot: () => Promise<Uint8Array>
  hierarchy: () => Promise<HierarchyNode>
  setStatusBar: (params: StatusBarParams) => Promise<void>
  /**
   * The app id in front, when the device can tell: Android's resumed activity,
   * iOS's active app. Without it, a checkpoint falls back to a weaker check.
   */
  foregroundApp?: () => Promise<string | undefined>
}

/**
 * The device or its connection failed, not the app: a dropped lease, a
 * daemon that stopped answering. The harness reports it as harness-error.
 * The runner's adapter throws it; an element not found is a plain Error.
 */
export class DeviceError extends Error {
  constructor(message?: string) {
    super(message)
    // The runner may throw its own class of this name; the harness matches by name:
    this.name = 'DeviceError'
  }
}

/** Every text an element or its descendants show, depth first. */
export function hierarchyTexts(node: HierarchyNode): string[] {
  const out: string[] = []
  const walk = (n: HierarchyNode): void => {
    for (const text of [n.text, n.accessibilityText]) {
      if (text != null && text !== '') out.push(text)
    }
    for (const child of n.children ?? []) walk(child)
  }
  walk(node)
  return out
}

/** The first element showing exactly this text, or its id. */
export function findInHierarchy(
  node: HierarchyNode,
  selector: Selector
): HierarchyNode | undefined {
  const matches = (n: HierarchyNode): boolean =>
    (selector.text != null &&
      (n.text === selector.text || n.accessibilityText === selector.text)) ||
    (selector.id != null && n.id === selector.id)
  if (matches(node)) return node
  for (const child of node.children ?? []) {
    const found = findInHierarchy(child, selector)
    if (found != null) return found
  }
}
