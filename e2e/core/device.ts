/**
 * The device the harness and rigs drive. The runner turns Mason's device API
 * into one of these. Tests and rigs call Mason's commands with Mason's
 * fields, but never see Mason's client, a lease or a device id.
 *
 * Its commands are the `@edge.app/mason` library's own methods, and its
 * selectors and the reads' answers are Mason's, from
 * `@edge.app/mason-types/testing`. Both are imported as types only: nothing
 * here loads Mason.
 */

import type { CommandMethods, StepResult } from '@edge.app/mason'
import type {
  AICheckResult,
  HierarchyNode,
  TapOnParams
} from '@edge.app/mason-types/testing'

import { HarnessError } from './result'
import { poll } from './serverChecks'

export type { AICheckResult, HierarchyNode, StepResult }

/**
 * How long a step waits for its element unless it says otherwise: a rig's
 * tap or assert, and a checkpoint's `expect`. An iPhone's deep hierarchy
 * snapshot takes seconds, so a shorter wait needs a reason, such as an
 * optional step or the second question of `assertGone`.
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

/** A recording or output file the device wrote, and its live screen. */
export interface MediaClient {
  /** A file under the attached session's report directory, by its path there. */
  artifact: (path: string) => Promise<Uint8Array>
  /** The live screen as fragmented MP4, read for `seconds`. */
  stream: (opts: { seconds: number; fps?: number }) => Promise<Uint8Array>
}

/**
 * One attached device. It has a method for every command the installed
 * mason-types lists, each posting Mason's command of that name with Mason's
 * fields; the reads are Mason's screenshot, hierarchy, state and info routes.
 *
 * `clearState` erases the app's data, saved stack included. The runner calls
 * it before the stack link; a spec calls it only through `launchOffStack`
 * (`rigs/launch.ts`), to check the app off a stack, or `signInOnNewPhone`
 * (`rigs/newPhone.ts`), which saves the stack again.
 */
export type EdgeDevice = CommandMethods & {
  /** Any command by name, for one newer than this checkout's types. */
  command: (
    name: string,
    value?: unknown,
    opts?: Record<string, unknown>
  ) => Promise<StepResult>
  /** A PNG of the screen. */
  screenshot: () => Promise<Uint8Array>
  hierarchy: () => Promise<HierarchyNode>
  /** The app id in front, or undefined when the device could not tell in time. */
  foregroundApp: () => Promise<string | undefined>
  /** The screen's size, in the units swipes and bounds use. */
  screenSize: () => Promise<{ width: number; height: number } | undefined>
  media: MediaClient
}

/**
 * The code of Mason's own error, or undefined for any other error. Mason's
 * errors are the library's `MasonError`, matched by name since nothing in
 * `core` loads the library.
 */
export function masonCodeOf(error: unknown): string | undefined {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown }
  return name === 'MasonError' && typeof code === 'string' ? code : undefined
}

/** What the library begins its `reason` with for an answer with no code in its body. */
export const BARE_ANSWER = /^HTTP (\d{3}): /

/** The code the library makes up for such an answer, by its status; `INTERNAL` for any other. */
const MADE_UP_CODES: Record<number, string> = {
  400: 'USAGE',
  401: 'USAGE',
  403: 'FORBIDDEN',
  404: 'DEVICE_NOT_FOUND',
  409: 'BUSY',
  422: 'COMMAND_FAILED',
  501: 'UNSUPPORTED',
  502: 'DEVICE_ERROR',
  503: 'DAEMON_UNAVAILABLE'
}

/**
 * The status of an answer that names no engine code, such as a gateway's bare
 * 422; undefined for any other error. An answer with no code in its body, as a
 * refused `HEAD`, may name one in a header. Only a code its status would not
 * give shows that (`LEASE_EXPIRED` on a 409): `BUSY` on a 409 and `FORBIDDEN`
 * on a 403 cannot be told from a bare answer's, so they count as one. No
 * engine code is a 401: that one is always the key's.
 */
export function bareStatusOf(error: unknown): number | undefined {
  const { code, reason } = (error ?? {}) as { code?: unknown; reason?: unknown }
  const prefix = typeof reason === 'string' ? BARE_ANSWER.exec(reason) : null
  if (prefix == null) return undefined
  const status = Number(prefix[1])
  return status === 401 || code === (MADE_UP_CODES[status] ?? 'INTERNAL')
    ? status
    : undefined
}

/**
 * The code the device's engine gave its failure. Undefined for an answer that
 * named none (`bareStatusOf`), whose code the library made up.
 */
export function engineCodeOf(error: unknown): string | undefined {
  return bareStatusOf(error) == null ? masonCodeOf(error) : undefined
}

/**
 * A command that ran and failed: the app's failure, and the only device error
 * that is. Any other code is the device's or the runner's, a harness error.
 * The failed step's numbers and files are the error's `result.data` and
 * `result.outputs`.
 */
export function isCommandFailure(error: unknown): boolean {
  return engineCodeOf(error) === 'COMMAND_FAILED'
}

/**
 * Runs a device step and answers whether it passed; false only for a command
 * that ran and failed, and any other error is thrown. Mason's words for the
 * failure go no further, since they quote the labels on the screen.
 */
export async function stepPassed(
  step: () => Promise<unknown>
): Promise<boolean> {
  try {
    await step()
    return true
  } catch (error: unknown) {
    if (isCommandFailure(error)) return false
    throw error
  }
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

/** The first element that passes a test, depth first. */
export function findNode(
  node: HierarchyNode,
  matches: (node: HierarchyNode) => boolean
): HierarchyNode | undefined {
  if (matches(node)) return node
  for (const child of node.children ?? []) {
    const found = findNode(child, matches)
    if (found != null) return found
  }
}

/** The app in front. A device that cannot tell is asked once more. */
export const frontAppOf = async (
  device: EdgeDevice
): Promise<string | undefined> =>
  (await device.foregroundApp()) ?? (await device.foregroundApp())

/**
 * How long a system prompt may stand before the app. A phone then has the
 * system in front, until Mason's alert monitor answers it.
 */
export const IN_FRONT_MS = 15000

/** Waits until the app is in front, before `what`; else the app has failed. */
export async function requireInFront(
  device: EdgeDevice,
  appId: string,
  what: string,
  sleep?: (ms: number) => Promise<void>
): Promise<void> {
  const intervalMs = 1000
  await poll(
    'app in front',
    async () => ((await frontAppOf(device)) === appId ? true : undefined),
    {
      tries: IN_FRONT_MS / intervalMs + 1,
      intervalMs,
      sleep,
      why: () => `${what} is not sent to a shared phone's other screens`
    }
  )
}

/** What reads, pictures or records the whole screen. */
const SCREEN_READS = new Set([
  'assertNoDefectsWithAI',
  'assertScreenshot',
  'assertWithAI',
  'extractTextWithAI',
  'hierarchy',
  'screenshot',
  'startRecording',
  'takeScreenshot'
])

/**
 * The longest single wait `appOnlyDevice` sends. The runner removes the
 * scenario's images once its call in flight has ended, for which it waits
 * twice this long (`TAKE_OVER_MS` in runner/photos.ts).
 */
export const WAIT_STEP_MS = 15000

/** The commands that Mason gives a longer limit, 30 s, when they name none. */
const LONG_BY_DEFAULT = new Set(['extendedWaitUntil', 'scrollUntilVisible'])

/** The waits that can be sent in steps, since a step changes nothing. */
const SPLIT_WAITS = new Set(['assertNotVisible', 'assertVisible'])

/** Sends a wait that is longer than WAIT_STEP_MS in steps of it. */
async function waitInSteps(
  what: string,
  timeout: number,
  send: (timeout: number) => Promise<unknown>
): Promise<unknown> {
  if (!SPLIT_WAITS.has(what)) {
    throw new HarnessError(
      `${what} waits ${timeout} ms in a spec with photos: true, where one step waits at most ${WAIT_STEP_MS} ms`
    )
  }
  for (let left = timeout; ; left -= WAIT_STEP_MS) {
    try {
      return await send(Math.min(left, WAIT_STEP_MS))
    } catch (error: unknown) {
      if (!isCommandFailure(error) || left <= WAIT_STEP_MS) throw error
    }
  }
}

/**
 * The device, which reads, pictures and records the screen only while the app
 * is in front: for a scenario on a shared phone whose own pictures may be on
 * any other screen, a home screen's photo widget included. No step of it has a
 * limit over WAIT_STEP_MS. Mason looks at a scroll's limit only between two
 * scrolls, so that one can end a scroll later.
 * On an iPhone the system's picker counts as the app, so `scanPhoto`
 * (`rigs/scan.ts`) reads nothing while it is open.
 */
export function appOnlyDevice(
  device: EdgeDevice,
  appId: string,
  sleep?: (ms: number) => Promise<void>
): EdgeDevice {
  const out: any = { ...device }
  for (const [name, value] of Object.entries(device)) {
    if (typeof value !== 'function') continue
    const send = value as (...args: unknown[]) => Promise<unknown>
    out[name] = async (...args: unknown[]) => {
      // Any command can be sent by its name:
      const what = name === 'command' ? String(args[0]) : name
      if (SCREEN_READS.has(what))
        await requireInFront(device, appId, what, sleep)
      // The parameters come after the name in `command`:
      const named = name === 'command' ? [what] : []
      const [given, ...rest] = args.slice(named.length)
      const params = given as { timeout?: number } | undefined
      const sendFor = async (timeout: number): Promise<unknown> =>
        await send(...named, { ...params, timeout }, ...rest)
      if (LONG_BY_DEFAULT.has(what) && params?.timeout == null)
        return await sendFor(WAIT_STEP_MS)
      const total = params?.timeout ?? 0
      if (total <= WAIT_STEP_MS) return await send(...args)
      return await waitInSteps(what, total, sendFor)
    }
  }
  out.media = {
    ...device.media,
    stream: async (opts: Parameters<MediaClient['stream']>[0]) => {
      await requireInFront(device, appId, 'stream', sleep)
      return await device.media.stream(opts)
    }
  }
  return out
}

/** The first element showing exactly this text, or with this id. */
export const findInHierarchy = (
  node: HierarchyNode,
  { text, id }: ElementSelector
): HierarchyNode | undefined =>
  findNode(
    node,
    n => (text != null && n.text === text) || (id != null && n.id === id)
  )
