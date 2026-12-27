import type { EdgeE2eContext } from '../core/context'
import { findInHierarchy, isCommandFailure } from '../core/device'
import { CheckpointFailure, saveRunFile } from '../core/result'
import { launchComponent } from './component'
import { tapFirm } from './tap'

/**
 * THROWAWAY, for the lost-text measurement: types into the
 * `text-inputs-measure` fixture, notes what became of every text, and never
 * types one again. A loss or a failed check is noted and the run goes on.
 */
export const MEASURE_FIXTURE = 'text-inputs-measure'
export const MEASURE_FILE = 'measure.json'

/** The fields each setup has, in the order the fixture's button takes them. */
const FORM_FIELDS = [
  'simple',
  'filled',
  'number',
  'simpleMounted',
  'filledMounted'
]
const SETUP_FIELDS: string[][] = [
  ['simple', 'filled'],
  FORM_FIELDS,
  FORM_FIELDS,
  ['simple', 'filled']
]
/** The app's two forms of the hook. */
export const FORMS = [2, 3]
export const PLAIN_FIELDS = ['simple', 'filled']
const SET_TEXT = 'from the app'
const DISABLE_SWITCH = 'Disable the app fields'
const SPINNER_SWITCH = 'Show the spinner'

/** Mason's two notes, which it gives only in its answer. */
export type MasonNote = '' | 'retyped' | 'warning'

export interface TextEntry {
  kind: 'typing' | 'middle'
  setup: number
  field: string
  /** The slow work of each render when it was typed; 0 with it off. */
  slowMs: number
  typed: string
  /** What the field must hold: `typed`, but for a text typed into another. */
  expected: string
  fieldText: string
  heldText: string
  note: MasonNote
  /** Mason's whole answer. */
  answer: string
  lost: boolean
  at: string
  typeMs: number
  settleMs: number
}

export type CheckName =
  | 'appText'
  | 'extraDecimals'
  | 'numberCursor'
  | 'rejectedSeparator'
  | 'lookSet'
  | 'lookTyped'
  | 'clear'

export interface CheckEntry {
  name: CheckName
  setup: number
  field: string
  slowMs: number
  round: number
  step: string
  expected: string
  fieldText: string
  heldText: string
  note: MasonNote
  /** False when the step itself could not be made, which judges no form. */
  reached: boolean
  ok: boolean
}

export interface MeasureFile {
  scenario: string
  platform: string
  phone: string
  /** The slow work's constant in this build, once it was on. */
  slowConstant?: number
  startedAt: string
  finishedAt?: string
  /** The entries a whole run makes. */
  planned: { texts: number; checks: number }
  texts: TextEntry[]
  checks: CheckEntry[]
}

interface Reading {
  field: string
  held: string
  look: string
}

export interface MeasureOptions {
  scenario: string
  planned: MeasureFile['planned']
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

/** `count` made-up words of `length` letters; each `seed` gives its own. */
export function madeUpWords(
  seed: number,
  count: number,
  length: number
): string[] {
  const consonants = 'bdfgklmnprstvz'
  const vowels = 'aeiou'
  let state = seed * 7919 + 17
  const pick = (letters: string): string => {
    state = (state * 48271) % 2147483647
    return letters[state % letters.length]
  }
  const out = new Set<string>()
  while (out.size < count) {
    let word = ''
    while (word.length < length)
      word += pick(word.length % 2 === 0 ? consonants : vowels)
    out.add(word)
  }
  return [...out]
}

export function noteOf(answer: string): MasonNote {
  if (answer.includes('(retyped after dropped characters)')) return 'retyped'
  if (answer.includes('(warning: characters')) return 'warning'
  return ''
}

export interface Measure {
  record: MeasureFile
  launch: () => Promise<void>
  /** Shows a field, mounted anew unless it is the one on screen. */
  choose: (setup: number, field: string) => Promise<void>
  setSlow: (on: boolean) => Promise<void>
  typeTexts: (texts: string[]) => Promise<void>
  typeInMiddle: (base: string, letters: string) => Promise<void>
  appTexts: (round: number, letters: string[]) => Promise<void>
  numbers: (round: number) => Promise<void>
  lookSet: (round: number) => Promise<void>
  lookTyped: (round: number, letters: string) => Promise<void>
  finish: () => void
}

export function makeMeasure(
  ctx: EdgeE2eContext,
  opts: MeasureOptions
): Measure {
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = opts
  const device = ctx.device('phone')
  const isAndroid = ctx.platform('phone') === 'android'
  const record: MeasureFile = {
    scenario: opts.scenario,
    platform: ctx.platform('phone'),
    phone: '',
    startedAt: new Date(now()).toISOString(),
    planned: opts.planned,
    texts: [],
    checks: []
  }

  let setup = 1
  let field = 'simple'
  let slowMs = 0
  /** What an empty field reads as: its placeholder, on some phones. */
  let emptyText = ''
  let clearPoint: string | undefined
  let screenReads = true
  let shots = 0

  const id = (): string => `s${setup}.${field}`
  const save = (): void => {
    saveRunFile(
      ctx.runDir,
      MEASURE_FILE,
      new TextEncoder().encode(JSON.stringify(record, null, 1) + '\n')
    )
  }

  // ------------------------------------------------------------------
  // Reading
  // ------------------------------------------------------------------

  const readScreen = async (): Promise<Reading> => {
    const screen = await device.hierarchy()
    const find = (name: string): string =>
      findInHierarchy(screen, { id: `${id()}.${name}` })?.text ?? ''
    const { bounds } =
      findInHierarchy(screen, { id: `${id()}.clearIcon` }) ?? {}
    clearPoint =
      bounds == null
        ? undefined
        : `${Math.round(bounds.x + bounds.width / 2)}, ${Math.round(
            bounds.y + bounds.height / 2
          )}`
    return { field: find('textInput'), held: find('held'), look: find('look') }
  }

  const readElement = async (elementId: string): Promise<string> => {
    const { data } = await device.copyTextFrom({ id: elementId })
    return typeof data === 'string' ? data : ''
  }

  /** One reading, the field's empty text as ''. An iPhone reads by element. */
  const read = async (): Promise<Reading> => {
    let out: Reading
    if (screenReads) out = await readScreen()
    else {
      out = {
        field: await readElement(`${id()}.textInput`),
        held: await readElement(`${id()}.held`),
        look: ''
      }
    }
    if (out.field === emptyText) out.field = ''
    return out
  }

  /** The field's text alone, which is all a change of look can lose. */
  const readField = async (): Promise<Reading> => {
    if (screenReads) return await read()
    const text = await readElement(`${id()}.textInput`)
    return { field: text === emptyText ? '' : text, held: '', look: '' }
  }

  /**
   * Reads until the field and the app hold what they must, or until neither
   * has changed for longer than any slow render takes. `hold` first gives a
   * late write the time to land, for a text that must also stay.
   */
  const settle = async (
    expected: { field: string; held?: string },
    hold = false
  ): Promise<Reading> => {
    const quietMs = Math.max(3000, 5 * slowMs)
    if (hold) await sleep(Math.max(1000, 5 * slowMs))
    const until = now() + 60000
    let last: Reading | undefined
    let since = now()
    while (true) {
      const seen = await read()
      const time = now()
      if (last?.field !== seen.field || last.held !== seen.held) since = time
      last = seen
      const matches =
        seen.field === expected.field &&
        (expected.held == null || seen.held === `[${expected.held}]`)
      if (matches) return seen
      if (time - since >= quietMs || time > until) return seen
      await sleep(300)
    }
  }

  // ------------------------------------------------------------------
  // Acting
  // ------------------------------------------------------------------

  const type = async (
    text: string
  ): Promise<{ answer: string; note: MasonNote; ms: number }> => {
    const started = now()
    const params = isAndroid ? { text, keyPress: true } : { text }
    const send = async (): Promise<string> => {
      const { message } = await device.inputText(params)
      return message ?? ''
    }
    const answer = await send().catch(async (error: unknown) => {
      // Mason refuses before it types anything when no field has the focus:
      if (!isCommandFailure(error) || !String(error).includes('no keyboard'))
        throw error
      await focus()
      return await send()
    })
    return { answer, note: noteOf(answer), ms: now() - started }
  }

  const focus = async (): Promise<void> => {
    await tapFirm(device, { id: `${id()}.textInput` })
  }

  /** Taps a button of the section, scrolled into view when it is not. */
  const press = async (name: 'set' | 'empty'): Promise<void> => {
    const element = { id: `${id()}.${name}` }
    try {
      await device.tapOn({ ...element, timeout: 5000 })
    } catch (error: unknown) {
      if (!isCommandFailure(error)) throw error
      await device.scrollUntilVisible({ element, direction: 'DOWN' })
      await tapFirm(device, element)
    }
  }

  const check = (
    name: CheckName,
    round: number,
    step: string,
    expected: string,
    seen: Reading,
    extra: { held?: string; note?: MasonNote; reached?: boolean } = {}
  ): void => {
    const { held, note = '', reached = true } = extra
    const ok =
      reached &&
      note === '' &&
      seen.field === expected &&
      (held == null || seen.held === `[${held}]`)
    record.checks.push({
      name,
      setup,
      field,
      slowMs,
      round,
      step,
      expected,
      fieldText: seen.field,
      heldText: seen.held,
      note,
      reached,
      ok
    })
    if (!ok)
      ctx.log(
        `${reached ? 'FAILED' : 'NOT REACHED'} ${id()} ${name} ${step}: ` +
          `${JSON.stringify(seen.field)}, not ${JSON.stringify(expected)}`
      )
    save()
  }

  /** Taps clear and waits until the field and the app are empty. */
  const clear = async (): Promise<void> => {
    let seen: Reading | undefined
    for (let tries = 0; tries < 3; ++tries) {
      if (clearPoint == null || tries > 0) await readScreen()
      if (clearPoint == null) await tapFirm(device, { id: `${id()}.clearIcon` })
      else await device.tapOn({ point: clearPoint })
      seen = await settle({ field: '', held: '' })
      if (seen.field === '' && seen.held === '[]') {
        if (tries > 0)
          check('clear', tries, 'needed another tap', '', seen, { held: '' })
        // Only a whole screen's reading says what has the focus:
        if (screenReads && !seen.look.endsWith('focused')) await focus()
        return
      }
      check('clear', tries, 'tapped', '', seen, { held: '' })
    }
    throw new CheckpointFailure(`${id()} cannot be cleared`)
  }

  const shoot = async (): Promise<void> => {
    if (++shots > 10) return
    saveRunFile(ctx.runDir, `lost-${shots}.png`, await device.screenshot())
  }

  const noteText = async (
    entry: Pick<TextEntry, 'kind' | 'typed' | 'expected'>,
    typed: { answer: string; note: MasonNote; ms: number }
  ): Promise<void> => {
    const { expected } = entry
    const started = now()
    const seen = await settle({ field: expected, held: expected })
    const lost =
      typed.note !== '' ||
      seen.field !== expected ||
      seen.held !== `[${expected}]`
    record.texts.push({
      ...entry,
      setup,
      field,
      slowMs,
      fieldText: seen.field,
      heldText: seen.held,
      note: typed.note,
      answer: typed.answer,
      lost,
      at: new Date(now()).toISOString(),
      typeMs: typed.ms,
      settleMs: now() - started
    })
    save()
    if (lost) {
      ctx.log(
        `LOST ${id()} slow ${slowMs}: ${JSON.stringify(expected)} became ` +
          `${JSON.stringify(seen.field)}, held ${seen.held} ${typed.note}`
      )
      await shoot()
    }
  }

  const waitForLook = async (word: string): Promise<boolean> => {
    for (let tries = 0; tries < 8; ++tries) {
      const look = screenReads
        ? (await readScreen()).look
        : await readElement(`${id()}.look`)
      if (look.split(' ').includes(word)) return true
      await sleep(500)
    }
    return false
  }

  /** Does `act` until the fixture says it took, then reads the field. */
  const changeLook = async (
    name: CheckName,
    round: number,
    word: string,
    expected: string,
    act: () => Promise<void>
  ): Promise<void> => {
    let reached = false
    for (let tries = 0; tries < 2 && !reached; ++tries) {
      await act()
      reached = await waitForLook(word)
    }
    // Lets the colours, the icons and the spinner's room arrive:
    await sleep(800)
    check(name, round, word, expected, await readField(), { reached })
  }

  const changeLooks = async (
    name: CheckName,
    round: number,
    expected: string
  ): Promise<void> => {
    const toggle = (text: string) => async () => {
      await tapFirm(device, { text })
    }
    const steps: Array<[string, () => Promise<void>]> = [
      ['disabled', toggle(DISABLE_SWITCH)],
      ['enabled', toggle(DISABLE_SWITCH)],
      ['spinner', toggle(SPINNER_SWITCH)],
      ['plain', toggle(SPINNER_SWITCH)],
      ['focused', focus],
      // A tap beside the field closes the keyboard, and so takes the focus:
      [
        'blurred',
        async () => {
          await tapFirm(device, { id: `${id()}.held` })
        }
      ]
    ]
    for (const [word, act] of steps)
      await changeLook(name, round, word, expected, act)
  }

  const left = async (times: number): Promise<void> => {
    for (let i = 0; i < times; ++i) await device.pressKey({ key: 'dpad_left' })
  }

  // ------------------------------------------------------------------

  const readNewField = async (): Promise<void> => {
    clearPoint = undefined
    emptyText = ''
    const seen = await read()
    if (seen.held === '[]') emptyText = seen.field
  }

  const showField = async (next: {
    setup: number
    field: string
  }): Promise<void> => {
    ;({ setup, field } = next)
    await device.assertVisible({ id: `${id()}.held`, timeout: 15000 })
  }

  const measure: Measure = {
    record,

    async launch() {
      await launchComponent(ctx, MEASURE_FIXTURE, 'phone')
      slowMs = 0
      await showField({ setup: 1, field: 'simple' })
      record.phone = await readElement('measure.phone')
      if (!isAndroid) {
        // Whichever way is quicker on this phone for the two texts:
        const started = now()
        await readScreen()
        const middle = now()
        screenReads = false
        await read()
        screenReads = middle - started < now() - middle
        ctx.log(
          `screen read ${middle - started} ms, by element ${now() - middle} ms`
        )
      }
      await readNewField()
      save()
    },

    async choose(wantedSetup, wantedField) {
      const count = SETUP_FIELDS.length
      const setupTaps = (wantedSetup - setup + count) % count
      for (let i = 0; i < setupTaps; ++i) {
        const next = (setup % count) + 1
        await tapFirm(device, { id: 'measure.setup' })
        await showField({
          setup: next,
          field: SETUP_FIELDS[next - 1].includes(field) ? field : 'simple'
        })
      }
      const fields = SETUP_FIELDS[setup - 1]
      const from = fields.indexOf(field)
      const fieldTaps =
        (fields.indexOf(wantedField) - from + fields.length) % fields.length
      for (let i = 1; i <= fieldTaps; ++i) {
        await tapFirm(device, { id: 'measure.field' })
        await showField({ setup, field: fields[(from + i) % fields.length] })
      }
      await readNewField()
    },

    async setSlow(on) {
      for (let tries = 0; tries < 3; ++tries) {
        const seen = Number(await readElement('measure.slow'))
        if (seen > 0 === on) {
          slowMs = seen
          if (on) record.slowConstant = seen
          return
        }
        await tapFirm(device, { text: 'Slow screen' })
        await sleep(1000)
      }
      throw new CheckpointFailure('The slow screen switch does not turn')
    },

    async typeTexts(texts) {
      await focus()
      for (const typed of texts) {
        const answer = await type(typed)
        await noteText({ kind: 'typing', typed, expected: typed }, answer)
        await clear()
      }
    },

    async typeInMiddle(base, letters) {
      await focus()
      const before = await type(base)
      await settle({ field: base, held: base })
      await left(3)
      const at = base.length - 3
      const expected = base.slice(0, at) + letters + base.slice(at)
      const answer = await type(letters)
      await noteText(
        { kind: 'middle', typed: letters, expected },
        before.note === '' ? answer : before
      )
      await clear()
    },

    async appTexts(round, letters) {
      await focus()
      const step = async (
        name: string,
        expected: string,
        act: () => Promise<MasonNote>
      ): Promise<void> => {
        const note = await act()
        const seen = await settle({ field: expected, held: expected }, true)
        check('appText', round, name, expected, seen, { held: expected, note })
      }
      const tap = (name: 'set' | 'empty') => async (): Promise<MasonNote> => {
        await press(name)
        return ''
      }
      const typeMore = (text: string) => async () => (await type(text)).note

      const [first, second, third] = letters
      await step('type', first, typeMore(first))
      await step('set', SET_TEXT, tap('set'))
      await step('type more', SET_TEXT + second, typeMore(second))
      await step('set again', SET_TEXT, tap('set'))
      await step('type more again', SET_TEXT + third, typeMore(third))
      await step('empty', '', tap('empty'))
      const seen = await read()
      if (seen.field !== '' || seen.held !== '[]') await clear()
    },

    async numbers(round) {
      await focus()
      // `123456`, whose separator says which locale the phone has:
      const whole = await type('123456')
      const shown = (await settle({ field: '123,456', held: '123456' })).field
      const group = shown.length === 7 ? shown[3] : ','
      const point = group === ',' ? '.' : ','
      const start = ['123', '456'].join(group)
      await left(6)
      const nine = await type('9')
      const middle = ['1', '923', '456'].join(group)
      const between = await settle({ field: middle }, true)
      const eight = await type('8')
      const expected = ['19', '823', '456'].join(group)
      const end = await settle({ field: expected }, true)
      check(
        'numberCursor',
        round,
        'typed',
        start,
        {
          field: shown,
          held: '',
          look: ''
        },
        { note: whole.note }
      )
      check('numberCursor', round, 'first digit', middle, between, {
        note: nine.note
      })
      check('numberCursor', round, 'second digit', expected, end, {
        note: eight.note,
        held: '19823456'
      })
      await clear()

      const price = `1${point}23`
      await type(price)
      await settle({ field: price })
      const extra = await type('45')
      // The shown text does not change, so give the letters time to arrive:
      await sleep(1500)
      check(
        'extraDecimals',
        round,
        'two in a row',
        price,
        await settle({ field: price }, true),
        { note: extra.note }
      )
      await clear()

      await type(price)
      await settle({ field: price })
      await left(1)
      await type(point)
      await sleep(1500)
      const rejected = await settle({ field: price }, true)
      check('rejectedSeparator', round, 'separator', price, rejected)
      await type('9')
      const landed = `1${point}29`
      check(
        'rejectedSeparator',
        round,
        'next digit',
        landed,
        await settle({ field: landed }, true)
      )
      await clear()
    },

    async lookSet(round) {
      await press('set')
      const seen = await settle({ field: SET_TEXT, held: SET_TEXT }, true)
      check('lookSet', round, 'set', SET_TEXT, seen, { held: SET_TEXT })
      await changeLooks('lookSet', round, SET_TEXT)
    },

    async lookTyped(round, letters) {
      await focus()
      const expected = '500' + letters
      const { note } = await type(letters)
      const seen = await settle({ field: expected, held: expected }, true)
      check('lookTyped', round, 'typed', expected, seen, {
        held: expected,
        note
      })
      await changeLooks('lookTyped', round, expected)
    },

    finish() {
      record.finishedAt = new Date(now()).toISOString()
      save()
      const lost = record.texts.filter(entry => entry.lost).length
      const failed = record.checks.filter(entry => !entry.ok).length
      ctx.log(
        `${record.texts.length} of ${opts.planned.texts} texts, ${lost} lost; ` +
          `${record.checks.length} checks, ${failed} not passed`
      )
    }
  }
  return measure
}
