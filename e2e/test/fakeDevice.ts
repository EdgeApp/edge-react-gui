import { buildValue, MasonError } from '@edge.app/mason'
import {
  type CommandName,
  type CommandParams,
  COMMANDS,
  type ErrorCode
} from '@edge.app/mason-types/testing'

import type {
  AICheckResult,
  EdgeDevice,
  ElementSelector,
  HierarchyNode,
  ScreenshotCompareData,
  StepResult
} from '../core/device'
import { encodePng } from '../core/imageMask'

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
  /**
   * What each `inputText` in turn leaves of its text, for a phone that loses
   * some; all of it once these run out.
   */
  landed?: Array<(text: string) => string>
  /** How many taps on a `.clearIcon` land and clear nothing. */
  lostClears?: number
  /** Error codes thrown by name: `command` → `code`. */
  faults?: Record<string, string>
  /**
   * How the screen changes once a tap lands, by the tap's text, id or point:
   * `show` and `hide` build such a change.
   */
  tapMoves?: Record<string, ScreenMove>
}

/** A change to the fake's screen of texts. */
export type ScreenMove = (screen: string[]) => void

/** Puts texts on the screen. */
export const show =
  (...texts: string[]): ScreenMove =>
  screen => {
    screen.push(...texts)
  }

/** Takes texts off the screen. */
export const hide =
  (...texts: string[]): ScreenMove =>
  screen => {
    const left = screen.filter(text => !texts.includes(text))
    screen.splice(0, screen.length, ...left)
  }

/** What a scripted command answers of its step result. */
type Outcome = Pick<StepResult, 'data' | 'outputs'>

/** The commands the fake acts out; any other is recorded and succeeds. */
type Script = {
  [K in CommandName]?: (params: CommandParams[K]) => Outcome | undefined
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

export const PNG = encodePng({
  width: 100,
  height: 200,
  data: Buffer.alloc(100 * 200 * 4, 128)
})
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
export function phoneSelector(command: string, selector: object): void {
  const field = webOnlyField(selector)
  if (field != null) {
    throw new Error(
      `${command}: Mason ignores ${field} on a phone, so the step would match the first element`
    )
  }
}

/** Mason's answer to a command that ran and passed. */
export function stepResult(type: string, outcome: Outcome = {}): StepResult {
  return {
    ok: true,
    exitCode: 0,
    device: 'fake',
    step: type,
    type,
    index: 0,
    durationMs: 0,
    artifacts: {},
    ...outcome
  }
}

/** Mason's answer to a command that ran and failed, as the library throws it. */
export function commandFailure(message: string, outcome?: Outcome): MasonError {
  return new MasonError(
    { code: 'COMMAND_FAILED', message },
    outcome == null ? {} : { result: stepResult('fake', outcome) }
  )
}

/**
 * The step's fields, as the library builds them: a value for a command that
 * takes none is refused, and a bare value fills the command's own field.
 */
function fieldsOf(
  name: string,
  value: unknown,
  opts: Record<string, unknown> = {}
): unknown {
  const built = buildValue(name, value, opts) ?? undefined
  const bareField = COMMANDS[name as CommandName]?.bareField
  if (built == null || bareField == null) return built
  if (typeof built === 'object' && !Array.isArray(built)) return built
  // Only scrollUntilVisible's is nested (`element.text`):
  return bareField
    .split('.')
    .reduceRight<unknown>((inner, field) => ({ [field]: inner }), built)
}

function label(selector: ElementSelector & { point?: string }): string {
  return String(selector.text ?? selector.id ?? selector.point ?? '?')
}

/**
 * Has each tap change the fake's screen as the app would: once the recorded
 * `tapOn` has passed, `change` gets the tap's selector (a bare value as its
 * `text`) and the screen's texts, to edit in place. A tap that fails
 * changes nothing.
 */
export function afterTap(
  device: FakeDevice,
  change: (selector: ElementSelector, screen: string[]) => void
): void {
  const tapOn = device.tapOn
  device.tapOn = async (params, opts) => {
    const done = await tapOn(params, opts)
    change(
      typeof params === 'object' ? params : { text: String(params) },
      device.screen
    )
    return done
  }
}

/**
 * A device that records every command and answers from a screen of texts. It
 * has every command of mason-types' `COMMANDS` and, as a real one, nothing of
 * a lease.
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
  /** What each `.textInput` holds, by its id. */
  const values = new Map<string, string>()
  const landed = [...(opts.landed ?? [])]
  let lostClears = opts.lostClears ?? 0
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

  const record = (command: string, params?: unknown): void => {
    log.push({ command, params })
    const code = opts.faults?.[command]
    if (code != null) {
      throw new MasonError({
        code: code as ErrorCode,
        message: 'refused',
        step: command
      })
    }
  }

  const script: Script = {
    tapOn(params) {
      phoneSelector('tapOn', params)
      const name = label(params)
      if ((failures[name] ?? 0) > 0) {
        failures[name]--
        throw commandFailure(`tap on ${name} changed nothing`)
      }
      if (
        params.point == null &&
        !visible(params) &&
        params.optional !== true
      ) {
        throw commandFailure(`${name} is not visible`)
      }
      if (params.id?.endsWith('.textInput') === true) focused = params.id
      else if (params.text != null && opts.labelsDoNotFocus !== true) {
        focused = params.text
      }
      if (params.id?.endsWith('.clearIcon') === true && lostClears-- <= 0) {
        values.delete(params.id.replace(/clearIcon$/, 'textInput'))
      }
      opts.tapMoves?.[name]?.(screen)
      return undefined
    },
    inputText(params) {
      const text = String(params.text)
      inputs.push({ field: focused, text })
      if (focused?.endsWith('.textInput') === true) {
        const held = values.get(focused) ?? ''
        values.set(focused, held + (landed.shift()?.(text) ?? text))
      }
      return undefined
    },
    scrollUntilVisible(params) {
      if (params.element != null) {
        phoneSelector('scrollUntilVisible', params.element)
      }
      if (
        params.element != null &&
        !visible(params.element as ElementSelector)
      ) {
        throw commandFailure(
          `${label(params.element as ElementSelector)} never came into view`
        )
      }
      return undefined
    },
    assertVisible(params) {
      phoneSelector('assertVisible', params)
      if (!visible(params) && params.optional !== true) {
        throw commandFailure(`${label(params)} is not visible`)
      }
      return undefined
    },
    assertNotVisible(params) {
      phoneSelector('assertNotVisible', params)
      if (visible(params) && params.optional !== true) {
        throw commandFailure(`${label(params)} is visible`)
      }
      return undefined
    },
    assertScreenshot(params) {
      for (const selector of params.mask ?? []) {
        phoneSelector('assertScreenshot', selector)
      }
      // As Mason does, a mask element not on screen fails the step, with no
      // numbers:
      const missing = (params.mask ?? []).find(
        selector => !visible(selector as ElementSelector)
      )
      if (missing != null) {
        throw commandFailure(
          `mask element ${label(missing as ElementSelector)} not found`
        )
      }
      const answer = compares.shift() ?? 100
      if (typeof answer === 'object') throw commandFailure(answer.fail)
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
        throw commandFailure('screenshot mismatch', { data, outputs })
      }
      return { data, outputs }
    },
    assertWithAI(params) {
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
    startRecording(params) {
      if (opts.refuseRecording != null) {
        throw MasonError.of(opts.refuseRecording as ErrorCode, 'no capture')
      }
      return { data: `recordings/${String(params.path)}.mp4` }
    },
    stopRecording(params) {
      return { data: `recordings/${String(params.path)}.mp4` }
    }
  }

  const run = async (
    name: string,
    value?: unknown,
    callOpts?: Record<string, unknown>
  ): Promise<StepResult> => {
    const params = fieldsOf(name, value, callOpts)
    record(name, params)
    const act = script[name as CommandName] as
      | ((params: unknown) => Outcome | undefined)
      | undefined
    return stepResult(name, act?.(params ?? {}))
  }

  const own: Omit<FakeDevice, CommandName> = {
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

    async screenshot() {
      record('screenshot')
      return screenshots.shift() ?? opts.screenshot ?? PNG
    },
    async hierarchy() {
      record('hierarchy')
      return {
        bounds: opts.bounds,
        children: [
          ...screen.map(text => {
            const bounds = opts.boundsOf?.[text]
            // A field's text is what it holds, and an empty one has none:
            if (text.endsWith('.textInput')) {
              return { id: text, text: values.get(text), bounds }
            }
            return bounds == null ? { text } : { text, id: text, bounds }
          }),
          ...(opts.elements ?? [])
        ]
      }
    },
    async foregroundApp() {
      record('foregroundApp')
      return own.foreground
    },
    async screenSize() {
      record('screenSize')
      return opts.bounds == null
        ? undefined
        : { width: opts.bounds.width, height: opts.bounds.height }
    },
    command: run,
    media: {
      async artifact(path) {
        record('artifact', { path })
        if (path.startsWith('/')) throw MasonError.of('FORBIDDEN', path)
        return MP4
      },
      async stream(params) {
        record('stream', params)
        if (opts.holdStream === true) await released
        if (opts.refuseStream != null) {
          throw MasonError.of(opts.refuseStream as ErrorCode, 'no capture')
        }
        return MP4
      }
    }
  }
  // A test may put its own function over any of these, so what is set is
  // looked up first. A name that is neither is undefined, as on a real
  // device: the fake is no thenable and has no lease.
  return new Proxy(own as FakeDevice, {
    get: (target, name, receiver) =>
      !Reflect.has(target, name) && Object.keys(COMMANDS).includes(String(name))
        ? async (value?: unknown, callOpts?: Record<string, unknown>) =>
            await run(String(name), value, callOpts)
        : Reflect.get(target, name, receiver)
  })
}
