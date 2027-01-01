import {
  type FixtureSwitch,
  MOUNTED_TEXT,
  PLACEHOLDERS,
  SET_NUMBER,
  SET_TEXT,
  SHORT_LENGTH,
  SHORT_MESSAGE,
  TEXT_INPUT_SECTIONS,
  TEXT_INPUT_SWITCHES
} from '../../src/testing/textInputs'
import type { EdgeE2eContext } from '../core/context'
import {
  findInHierarchy,
  type HierarchyNode,
  isCommandFailure
} from '../core/device'
import { CheckpointFailure, HarnessError, saveRunFile } from '../core/result'
import { dragScreen } from './component'
import { tapFirm } from './tap'

/** Every text typed and every check made, in the run's directory. */
export const TYPING_FILE = 'typing.json'

const SECTION_IDS: string[] = TEXT_INPUT_SECTIONS.map(({ id }) => id)
const EMPTY = { field: '', held: '' }

/** Longer than several of the slow screen's renders. */
const QUIET_MS = 3000
/** Time for a late write to land on a text that must stay. */
const HOLD_MS = 1500
/** Time for colours, icons and the keyboard to arrive. */
const MOTION_MS = 800
/** The longest a focus may take to come or go. */
const FOCUS_LIMIT_MS = 5000
const SETTLE_LIMIT_MS = 60000

/** Shares of the screen's height a drag moves between, clear of its edges. */
const DRAG_LOW = 0.8
const DRAG_HIGH = 0.2
/** Where a section's held text must be for its field and both buttons to stay above the keyboard. */
const TYPING_ZONE: Zone = { from: 0.08, to: 0.28 }
/** Where it must be for its field to be on screen. */
const READING_ZONE: Zone = { from: 0.05, to: 0.8 }
const SWITCH_ZONE: Zone = { from: 0.05, to: 0.5 }

const LOST_SHOTS = 5
const SWITCH_TAPS = 3

interface Zone {
  from: number
  to: number
}

export interface TextEntry {
  kind: 'typed' | 'middle'
  section: string
  slow: boolean
  typed: string
  /** What the field must hold. */
  expected: string
  field: string
  held: string
  /** Mason's whole answer. What its note can tell: see `saysLost`. */
  answer: string
  lost: boolean
}

export interface CheckEntry {
  name: string
  section: string
  slow: boolean
  /** The texts are missing when a step failed, so that none was read. */
  expected?: string
  field?: string
  held?: string
  answer: string
  ok: boolean
  /** Why it failed, when the texts do not say. */
  problem?: string
}

interface Reading {
  field: string
  held: string
  /** An iPhone names no focused element, so there it is whether the keyboard is up. */
  focused: boolean
}

export interface TypingOptions {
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

/** Every note of Mason's that letters went missing, word for word. */
const LOSS_NOTES = [
  '(retyped after dropped characters)',
  '(warning: characters were dropped and the field could not be cleared to retry)',
  '(warning: characters were dropped and retyping failed)',
  '(warning: characters are still missing after retyping)'
]

/**
 * Whether Mason says that letters went missing. On Android `inputText` reads
 * the field back, and types the text again when the whole field reads shorter
 * than it. A letter that was missing then, and came back, shows nowhere else.
 *
 * So the note can only tell for a text typed into an empty field, and there a
 * number's separators can still make up for a lost digit. Letters added to a
 * text are judged by the settled text alone: one lost and put back is not seen.
 */
export function saysLost(answer: string): boolean {
  return LOSS_NOTES.some(note => answer.endsWith(` ${note}`))
}

/**
 * Mason's answer to typing `text`, once it is one this rig can read. A missing
 * answer, or one worded otherwise, could hide a loss, so it ends the run.
 * Android's must also say that it typed by key events: a text set in one change
 * cannot lose a letter.
 */
export function readAnswer(
  answer: string | undefined,
  text: string,
  isAndroid: boolean
): string {
  const start = `Entered text${isAndroid ? ' (keyPress)' : ''}: `
  // Mason leaves a very short text as it is:
  const isKnown = [`<redacted, ${text.length} chars>`, text].some(typed =>
    ['', ...LOSS_NOTES.map(note => ` ${note}`)].some(
      note => answer === start + typed + note
    )
  )
  if (answer == null || !isKnown) {
    throw new HarnessError(
      `Mason's answer to typing ${JSON.stringify(text)} is not one the rig ` +
        `knows, so a lost letter could go unseen: ${JSON.stringify(answer)}`
    )
  }
  return answer
}

/** The steps of a typing scenario, and what became of each. */
export interface Typing {
  readonly texts: TextEntry[]
  readonly checks: CheckEntry[]
  /**
   * Runs one part of the scenario on a section's field, and empties the field
   * after it. A step that fails is noted as a failed check, and the next part
   * still runs.
   */
  part: (
    name: string,
    section: string,
    fn: () => Promise<void>
  ) => Promise<void>
  /**
   * A switch that does not turn is noted as a failed check, and its error ends
   * the scenario, whose `finish` then gives the counts.
   */
  setSlow: (on: boolean) => Promise<void>
  /** Types each text once, and clears the field after it. */
  typeTexts: (texts: string[]) => Promise<void>
  /** Types each `letters` three places before the end of its `base`. */
  typeInMiddle: (
    words: Array<{ base: string; letters: string }>
  ) => Promise<void>
  /** The app sets its own text twice, with typing in between, then empties it. */
  appTexts: (letters: string[]) => Promise<void>
  /** Two digits typed after the first one of a number that gains separators. */
  numberCursor: (times: number) => Promise<void>
  /** A number with two decimals more than the field shows. */
  longNumber: () => Promise<void>
  /** More letters than the ten-letter field holds. */
  shortField: (letters: string) => Promise<void>
  /** A text the app set stays while the field's look changes. */
  lookOfSetText: (spinner: boolean) => Promise<void>
  /** So does one typed after the field mounted with a text. */
  lookOfTypedText: (letters: string, spinner: boolean) => Promise<void>
  /** Fails with the counts and the list when anything was lost or failed. */
  finish: () => void
}

/**
 * Types into the `text-inputs` fixture once its launch is done. Whatever is
 * lost is noted and never typed again, so a run counts every loss.
 */
export function makeTyping(
  ctx: EdgeE2eContext,
  role: string,
  opts: TypingOptions = {}
): Typing {
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = opts
  const device = ctx.device(role)
  const isAndroid = ctx.platform(role) === 'android'
  const texts: TextEntry[] = []
  const checks: CheckEntry[] = []
  let section = SECTION_IDS[0]
  let slow = false
  let shots = 0
  /** The latest reading, of the section's field. */
  let lastSeen: Reading | undefined

  const save = (): void => {
    saveRunFile(
      ctx.runDir,
      TYPING_FILE,
      new TextEncoder().encode(
        JSON.stringify({ texts, checks }, null, 1) + '\n'
      )
    )
  }

  // ------------------------------------------------------------------
  // Reading
  // ------------------------------------------------------------------

  const textOf = (text: string): string =>
    PLACEHOLDERS.includes(text) ? '' : text

  /** The field's text and the app's, read from the whole screen. */
  const read = async (): Promise<Reading> => {
    const screen = await device.hierarchy()
    const input = findInHierarchy(screen, { id: `${section}.textInput` })
    return {
      field: textOf(input?.text ?? ''),
      held: findInHierarchy(screen, { id: `${section}.held` })?.text ?? '',
      // An iPhone names no focused element, but it lists its keyboard:
      focused: isAndroid ? input?.focused === true : hasKeyboard(screen)
    }
  }

  /**
   * Reads until the field and the app hold what they must, or until neither
   * has changed for longer than the slow renders take. With `hold` they must
   * still hold it once a late write has had the time to land.
   */
  const settle = async (
    expected: { field: string; held?: string },
    hold = false
  ): Promise<Reading> => {
    const start = now()
    const until = start + SETTLE_LIMIT_MS
    const heldFrom = hold ? start + HOLD_MS : start
    let last: Reading | undefined
    let since = start
    while (true) {
      // What a slow phone answers can be as old as the question:
      const asked = now()
      const seen = await read()
      const time = now()
      if (last?.field !== seen.field || last.held !== seen.held) since = time
      last = lastSeen = seen
      if (asked >= heldFrom && matches(seen, expected)) return seen
      const quiet = time - Math.max(since, heldFrom)
      if (quiet >= QUIET_MS || time > until) return seen
      await sleep(300)
    }
  }

  // ------------------------------------------------------------------
  // Moving around the fixture
  // ------------------------------------------------------------------

  const isOnScreen = (screen: HierarchyNode, id: string): boolean =>
    findInHierarchy(screen, { id: `${id}.held` }) != null

  /**
   * Drags the fixture by its left gutter, clear of every field, until `find`
   * gives an element whose top is in `zone`. `isAbove` says where an element
   * that is not on screen is.
   */
  const bring = async (
    what: string,
    zone: Zone,
    find: (screen: HierarchyNode) => HierarchyNode | undefined,
    isAbove: (screen: HierarchyNode) => boolean
  ): Promise<HierarchyNode> =>
    await dragScreen(ctx, {
      role,
      missing: () => what,
      rest: async () => await device.waitForAnimationToEnd({}),
      next(screen, { height }) {
        const longest = DRAG_LOW - DRAG_HIGH
        const bounds = findBounds(find(screen))
        const top = bounds == null ? undefined : bounds.y / height
        if (top != null && top >= zone.from && top <= zone.to) return
        // How far the content must move up; negative is down:
        const wanted =
          top == null
            ? isAbove(screen)
              ? -longest
              : longest
            : top - (zone.from + zone.to) / 2
        const by = Math.max(-longest, Math.min(longest, wanted))
        const from = by > 0 ? DRAG_LOW : DRAG_HIGH
        const isLost =
          top == null && !SECTION_IDS.some(id => isOnScreen(screen, id))
        return { from, to: from - by, isLost }
      }
    })

  const bringSection = async (zone: Zone): Promise<void> => {
    const place = SECTION_IDS.indexOf(section)
    await bring(
      section,
      zone,
      screen => findInHierarchy(screen, { id: `${section}.held` }),
      screen => SECTION_IDS.some((id, i) => i > place && isOnScreen(screen, id))
    )
  }

  /** Turns a switch, and reads from the switch itself that it turned. */
  const turnSwitch = async (
    { id, label }: FixtureSwitch,
    on: boolean
  ): Promise<void> => {
    for (let taps = 0; ; ++taps) {
      const shown = await bring(
        label,
        SWITCH_ZONE,
        screen => findInHierarchy(screen, { text: label }),
        () => true
      )
      if (isSwitchOn(shown, id) === on) return
      if (taps === SWITCH_TAPS) break
      await tapFirm(device, { text: label })
      await sleep(MOTION_MS)
    }
    throw new CheckpointFailure(
      `The switch ${label} does not turn ${on ? 'on' : 'off'}`
    )
  }

  const focus = async (): Promise<void> => {
    await tapFirm(device, { id: `${section}.textInput` })
  }

  /**
   * Waits for the focus to come or go, and for the keyboard to come to rest. A
   * field that does not do as told is left for the checks to note.
   */
  const waitFocus = async (wanted: boolean): Promise<void> => {
    const until = now() + FOCUS_LIMIT_MS
    while ((await read()).focused !== wanted) {
      if (now() > until) return
      await sleep(300)
    }
    await device.waitForAnimationToEnd({})
  }

  /** A tap beside the field closes the keyboard, and so takes the focus. */
  const blur = async (): Promise<void> => {
    await tapFirm(device, { id: `${section}.held` })
    await waitFocus(false)
  }

  /** Puts the section where the keyboard covers none of it, and focuses it. */
  const openField = async (): Promise<void> => {
    await bringSection(TYPING_ZONE)
    await focus()
    await waitFocus(true)
  }

  // ------------------------------------------------------------------
  // Typing and judging
  // ------------------------------------------------------------------

  /** Types into the focused field, and gives Mason's answer. */
  const type = async (text: string): Promise<string> => {
    // By key events: without them Mason sets the whole text in one change,
    // in which no letter can be lost. An iPhone always types.
    const params = isAndroid ? { text, keyPress: true } : { text }
    const { message } = await device.inputText(params)
    return readAnswer(message, text, isAndroid)
  }

  const noteText = async (
    entry: Pick<TextEntry, 'kind' | 'typed' | 'expected' | 'answer'>
  ): Promise<void> => {
    const { answer, expected } = entry
    const wanted = { field: expected, held: expected }
    const { field, held } = await settle(wanted)
    const lost = saysLost(answer) || !matches({ field, held }, wanted)
    texts.push({ ...entry, section, slow, field, held, lost })
    save()
    if (!lost) return
    ctx.log(`LOST ${describeText(texts[texts.length - 1])}`)
    if (++shots > LOST_SHOTS) return
    saveRunFile(ctx.runDir, `lost-${shots}.png`, await device.screenshot())
  }

  const noteCheck = (
    name: string,
    expected: { field: string; held?: string },
    seen: Pick<Reading, 'field' | 'held'>,
    extra: { answer?: string; problem?: string } = {}
  ): void => {
    const { answer = '', problem } = extra
    const ok = problem == null && !saysLost(answer) && matches(seen, expected)
    checks.push({
      name,
      section,
      slow,
      expected: expected.field,
      field: seen.field,
      held: seen.held,
      answer,
      ok,
      problem
    })
    save()
    if (!ok) ctx.log(`FAILED ${describeCheck(checks[checks.length - 1])}`)
  }

  /**
   * Notes a step that failed as a failed check. Only the app's failures: a
   * device's or the harness's ends the run.
   */
  const noteStopped = async (name: string, error: unknown): Promise<void> => {
    if (!isCommandFailure(error) && !(error instanceof CheckpointFailure))
      throw error
    checks.push({
      name,
      section,
      slow,
      answer: '',
      ok: false,
      problem: String(error)
    })
    save()
    ctx.log(`FAILED ${describeCheck(checks[checks.length - 1])}`)
    saveRunFile(
      ctx.runDir,
      `stopped-${checks.length}.png`,
      await device.screenshot()
    )
  }

  /** The app empties the field itself. */
  const emptyField = async (): Promise<Reading> => {
    await tapFirm(device, { id: `${section}.empty` })
    const seen = await settle(EMPTY)
    if (!matches(seen, EMPTY)) {
      throw new CheckpointFailure(`${section} cannot be emptied`)
    }
    return seen
  }

  /**
   * Taps clear and waits until the field and the app are empty, as a person
   * would before typing on. A field that keeps a text is noted, and emptied
   * by the app, so that the next text starts from nothing.
   */
  const clear = async (): Promise<void> => {
    const wasEmpty = lastSeen?.field === ''
    await tapFirm(device, { id: `${section}.clearIcon` })
    let seen = await settle(EMPTY)
    if (!matches(seen, EMPTY)) {
      noteCheck('clear', EMPTY, seen)
      seen = await emptyField()
    }
    // Clear takes the focus from a field that was empty already, as one whose
    // text was lost whole is. The keyboard may still be closing then:
    if (wasEmpty || !seen.focused) await focus()
  }

  const left = async (times: number): Promise<void> => {
    for (let i = 0; i < times; ++i) await device.pressKey({ key: 'dpad_left' })
  }

  const changeLooks = async (
    name: string,
    text: string,
    spinner: boolean
  ): Promise<void> => {
    const expected = { field: text, held: text }
    const check = async (step: string, problem?: string): Promise<void> => {
      noteCheck(`${name}, ${step}`, expected, await settle(expected, true), {
        problem
      })
    }
    for (const [which, on, off] of [
      [TEXT_INPUT_SWITCHES.disable, 'disabled', 'enabled'],
      ...(spinner
        ? [[TEXT_INPUT_SWITCHES.spinner, 'with spinner', 'no spinner'] as const]
        : [])
    ] as const) {
      for (const step of [on, off]) {
        await turnSwitch(which, step === on)
        await bringSection(READING_ZONE)
        await check(step)
      }
    }
    await openField()
    await check(
      'focused',
      (await read()).focused ? undefined : 'it took no focus'
    )
    await blur()
    await check(
      'blurred',
      (await read()).focused ? 'it kept the focus' : undefined
    )
  }

  /** Taps one of the buttons with which the app sets the text itself. */
  const press = async (
    name: string,
    button: 'set' | 'empty',
    text: string
  ): Promise<void> => {
    await tapFirm(device, { id: `${section}.${button}` })
    const expected = { field: text, held: text }
    noteCheck(name, expected, await settle(expected, true))
  }

  const typeMore = async (
    name: string,
    letters: string,
    text: string
  ): Promise<void> => {
    const answer = await type(letters)
    const expected = { field: text, held: text }
    noteCheck(name, expected, await settle(expected, true), { answer })
  }

  const typeInNumber = async (): Promise<void> => {
    const whole = await type('123456')
    // The separator says which locale the phone has:
    const shown = await settle({ field: '123,456', held: '123456' })
    const { group } = separatorsOf(shown.field)
    noteCheck(
      'number',
      { field: ['123', '456'].join(group), held: '123456' },
      shown,
      { answer: whole }
    )
    await left(6)
    const steps = [
      { digit: '9', groups: ['1', '923', '456'] },
      { digit: '8', groups: ['19', '823', '456'] }
    ]
    for (const { digit, groups } of steps) {
      const answer = await type(digit)
      const expected = { field: groups.join(group), held: groups.join('') }
      noteCheck(
        `${digit} in the number`,
        expected,
        await settle(expected, true),
        { answer }
      )
    }
    await clear()
  }

  return {
    texts,
    checks,

    async part(name, id, fn) {
      section = id
      ctx.log(`${id}: ${name}${slow ? ', slow screen on' : ''}`)
      try {
        await fn()
      } catch (error: unknown) {
        await noteStopped(name, error)
      }
      // Leaves the field empty and the keyboard closed for the next part. A
      // drag cannot start on the keyboard:
      try {
        if ((await read()).focused) await blur()
        await bringSection(TYPING_ZONE)
        if (!matches(await read(), EMPTY)) await emptyField()
      } catch (error: unknown) {
        await noteStopped(`${name}, emptied after it`, error)
      }
    },

    async setSlow(on) {
      try {
        await turnSwitch(TEXT_INPUT_SWITCHES.slow, on)
      } catch (error: unknown) {
        await noteStopped(`slow screen ${on ? 'on' : 'off'}`, error)
        // The rest would run on the wrong screen:
        throw error
      }
      slow = on
    },

    async typeTexts(words) {
      await openField()
      for (const typed of words) {
        const answer = await type(typed)
        await noteText({ kind: 'typed', typed, expected: typed, answer })
        await clear()
      }
    },

    async typeInMiddle(words) {
      await openField()
      for (const { base, letters } of words) {
        const first = await type(base)
        await settle({ field: base, held: base })
        await left(3)
        const at = base.length - 3
        const expected = base.slice(0, at) + letters + base.slice(at)
        const second = await type(letters)
        // The word went into an empty field, so a loss note is about it:
        await noteText({
          kind: 'middle',
          typed: letters,
          expected,
          answer: saysLost(first) ? first : second
        })
        await clear()
      }
    },

    async appTexts([first, second]) {
      await openField()
      await press('set', 'set', SET_TEXT)
      await typeMore('typed after set', first, SET_TEXT + first)
      await press('set again', 'set', SET_TEXT)
      await typeMore('typed after set again', second, SET_TEXT + second)
      await press('empty', 'empty', '')
    },

    async numberCursor(times) {
      await openField()
      for (let i = 0; i < times; ++i) await typeInNumber()
    },

    async longNumber() {
      await openField()
      // The set number has both separators of the phone's locale:
      await tapFirm(device, { id: `${section}.set` })
      const set = await settle({ field: '1,234.5', held: SET_NUMBER }, true)
      const { group, point } = separatorsOf(set.field)
      noteCheck(
        'set number',
        { field: ['1', '234'].join(group) + point + '5', held: SET_NUMBER },
        set
      )
      await clear()
      const answer = await type(`1234567${point}8912`)
      const expected = {
        field: ['1', '234', '567'].join(group) + point + '89'
      }
      const seen = await settle(expected, true)
      // KNOWN: the field cuts the decimals it shows, and hands the app the
      // number from before the cut. How many the app then holds depends on
      // whether the next key came before the cut or after it:
      const isHeld = /^\[1234567\.89\d{1,2}\]$/.test(seen.held)
      noteCheck('long number', expected, seen, {
        answer,
        problem: isHeld ? undefined : 'the app holds another number'
      })
      await clear()
    },

    async shortField(letters) {
      await openField()
      // Mason warns of the letters the field cuts, so its answer is left out:
      await type(letters)
      const text = letters.slice(0, SHORT_LENGTH)
      const expected = { field: text, held: text }
      const seen = await settle(expected, true)
      const screen = await device.hierarchy()
      noteCheck('ten letters', expected, seen, {
        problem:
          findInHierarchy(screen, { text: SHORT_MESSAGE }) == null
            ? 'it shows no message'
            : undefined
      })
      await clear()
    },

    async lookOfSetText(spinner) {
      await bringSection(TYPING_ZONE)
      await press('set', 'set', SET_TEXT)
      await changeLooks('set text', SET_TEXT, spinner)
      await press('empty', 'empty', '')
    },

    async lookOfTypedText(letters, spinner) {
      await openField()
      const text = MOUNTED_TEXT + letters
      await typeMore('typed after mounting', letters, text)
      await blur()
      await changeLooks('typed text', text, spinner)
      await press('empty', 'empty', '')
    },

    finish
  }

  function finish(): void {
    save()
    for (const on of [false, true]) {
      ctx.log(`slow screen ${on ? 'on' : 'off'}: ${countsOf(on)}`)
    }
    const problems = [
      ...texts.filter(entry => entry.lost).map(describeText),
      ...checks.filter(entry => !entry.ok).map(describeCheck)
    ]
    if (problems.length === 0) return
    throw new CheckpointFailure(
      [
        `slow screen off: ${countsOf(false)}`,
        `slow screen on: ${countsOf(true)}`,
        ...problems
      ].join('\n')
    )
  }

  function countsOf(on: boolean): string {
    const count = (kind: TextEntry['kind']): string => {
      const all = texts.filter(
        entry => entry.slow === on && entry.kind === kind
      )
      return `${all.filter(entry => entry.lost).length} of ${all.length}`
    }
    const made = checks.filter(entry => entry.slow === on)
    return (
      `${count('typed')} typed texts lost, ` +
      `${count('middle')} texts in the middle lost, ` +
      `${made.filter(entry => !entry.ok).length} of ${
        made.length
      } checks failed`
    )
  }
}

function matches(
  seen: { field: string; held: string },
  expected: { field: string; held?: string }
): boolean {
  return (
    seen.field === expected.field &&
    (expected.held == null || seen.held === `[${expected.held}]`)
  )
}

function findBounds(node?: HierarchyNode): HierarchyNode['bounds'] {
  const { bounds } = node ?? {}
  return bounds == null || bounds.height <= 0 ? undefined : bounds
}

function nodesOf(node: HierarchyNode): HierarchyNode[] {
  return [node, ...(node.children ?? []).flatMap(nodesOf)]
}

function hasKeyboard(screen: HierarchyNode): boolean {
  return nodesOf(screen).some(({ type }) => type === 'Keyboard')
}

/**
 * Whether a switch is on, or undefined when it is not on screen. Android gives
 * the state as `checked`, an iPhone as the text `1`.
 */
function isSwitchOn(screen: HierarchyNode, id: string): boolean | undefined {
  const node = findInHierarchy(screen, { id })
  return node == null ? undefined : node.checked === true || node.text === '1'
}

/** The thousands and decimal separators of a number the field shows. */
function separatorsOf(shown: string): { group: string; point: string } {
  const group = /^\d+(\D)\d{3}/.exec(shown)?.[1] ?? ','
  return { group, point: group === ',' ? '.' : ',' }
}

function describe(
  what: string,
  entry: TextEntry | CheckEntry,
  why: string[]
): string {
  const { section, slow, expected, field, held } = entry
  const texts =
    expected == null
      ? []
      : [
          `expected ${JSON.stringify(expected)}, the field shows ` +
            `${JSON.stringify(field)} and the app holds ${JSON.stringify(held)}`
        ]
  return (
    `${section}, slow screen ${slow ? 'on' : 'off'}, ${what}: ` +
    [...texts, ...why].join('; ')
  )
}

const masonSays = (answer: string): string[] =>
  saysLost(answer) ? [`Mason: ${answer}`] : []

const describeText = (entry: TextEntry): string =>
  describe(
    entry.kind === 'typed' ? 'typed text' : `${entry.typed} in the middle`,
    entry,
    masonSays(entry.answer)
  )

const describeCheck = (entry: CheckEntry): string =>
  describe(entry.name, entry, [
    ...masonSays(entry.answer),
    ...(entry.problem == null ? [] : [entry.problem])
  ])
