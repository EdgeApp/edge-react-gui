import {
  type AICheckResult,
  type CommandResult,
  DeviceError,
  type EdgeDevice,
  type ElementSelector,
  type HierarchyNode,
  type ScreenshotCompareData
} from '../core/device'

/** One command or read as the fake device received it. */
export interface Recorded {
  command: string
  params?: unknown
}

export interface FakeDeviceOptions {
  /** The texts on screen; the asserts and `tapOn` look here. */
  screen?: string[]
  /** Elements with ids and bounds, for the hierarchy and the tap fallback. */
  elements?: HierarchyNode[]
  /**
   * Bounds for screen entries, by their text: while such an entry is on
   * screen, its hierarchy node has these bounds and the text as its id too.
   */
  boundsOf?: Record<string, NonNullable<HierarchyNode['bounds']>>
  /**
   * The images `screenshot` answers, one per call, then `screenshot` once
   * they run out: real PNGs for the golden layer's compare.
   */
  screenshots?: Uint8Array[]
  /** What `screenshot` answers after `screenshots`; `PNG` by default. */
  screenshot?: Uint8Array
  /** The screen's own bounds, the hierarchy root's. */
  bounds?: HierarchyNode['bounds']
  /** How many times `tapOn` of a text or id fails before it works. */
  tapFailures?: Record<string, number>
  /** The app in front; undefined when the device cannot tell. */
  foreground?: string
  /** `assertWithAI`'s verdicts in turn; `pass` once they run out. */
  aiVerdicts?: Array<AICheckResult['verdict']>
  /**
   * `assertScreenshot`'s answers in turn: a match percentage, or a code such
   * as `BASELINE_MISSING`, or `{ fail: message }` for a step that fails with
   * no numbers. 100 once they run out. A `mask` element not on screen fails
   * the step first, as on Mason, without taking an answer.
   */
  compares?: Array<number | string | { fail: string }>
  /** Error codes the recording and the stream refuse with. */
  refuseRecording?: string
  refuseStream?: string
  /** The stream stays pending until `releaseStream` is called. */
  holdStream?: boolean
  /**
   * A tap on a text label leaves the focus where it was, as on an iPhone;
   * otherwise it focuses the field the label names. A tap on an id ending
   * in `.textInput` always focuses that field.
   */
  labelsDoNotFocus?: boolean
  /**
   * As an iPhone shows an accessible row: one label joining its texts with
   * ", " ("BTC, ₿ 0, …, My Bitcoin"), in which Mason finds each text.
   */
  mergedLabels?: boolean
  /** Error codes thrown by name: `command` → `code`. */
  faults?: Record<string, string>
}

export interface FakeDevice extends EdgeDevice {
  readonly log: Recorded[]
  /**
   * Every recorded call, commands and reads alike, as its name and its first
   * identifying field (`text`, `id`, `key`, `appId`, `link`, `point`,
   * `assertion`, `path`, `element.text` or `direction`) when it has one.
   */
  steps: () => string[]
  /** Lets a held stream answer. */
  releaseStream: () => void
  /** Each `inputText`, with the field that had focus when it came. */
  readonly inputs: Array<{ field: string | undefined; text: string }>
  screen: string[]
  foreground: string | undefined
}

export const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47])
export const MP4 = Uint8Array.from([0x00, 0x00, 0x00, 0x18])

/**
 * Selector fields Mason honours only on the web (its
 * `platformSupportedFields`). Its iOS and Android drivers log that each
 * "will be ignored", so a selector that leans on one matches
 * whatever element comes first. The fake refuses them, so a rig that uses
 * one fails its unit test instead of tapping the wrong element on a phone.
 */
const WEB_ONLY_FIELDS = [
  'textRegex',
  'textContains',
  'placeholder',
  'role',
  'href',
  'alt',
  'title',
  'name',
  'testId',
  'nth'
]

/** The fields that hold another selector, which a phone also matches. */
const NESTED_FIELDS = [
  'childOf',
  'below',
  'above',
  'leftOf',
  'rightOf',
  'containsChild',
  'insideOf'
]

/** The first web-only field in a selector or the selectors it nests. */
function webOnlyField(selector: object): string | undefined {
  const fields = selector as Record<string, unknown>
  const own = WEB_ONLY_FIELDS.find(field => fields[field] != null)
  if (own != null) return own
  const nested: Array<[string, unknown]> = [
    ...NESTED_FIELDS.map((field): [string, unknown] => [field, fields[field]]),
    ...(Array.isArray(fields.containsDescendants)
      ? fields.containsDescendants.map((inner): [string, unknown] => [
          'containsDescendants',
          inner
        ])
      : [])
  ]
  for (const [field, inner] of nested) {
    if (inner == null || typeof inner !== 'object') continue
    const found = webOnlyField(inner)
    if (found != null) return `${field}.${found}`
  }
  return undefined
}

/** Refuses a selector a phone would not match as written. */
function phoneSelector(command: string, selector: object): void {
  const field = webOnlyField(selector)
  if (field != null) {
    throw new Error(
      `${command}: Mason ignores ${field} on a phone, so the step would match the first element`
    )
  }
}

function label(selector: ElementSelector & { point?: string }): string {
  return String(selector.text ?? selector.id ?? selector.point ?? '?')
}

/**
 * A device that records every command and answers from a screen of texts.
 * An optional step whose element is missing succeeds, as on a real device;
 * a missing element otherwise fails as Mason's `COMMAND_FAILED`.
 */
export function makeFakeDevice(opts: FakeDeviceOptions = {}): FakeDevice {
  const log: Recorded[] = []
  const screen = [...(opts.screen ?? [])]
  const failures = { ...(opts.tapFailures ?? {}) }
  const verdicts = [...(opts.aiVerdicts ?? [])]
  const compares = [...(opts.compares ?? [])]
  const screenshots = [...(opts.screenshots ?? [])]
  const inputs: FakeDevice['inputs'] = []
  let focused: string | undefined
  let releaseStream = (): void => {}
  const released = new Promise<void>(resolve => {
    releaseStream = resolve
  })

  const hasText = (text: string): boolean =>
    screen.includes(text) ||
    (opts.mergedLabels === true &&
      screen.some(label => label.split(', ').includes(text)))
  const visible = (selector: ElementSelector): boolean =>
    (selector.text != null && hasText(selector.text)) ||
    (selector.id != null &&
      (screen.includes(selector.id) ||
        (opts.elements ?? []).some(element => element.id === selector.id)))

  const step = (command: string, params?: unknown): CommandResult => {
    log.push({ command, params })
    const code = opts.faults?.[command]
    if (code != null) throw new DeviceError(code, `${command}: ${code}`)
    return {}
  }

  const failed = (
    message: string,
    data?: unknown,
    outputs?: string[]
  ): DeviceError => new DeviceError('COMMAND_FAILED', message, data, outputs)

  const device: FakeDevice = {
    log,
    screen,
    foreground: opts.foreground,
    inputs,
    releaseStream: () => {
      releaseStream()
    },
    steps: () =>
      log.map(({ command, params }) => {
        const p = (params ?? {}) as Record<string, unknown>
        const detail =
          p.text ??
          p.id ??
          p.key ??
          p.appId ??
          p.link ??
          p.point ??
          p.assertion ??
          p.path ??
          (p.element as ElementSelector | undefined)?.text ??
          p.direction
        if (detail == null) return command
        return `${command} ${
          typeof detail === 'string' ? detail : JSON.stringify(detail)
        }`
      }),

    async tapOn(params) {
      step('tapOn', params)
      phoneSelector('tapOn', params)
      const name = label(params)
      if ((failures[name] ?? 0) > 0) {
        failures[name]--
        throw failed(`tap on ${name} changed nothing`)
      }
      if (
        params.point == null &&
        !visible(params) &&
        params.optional !== true
      ) {
        throw failed(`${name} is not visible`)
      }
      if (params.id?.endsWith('.textInput') === true) focused = params.id
      else if (params.text != null && opts.labelsDoNotFocus !== true) {
        focused = params.text
      }
      return {}
    },
    async inputText(params) {
      step('inputText', params)
      inputs.push({ field: focused, text: String(params.text) })
      return {}
    },
    async pressKey(params) {
      return step('pressKey', params)
    },
    async swipe(params) {
      return step('swipe', params)
    },
    async scroll(params) {
      return step('scroll', params)
    },
    async scrollUntilVisible(params) {
      step('scrollUntilVisible', params)
      if (params.element != null) {
        phoneSelector('scrollUntilVisible', params.element)
      }
      if (
        params.element != null &&
        !visible(params.element as ElementSelector)
      ) {
        throw failed(
          `${label(params.element as ElementSelector)} never came into view`
        )
      }
      return {}
    },
    async assertVisible(params) {
      step('assertVisible', params)
      phoneSelector('assertVisible', params)
      if (!visible(params) && params.optional !== true) {
        throw failed(`${label(params)} is not visible`)
      }
      return {}
    },
    async assertNotVisible(params) {
      step('assertNotVisible', params)
      phoneSelector('assertNotVisible', params)
      if (visible(params) && params.optional !== true) {
        throw failed(`${label(params)} is visible`)
      }
      return {}
    },
    async assertScreenshot(params) {
      step('assertScreenshot', params)
      for (const selector of params.mask ?? []) {
        phoneSelector('assertScreenshot', selector)
      }
      // As Mason does, a mask element not on screen fails the step, with no
      // numbers:
      const missing = (params.mask ?? []).find(
        selector => !visible(selector as ElementSelector)
      )
      if (missing != null) {
        throw failed(
          `mask element ${label(missing as ElementSelector)} not found`
        )
      }
      const answer = compares.shift() ?? 100
      if (typeof answer === 'object') throw failed(answer.fail)
      const data: ScreenshotCompareData = {
        matchPercentage: typeof answer === 'number' ? answer : 0,
        differingPixels: 0,
        totalPixels: 100,
        // As Mason answers it: a path on the device's host, which the
        // artifacts route refuses; `outputs` names what it serves:
        capturePath: `/flows/${String(params.captureOut)}`,
        ...(typeof answer === 'string' ? { code: answer } : {})
      }
      const outputs = [`outputs/3f2a91c0/${String(params.captureOut)}`]
      const threshold = Number(params.thresholdPercentage ?? 95)
      if (data.code != null || data.matchPercentage < threshold) {
        throw failed('screenshot mismatch', data, outputs)
      }
      return { data, outputs }
    },
    async assertWithAI(params) {
      step('assertWithAI', params)
      const verdict = verdicts.shift() ?? 'pass'
      const data: AICheckResult = {
        verdict,
        confidence: 0.9,
        model: 'claude-haiku-5-5',
        escalations: [],
        observed: `observed for ${String(params.assertion)}`,
        costUsd: 0.002
      }
      return { data }
    },
    async startRecording(params) {
      step('startRecording', params)
      if (opts.refuseRecording != null) {
        throw new DeviceError(opts.refuseRecording, 'no capture')
      }
      return { data: `recordings/${String(params.path)}.mp4` }
    },
    async stopRecording(params) {
      step('stopRecording', params)
      return { data: `recordings/${String(params.path)}.mp4` }
    },
    async waitForAnimationToEnd(params) {
      return step('waitForAnimationToEnd', params)
    },
    async back(params) {
      return step('back', params)
    },
    async openLink(params) {
      return step('openLink', params)
    },
    async launchApp(params) {
      return step('launchApp', params)
    },
    async killApp(params) {
      return step('killApp', params)
    },
    async clearState(params) {
      return step('clearState', params)
    },
    async screenshot() {
      step('screenshot')
      return screenshots.shift() ?? opts.screenshot ?? PNG
    },
    async hierarchy() {
      step('hierarchy')
      return {
        bounds: opts.bounds,
        children: [
          ...screen.map(text => {
            const bounds = opts.boundsOf?.[text]
            return bounds == null ? { text } : { text, id: text, bounds }
          }),
          ...(opts.elements ?? [])
        ]
      }
    },
    async foregroundApp() {
      step('foregroundApp')
      return device.foreground
    },
    media: {
      async artifact(path) {
        step('artifact', { path })
        if (path.startsWith('/')) throw new DeviceError('FORBIDDEN', path)
        return MP4
      },
      async stream(params) {
        step('stream', params)
        if (opts.holdStream === true) await released
        if (opts.refuseStream != null) {
          throw new DeviceError(opts.refuseStream, 'no capture')
        }
        return MP4
      }
    }
  }
  return device
}
