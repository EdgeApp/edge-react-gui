import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MasonError } from '@edge.app/mason'
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import {
  MOUNTED_TEXT,
  PLACEHOLDERS,
  SET_NUMBER,
  SET_TEXT,
  SHORT_LENGTH,
  SHORT_MESSAGE,
  TEXT_INPUT_SECTIONS,
  TEXT_INPUT_SWITCHES
} from '../../src/testing/textInputs'
import {
  type CheckEntry,
  madeUpWords,
  makeTyping,
  readAnswer,
  saysLost,
  type TextEntry,
  TYPING_FILE,
  type TypingOptions
} from '../rigs/textTyping'
import { commandFailure, stepResult } from '../test/fakeDevice'
import spec from '../tests/components/textInputs/typing.e2e'
import type { EdgeE2eContext } from './context'
import type { EdgeDevice, HierarchyNode } from './device'
import { CheckpointFailure, HarnessError } from './result'

const SWITCHES = Object.values(TEXT_INPUT_SWITCHES)
const SECTIONS = TEXT_INPUT_SECTIONS.map(({ id }) => id)
const HEIGHT = 1000
const SECTION_HEIGHT = 350
/** As on a Galaxy S23, whose keyboard is taller than the other phones'. */
const KEYBOARD_TOP = 560

interface Faults {
  /** What the field ends up with for the n-th typed text. */
  typed?: (id: string, text: string, n: number) => string | undefined
  /** Mason's note after its answer. */
  note?: (id: string, text: string) => string | undefined
  /** Mason's whole answer, or none at all. */
  answer?: { message?: string }
  /** How long a typed word takes to show, in the field and in the app. */
  lateMs?: number
  /** When an older text is written over the one the app set. */
  writeBackMs?: number
  /** How long after its question a screen's answer comes. */
  readMs?: number
  /** What the number field shows for the number the app sets. */
  setNumber?: string
  /** The cursor of a number goes to the end when it gains a separator. */
  cursorJumps?: boolean
  /** The field shows an empty text once it is disabled. */
  looksLost?: string
  /** The clear icon leaves the text. */
  clearFails?: boolean
  /** An id whose tap fails as a step. */
  noTap?: string
  /** The taps a switch ignores before it turns. */
  deafTaps?: number
  /** The app's own button leaves the text. */
  emptyFails?: boolean
  noMessage?: boolean
  noScroll?: boolean
  noFocus?: boolean
  /** A tap beside the field leaves it the focus. */
  keepsFocus?: boolean
  /** The first drag leaves the app. */
  dragLeaves?: boolean
  /** What the scenario's last checkpoint throws. */
  lastCheckpoint?: Error
  /** A German phone: 1.234,5. */
  commaPoint?: boolean
}

/** A phone showing the fixture: enough of it for the rig to drive. */
class FakePhone {
  clock = 0
  later: Array<{ at: number; run: () => void }> = []
  offset = 0
  on: Record<string, boolean> = {}
  focused: string | undefined
  front = 'app'
  held: Record<string, string> = Object.fromEntries(
    SECTIONS.map(id => [id, id.endsWith('Mounted') ? MOUNTED_TEXT : ''])
  )

  shown: Record<string, string> = { ...this.held }
  cursor = 0
  typed = 0
  swipes = 0
  switchTaps = 0
  inputs: Array<Record<string, unknown>> = []
  recorded: string[] = []
  logs: string[] = []
  checkpoints: string[] = []
  size: { width: number; height: number } | undefined = {
    width: 400,
    height: HEIGHT
  }

  constructor(
    readonly platform: 'android' | 'ios',
    readonly faults: Faults = {}
  ) {}

  get time(): number {
    return this.clock
  }

  /** Runs what is due on the way. */
  set time(time: number) {
    this.clock = time
    const due = this.later.filter(({ at }) => at <= time)
    this.later = this.later.filter(({ at }) => at > time)
    for (const { run } of due) run()
  }

  after(ms: number, run: () => void): void {
    this.later.push({ at: this.time + ms, run })
  }

  put(id: string, held: string): void {
    this.held[id] = held
    this.shown[id] = this.show(id, held)
    this.cursor = this.shown[id].length
  }

  show(id: string, held: string): string {
    if (id === 'appFilledShort') return held.slice(0, SHORT_LENGTH)
    if (id !== 'appFilledNumber') return held
    const [group, point] = this.faults.commaPoint === true ? '.,' : ',.'
    const [whole, decimals] = held.split('.')
    return (
      whole.replace(/\B(?=(\d{3})+(?!\d))/g, group) +
      (decimals == null ? '' : point + decimals.slice(0, 2))
    )
  }

  key(id: string, letter: string): void {
    const after = this.shown[id].slice(this.cursor)
    const raw = this.shown[id].slice(0, this.cursor) + letter + after
    if (id === 'appFilledShort' && raw.length > SHORT_LENGTH) return
    if (id === 'appFilledNumber') {
      this.held[id] =
        this.faults.commaPoint === true
          ? raw.replace(/\./g, '').replace(',', '.')
          : raw.replace(/,/g, '')
      this.shown[id] = this.show(id, this.held[id])
      this.cursor =
        this.faults.cursorJumps === true
          ? this.shown[id].length
          : this.shown[id].length - after.length
      return
    }
    this.held[id] = this.shown[id] = raw
    this.cursor += 1
  }

  /** The screen's nodes; an iPhone also lists what is scrolled off it. */
  nodes(): HierarchyNode[] {
    if (this.front !== 'app') return []
    const isAndroid = this.platform === 'android'
    const out: HierarchyNode[] = []
    const add = (y: number, node: HierarchyNode): void => {
      const top = y - this.offset
      if (isAndroid && (top < 0 || top > HEIGHT)) return
      out.push({ ...node, bounds: { x: 20, y: top, width: 300, height: 30 } })
    }
    SWITCHES.forEach(({ id, label }, i) => {
      add(84 + 64 * i, { text: label })
      const on = this.on[label]
      add(
        84 + 64 * i,
        isAndroid ? { id, checked: on } : { id, text: on ? '1' : '0' }
      )
    })
    SECTIONS.forEach((id, i) => {
      const y = 357 + SECTION_HEIGHT * i
      const hint = id.includes('Simple') ? PLACEHOLDERS[0] : ''
      add(y, { id: `${id}.held`, text: `[${this.held[id]}]` })
      add(y + 60, {
        id: `${id}.textInput`,
        text: this.shown[id] === '' ? hint : this.shown[id],
        ...(isAndroid && this.focused === id ? { focused: true } : {})
      })
      add(y + 60, { id: `${id}.clearIcon` })
      if (
        id === 'appFilledShort' &&
        this.shown[id].length === SHORT_LENGTH &&
        this.faults.noMessage !== true
      )
        add(y + 90, { text: SHORT_MESSAGE })
      add(y + 145, { id: `${id}.set`, text: 'Set text' })
      add(y + 212, { id: `${id}.empty`, text: 'Empty text' })
    })
    if (this.focused != null) out.push({ type: 'Keyboard' })
    return out
  }

  tap(params: { id?: string; text?: string; point?: string }): void {
    const { id, text, point } = params
    if (point != null) throw commandFailure(`nothing at ${point}`)
    const node = this.nodes().find(node =>
      id == null ? node.text === text : node.id === id
    )
    const y = node?.bounds?.y ?? -1
    if (id != null && id === this.faults.noTap) throw commandFailure(id)
    if (y < 0 || y > (this.focused == null ? HEIGHT : KEYBOARD_TOP))
      throw commandFailure(`nothing to tap at ${JSON.stringify(params)}`)
    if (text != null) {
      this.switchTaps += 1
      if (this.switchTaps <= (this.faults.deafTaps ?? 0)) return
      this.on[text] = !this.on[text]
      const lost = this.faults.looksLost
      if (lost != null && text === TEXT_INPUT_SWITCHES.disable.label)
        this.shown[lost] = ''
      return
    }
    const [section, part] = (id ?? '').split('.')
    if (part === 'textInput' && this.faults.noFocus !== true) {
      this.focused = section
      this.cursor = this.shown[section].length
    } else if (part === 'held') {
      if (this.faults.keepsFocus !== true) this.focused = undefined
    } else if (part === 'set') {
      const { setNumber, writeBackMs } = this.faults
      const older = this.shown[section]
      const isNumber = section === 'appFilledNumber'
      this.put(section, isNumber ? SET_NUMBER : SET_TEXT)
      if (isNumber && setNumber != null) this.shown[section] = setNumber
      if (writeBackMs != null) {
        this.after(writeBackMs, () => {
          this.shown[section] = older
        })
      }
    } else if (part === 'empty') {
      if (this.faults.emptyFails !== true) this.put(section, '')
    } else if (part === 'clearIcon') {
      // The form fields let go of the focus when they are empty already:
      if (this.shown[section] === '' && section.includes('Filled'))
        this.focused = undefined
      if (this.faults.clearFails !== true) this.put(section, '')
    }
  }

  device(): EdgeDevice {
    const answer = (name: string, message?: string): unknown => ({
      ...stepResult(name),
      message
    })
    const fake = {
      killApp: async () => answer('killApp'),
      openLink: async () => answer('openLink'),
      assertVisible: async () => answer('assertVisible'),
      screenSize: async () => this.size,
      foregroundApp: async () => this.front,
      screenshot: async () => Uint8Array.from([1]),
      hierarchy: async () => {
        const { readMs } = this.faults
        if (readMs == null) this.time += 400
        const children = this.nodes()
        if (readMs != null) this.time += readMs
        return { children }
      },
      waitForAnimationToEnd: async () => {
        this.time += 800
        return answer('waitForAnimationToEnd')
      },
      tapOn: async (params: { text?: string }) => {
        if (params.text !== 'Just once') this.tap(params)
        return answer('tapOn')
      },
      pressKey: async () => {
        this.cursor = Math.max(0, this.cursor - 1)
        return answer('pressKey')
      },
      swipe: async (params: { startY: number; endY: number }) => {
        const { startY, endY } = params
        this.swipes += 1
        if (this.focused != null && startY > KEYBOARD_TOP)
          throw new Error('a drag started on the keyboard')
        if (this.faults.dragLeaves === true) this.front = 'launcher'
        if (this.faults.noScroll !== true)
          this.offset = Math.max(0, this.offset + startY - endY)
        return answer('swipe')
      },
      inputText: async (params: { text: string }) => {
        const id = this.focused
        if (id == null) throw commandFailure('no keyboard appeared')
        this.inputs.push(params)
        const n = ++this.typed
        const { text } = params
        const before = this.shown[id]
        for (const letter of text) this.key(id, letter)
        const instead = this.faults.typed?.(id, text, n)
        if (instead != null) this.put(id, instead)
        const { lateMs } = this.faults
        if (lateMs != null && text.length === 12) {
          const after = this.shown[id]
          this.put(id, before)
          this.after(lateMs, () => {
            this.put(id, after)
          })
        }
        const how = this.platform === 'android' ? ' (keyPress)' : ''
        const typed =
          text.length < 4 ? text : `<redacted, ${text.length} chars>`
        const note = this.faults.note?.(id, text) ?? ''
        const { message } = this.faults.answer ?? {
          message: `Entered text${how}: ${typed}${note}`
        }
        return answer('inputText', message)
      }
    }
    return fake as unknown as EdgeDevice
  }
}

const RETYPED = ' (retyped after dropped characters)'
const WARNING = ' (warning: characters are still missing after retyping)'

let runDir: string
beforeEach(() => {
  runDir = mkdtempSync(join(tmpdir(), 'textTyping-'))
})
afterEach(() => {
  rmSync(runDir, { recursive: true })
})

function contextOf(phone: FakePhone): EdgeE2eContext {
  const device = phone.device()
  const host = 'info.p07.example.com'
  const request = {
    host,
    method: 'GET',
    uri: '/',
    headers: { 'User-Agent': ['Edge/1'] }
  }
  return {
    runDir,
    device: () => device,
    platform: () => phone.platform,
    app: () => 'app',
    log: (line: string) => phone.logs.push(line),
    checkpoint: async (id: string) => {
      phone.checkpoints.push(id)
      const { lastCheckpoint } = phone.faults
      if (id === 'typed' && lastCheckpoint != null) throw lastCheckpoint
    },
    recordScreen: async (
      _role: string,
      name: string,
      fn: () => Promise<void>
    ) => {
      const before = phone.inputs.length
      await fn()
      phone.recorded.push(`${name} ${phone.inputs.length - before}`)
    },
    stack: {
      hosts: {
        login: `https://${host}`,
        info: `https://${host}`,
        sync: `https://${host}`
      },
      control: {
        serverLog: async () => ({
          to: 0,
          text: JSON.stringify({ request }) + '\n'
        })
      }
    }
  } as unknown as EdgeE2eContext
}

const clockOf = (phone: FakePhone): TypingOptions => ({
  now: () => phone.time,
  sleep: async ms => {
    phone.time += ms
  }
})

interface Outcome {
  texts: TextEntry[]
  checks: CheckEntry[]
  failure?: unknown
}

async function run(scenario: string, phone: FakePhone): Promise<Outcome> {
  const act = spec.scenarios[scenario] as (
    ctx: EdgeE2eContext,
    opts: TypingOptions
  ) => Promise<void>
  let failure: unknown
  await act(contextOf(phone), clockOf(phone)).catch((error: unknown) => {
    failure = error
  })
  if (phone.inputs.length === 0) throw failure
  const file = JSON.parse(readFileSync(join(runDir, TYPING_FILE), 'utf8'))
  return { ...file, failure }
}

const count = (texts: TextEntry[], kind: string, slow: boolean): number =>
  texts.filter(entry => entry.kind === kind && entry.slow === slow).length

describe('the typing scenarios', () => {
  it('makes up words that differ, of plain letters', () => {
    const words = [1, 2, 3].flatMap(seed => madeUpWords(seed, 200, 12))
    expect(new Set(words).size).toBe(600)
    for (const word of words) expect(word).toMatch(/^[a-z]{12}$/)
    expect(madeUpWords(1, 5, 12)).toEqual(words.slice(0, 5))
  })

  it("reads a loss from each of Mason's notes", () => {
    const answer = 'Entered text (keyPress): <redacted, 12 chars>'
    const word = 'loruninamore'
    expect(saysLost(readAnswer(answer, word, true))).toBe(false)
    for (const note of [
      RETYPED,
      WARNING,
      ' (warning: characters were dropped and retyping failed)',
      ' (warning: characters were dropped and the field could not be cleared to retry)'
    ]) {
      expect(saysLost(readAnswer(answer + note, word, true))).toBe(true)
    }
    // A short text comes back as it is, and an iPhone names no way of typing:
    expect(readAnswer('Entered text (keyPress): 9', '9', true)).toContain('9')
    expect(readAnswer('Entered text: vuf', 'vuf', false)).toContain('vuf')
  })

  it.each([
    ['no answer', undefined],
    ['an empty one', ''],
    ['another note', 'Entered text (keyPress): vuf (put 2 letters back)'],
    ['a note it half knows', 'Entered text (keyPress): vuf (warning: other)'],
    ['other words', 'Typed: vuf'],
    ['another text', 'Entered text (keyPress): vu'],
    ['another length', 'Entered text (keyPress): <redacted, 2 chars>'],
    // The whole text in one change, in which nothing can be lost:
    ['a text not typed by keys', 'Entered text: vuf']
  ])('ends the run on %s from Mason', async (_title, message) => {
    expect(() => readAnswer(message, 'vuf', true)).toThrow(HarnessError)
    // The text itself arrives, so only the answer can tell:
    const phone = new FakePhone('android', { answer: { message } })
    const { failure } = await run('appSimple', phone)
    expect(failure).toBeInstanceOf(HarnessError)
    expect(String(failure)).toContain('is not one the rig knows')
  })

  it('ends the run on no answer from an iPhone too', async () => {
    const phone = new FakePhone('ios', { answer: {} })
    const { failure } = await run('appSimple', phone)
    expect(failure).toBeInstanceOf(HarnessError)
  })

  it('waits for a text that shows late', async () => {
    const phone = new FakePhone('android', { lateMs: 900 })
    const { texts, failure } = await run('appSimple', phone)
    expect(failure).toBeUndefined()
    expect(count(texts, 'typed', true)).toBe(59)
  })

  it.each([
    ['', undefined],
    [', on a phone that answers late', 1600]
  ])(
    'fails an older text written back over the one the app set%s',
    async (_on, readMs) => {
      const phone = new FakePhone('ios', { writeBackMs: 1000, readMs })
      const { checks, failure } = await run('appSimple', phone)
      const failed = checks.filter(entry => !entry.ok).map(({ name }) => name)
      expect(failed).toEqual(expect.arrayContaining(['set', 'set again']))
      expect(failure).toBeInstanceOf(CheckpointFailure)
    }
  )

  it.each(['', '1234.5', '500'])(
    'fails a number field that shows %j for the number the app set',
    async setNumber => {
      const phone = new FakePhone('android', { setNumber })
      const { checks, failure } = await run('appFilled', phone)
      expect(checks.filter(entry => !entry.ok)).toMatchObject([
        { name: 'set number', expected: '1,234.5', field: setNumber }
      ])
      expect(failure).toBeInstanceOf(CheckpointFailure)
    }
  )

  it('types on after a text that an iPhone lost whole', async () => {
    const phone = new FakePhone('ios', {
      typed: (_id, text, n) => (text.length === 12 && n === 3 ? '' : undefined)
    })
    const { texts, checks, failure } = await run('appFilled', phone)
    expect(texts.filter(entry => entry.lost)).toHaveLength(1)
    expect(checks.filter(entry => !entry.ok)).toEqual([])
    expect(count(texts, 'typed', false)).toBe(59)
    expect(failure).toBeInstanceOf(CheckpointFailure)
  })

  it.each([
    { platform: 'android' as const, scenario: 'appSimple' },
    { platform: 'android' as const, scenario: 'appFilled' },
    { platform: 'ios' as const, scenario: 'appSimple' },
    { platform: 'ios' as const, scenario: 'appFilled' }
  ])(
    'passes on $platform with $scenario right',
    async ({ platform, scenario }) => {
      const isForm = scenario === 'appFilled'
      const phone = new FakePhone(platform, {
        // Mason warns of the letters the ten-letter field cuts:
        note: id => (id === 'appFilledShort' ? WARNING : undefined)
      })
      const { texts, checks, failure } = await run(scenario, phone)
      expect(failure).toBeUndefined()
      for (const slow of [false, true]) {
        expect(count(texts, 'typed', slow)).toBe(59)
        expect(count(texts, 'middle', slow)).toBe(6)
      }
      expect(texts.every(({ section }) => section === scenario)).toBe(true)
      const names = (slow: boolean): string[] =>
        checks
          .filter(entry => entry.slow === slow)
          .map(({ section, name }) => `${section} ${name}`)
      const look = (id: string, text: string): string[] =>
        [
          'disabled',
          'enabled',
          ...(isForm ? ['with spinner', 'no spinner'] : []),
          'focused',
          'blurred'
        ].map(step => `${id} ${text}, ${step}`)
      const app = [
        'set',
        'typed after set',
        'set again',
        'typed after set again',
        'empty'
      ].map(step => `${scenario} ${step}`)
      const number = ['number', '9 in the number', '8 in the number'].map(
        step => `appFilledNumber ${step}`
      )
      const numbers = isForm ? [...number, ...number, ...number] : []
      expect(names(false)).toEqual([
        `${scenario} set`,
        ...look(scenario, 'set text'),
        `${scenario} empty`,
        `${scenario}Mounted typed after mounting`,
        ...look(`${scenario}Mounted`, 'typed text'),
        `${scenario}Mounted empty`,
        ...app,
        ...numbers
      ])
      expect(names(true)).toEqual([
        ...app,
        ...numbers,
        ...(isForm
          ? [
              'appFilledNumber set number',
              'appFilledNumber long number',
              'appFilledShort ten letters'
            ]
          : [])
      ])
      expect(phone.recorded).toEqual(['typing-slow-screen 5'])
      expect(phone.checkpoints).toEqual(['component-screen', 'typed'])
      expect(phone.inputs.every(params => 'keyPress' in params)).toBe(
        platform === 'android'
      )
      // Typed once each: no text comes twice:
      const typed = texts.filter(entry => entry.kind === 'typed')
      expect(new Set(typed.map(entry => entry.typed)).size).toBe(118)
      expect(phone.logs).toContain(
        `slow screen on: 0 of 59 typed texts lost, 0 of 6 texts in the middle lost, 0 of ${
          names(true).length
        } checks failed`
      )
    }
  )

  it('films the text of the before image, with the screen slow', async () => {
    const { texts } = await run('appSimple', new FakePhone('android'))
    const first = texts.find(entry => entry.slow && entry.kind === 'typed')
    expect(first?.typed).toBe('loruninamore')
  })

  it('counts lost letters and both notes, types none again, and fails', async () => {
    let words = 0
    const phone = new FakePhone('android', {
      typed: (_id, text) =>
        text.length === 12 && ++words === 2 ? text.slice(0, 6) : undefined,
      note: (_id, text) =>
        text.length !== 12
          ? undefined
          : words === 4
          ? RETYPED
          : words === 70
          ? WARNING
          : undefined
    })
    const { texts, failure } = await run('appSimple', phone)
    const lost = texts.filter(entry => entry.lost)
    expect(lost).toHaveLength(3)
    expect(lost[0].field).toBe(lost[0].typed.slice(0, 6))
    expect(lost[1]).toMatchObject({ field: lost[1].typed, slow: false })
    expect(lost[2]).toMatchObject({ field: lost[2].typed, slow: true })
    expect(failure).toBeInstanceOf(CheckpointFailure)
    const lines = String(failure).split('\n')
    expect(lines[0]).toContain('slow screen off: 2 of 59 typed texts lost')
    expect(lines[1]).toContain('slow screen on: 1 of 59 typed texts lost')
    expect(lines).toHaveLength(5)
    expect(lines[3]).toContain('Mason: ')
    expect(words).toBe(118)
  })

  it('counts the note of a word before its middle, and of a number', async () => {
    let words = 0
    let numbers = 0
    const phone = new FakePhone('android', {
      note: (_id, text) =>
        (text.length === 8 && ++words === 2) ||
        (text === '123456' && ++numbers === 2)
          ? RETYPED
          : undefined
    })
    const { texts, checks, failure } = await run('appFilled', phone)
    // Both end whole, so only the note tells:
    const lost = texts.filter(entry => entry.lost)
    expect(lost).toHaveLength(1)
    expect(lost[0]).toMatchObject({
      kind: 'middle',
      field: lost[0].expected,
      answer: expect.stringContaining(RETYPED)
    })
    expect(checks.filter(entry => !entry.ok)).toMatchObject([
      { name: 'number', expected: '123,456', field: '123,456' }
    ])
    expect(failure).toBeInstanceOf(CheckpointFailure)
    expect(String(failure)).toContain('1 of 6 texts in the middle lost')
  })

  it('fails a long number that the app holds otherwise', async () => {
    const phone = new FakePhone('android', {
      typed: (_id, text) =>
        text === '1234567.8912' ? '1234567.89123' : undefined
    })
    const { checks, failure } = await run('appFilled', phone)
    // The field shows the right one:
    expect(checks.filter(entry => !entry.ok)).toMatchObject([
      {
        name: 'long number',
        expected: '1,234,567.89',
        field: '1,234,567.89',
        held: '[1234567.89123]',
        problem: 'the app holds another number'
      }
    ])
    expect(failure).toBeInstanceOf(CheckpointFailure)
  })

  it('gives the counted losses when the last checkpoint fails too', async () => {
    const lastCheckpoint = MasonError.of('DEVICE_ERROR', 'gone')
    const phone = new FakePhone('android', {
      lastCheckpoint,
      typed: (_id, text, n) => (n === 5 ? text.slice(0, 6) : undefined)
    })
    const { texts, failure } = await run('appSimple', phone)
    expect(texts.filter(entry => entry.lost)).toHaveLength(1)
    expect(failure).toBeInstanceOf(CheckpointFailure)
    expect(String(failure)).toContain('1 of 59 typed texts lost')
    expect(phone.logs.join('\n')).toMatch(/The run was ended by: .*gone/)
  })

  it('gives the counted losses when the device fails in the middle', async () => {
    const fault = MasonError.of('DEVICE_ERROR', 'gone')
    /** Loses letters of the text `lostAt`, and the device at the tenth. */
    const phoneLosing = (lostAt?: number): FakePhone =>
      new FakePhone('android', {
        typed: (_id, text, n) => {
          if (n === 10) throw fault
          return n === lostAt ? text.slice(0, 6) : undefined
        }
      })
    const phone = phoneLosing(5)
    const { texts, failure } = await run('appSimple', phone)
    expect(phone.typed).toBe(10)
    expect(texts.filter(entry => entry.lost)).toHaveLength(1)
    expect(failure).toBeInstanceOf(CheckpointFailure)
    expect(String(failure)).toContain('typed texts lost')
    expect(phone.logs.join('\n')).toMatch(/The run was ended by: .*gone/)
    // Without a loss, the fault itself comes through:
    expect((await run('appSimple', phoneLosing())).failure).toBe(fault)
  })

  it("gives the last checkpoint's own error when nothing was lost", async () => {
    const lastCheckpoint = MasonError.of('DEVICE_ERROR', 'gone')
    const phone = new FakePhone('android', { lastCheckpoint })
    const { failure } = await run('appSimple', phone)
    expect(failure).toBe(lastCheckpoint)
    // The counts are in the log all the same:
    expect(phone.logs.join('\n')).toContain(
      'slow screen on: 0 of 59 typed texts lost'
    )
  })

  it('fails when the cursor of a number jumps', async () => {
    const { checks, failure } = await run(
      'appFilled',
      new FakePhone('android', { cursorJumps: true })
    )
    const failed = checks.filter(entry => !entry.ok)
    // `12345` gains its separator with the cursor at the end, so the first
    // digit still lands, and the second lands at the end:
    expect(new Set(failed.map(entry => entry.name))).toEqual(
      new Set(['8 in the number'])
    )
    expect(failed).toHaveLength(6)
    expect(failed[0]).toMatchObject({
      expected: '19,823,456',
      field: '19,234,568'
    })
    expect(failure).toBeInstanceOf(CheckpointFailure)
  })

  it('types numbers with the separators of the phone', async () => {
    const phone = new FakePhone('android', { commaPoint: true })
    const { checks, failure } = await run('appFilled', phone)
    expect(failure).toBeUndefined()
    expect(checks.find(({ name }) => name === 'long number')).toMatchObject({
      expected: '1.234.567,89'
    })
    expect(phone.inputs).toContainEqual({
      text: '1234567,8912',
      keyPress: true
    })
  })

  it('fails a set text that goes when the field is disabled', async () => {
    const { checks, failure } = await run(
      'appSimple',
      new FakePhone('ios', { looksLost: 'appSimple' })
    )
    expect(checks.filter(entry => !entry.ok).map(({ name }) => name)).toEqual([
      'set text, disabled',
      'set text, enabled',
      'set text, focused',
      'set text, blurred'
    ])
    expect(failure).toBeInstanceOf(CheckpointFailure)
  })

  it('notes a full field that shows no message', async () => {
    const { checks } = await run(
      'appFilled',
      new FakePhone('ios', { noMessage: true })
    )
    expect(checks.filter(entry => !entry.ok)).toMatchObject([
      { name: 'ten letters', problem: 'it shows no message' }
    ])
  })
})

describe('the typing rig', () => {
  const rig = (phone: FakePhone): ReturnType<typeof makeTyping> =>
    makeTyping(contextOf(phone), 'phone', clockOf(phone))

  it('notes a field that clear leaves full, and empties it', async () => {
    const phone = new FakePhone('android', { clearFails: true })
    const typing = rig(phone)
    await typing.part('texts', 'appSimple', async () => {
      await typing.typeTexts(['one', 'two'])
    })
    expect(typing.texts.map(entry => entry.lost)).toEqual([false, false])
    expect(typing.checks).toMatchObject([
      { name: 'clear', field: 'one', ok: false },
      { name: 'clear', field: 'two', ok: false }
    ])
    expect(() => {
      typing.finish()
    }).toThrow('2 of 2 checks failed')
  })

  it('goes on after a part whose step fails', async () => {
    const phone = new FakePhone('android', { noTap: 'appSimple.clearIcon' })
    const typing = rig(phone)
    await typing.part('texts', 'appSimple', async () => {
      await typing.typeTexts(['one', 'two'])
    })
    expect(typing.texts).toHaveLength(1)
    expect(typing.checks).toMatchObject([{ name: 'texts', ok: false }])
    expect(typing.checks[0].problem).toContain('nothing at')
    // No text was read, so none is given:
    expect(typing.checks[0]).not.toHaveProperty('field')
    expect(() => {
      typing.finish()
    }).toThrow(/appSimple, slow screen off, texts: .*nothing at/)
    // The field is empty and the keyboard closed for the next part:
    expect(phone.held.appSimple).toBe('')
    expect(phone.focused).toBeUndefined()
    await typing.part('texts', 'appFilled', async () => {
      await typing.typeTexts(['three'])
    })
    expect(typing.texts).toHaveLength(2)
  })

  it("does not take the device's own errors for the app's", async () => {
    const typing = rig(new FakePhone('android'))
    const error = MasonError.of('DEVICE_ERROR', 'gone')
    await expect(
      typing.part('texts', 'appSimple', async () => {
        throw error
      })
    ).rejects.toBe(error)
    expect(typing.checks).toEqual([])
  })

  it('reads a switch after its last tap', async () => {
    const phone = new FakePhone('ios', { deafTaps: 2 })
    await rig(phone).setSlow(true)
    expect(phone.switchTaps).toBe(3)
  })

  it('ends at a switch that does not turn, and leaves the counts to `finish`', async () => {
    const phone = new FakePhone('ios', { deafTaps: 99 })
    const typing = rig(phone)
    await typing.part('texts', 'appSimple', async () => {
      await typing.typeTexts(['one', 'two'])
    })
    const problem = 'The switch Slow screen does not turn on'
    await expect(typing.setSlow(true)).rejects.toThrow(
      new CheckpointFailure(problem)
    )
    expect(phone.switchTaps).toBe(3)
    expect(typing.checks).toMatchObject([
      {
        name: 'slow screen on',
        ok: false,
        problem: expect.stringContaining(problem)
      }
    ])
    expect(phone.logs.join('\n')).not.toContain('typed texts lost')
    expect(() => {
      typing.finish()
    }).toThrow(/slow screen off: 0 of 2 typed texts lost[^]*does not turn on/)
  })

  it('notes a field that stays full, and goes on', async () => {
    const typing = rig(
      new FakePhone('android', { clearFails: true, emptyFails: true })
    )
    await typing.part('texts', 'appSimple', async () => {
      await typing.typeTexts(['one', 'two'])
    })
    expect(typing.checks.map(({ name }) => name)).toEqual([
      'clear',
      'texts',
      'texts, emptied after it'
    ])
    await typing.part('texts', 'appFilled', async () => {
      await typing.typeTexts(['three'])
    })
    expect(typing.texts.map(({ typed }) => typed)).toEqual(['one', 'three'])
    expect(() => {
      typing.finish()
    }).toThrow('0 of 2 typed texts lost')
  })

  it('notes a field that takes no focus', async () => {
    const typing = rig(new FakePhone('android', { noFocus: true }))
    await typing.part('look', 'appSimple', async () => {
      await typing.lookOfSetText(false)
    })
    expect(typing.checks.filter(entry => !entry.ok)).toMatchObject([
      { name: 'set text, focused', problem: 'it took no focus' }
    ])
  })

  it('notes a field that keeps the focus', async () => {
    const typing = rig(new FakePhone('android', { keepsFocus: true }))
    await typing.part('look', 'appSimple', async () => {
      await typing.lookOfSetText(false)
    })
    expect(typing.checks.filter(entry => !entry.ok)).toMatchObject([
      { name: 'set text, blurred', problem: 'it kept the focus' }
    ])
  })

  it('notes a drag that left the app, and drags no more', async () => {
    const phone = new FakePhone('android', { dragLeaves: true })
    const typing = rig(phone)
    await typing.part('none', 'loginFilled', async () => {})
    expect(typing.checks).toMatchObject([
      {
        name: 'none, emptied after it',
        problem: expect.stringContaining('launcher is in front')
      }
    ])
    expect(phone.swipes).toBe(1)
  })

  it('notes a screen that does not scroll, and stops at one without a size', async () => {
    const phone = new FakePhone('android', { noScroll: true })
    const typing = rig(phone)
    await typing.part('none', 'loginFilled', async () => {})
    expect(typing.checks).toMatchObject([
      {
        name: 'none, emptied after it',
        problem: expect.stringContaining(
          'The component screen never showed loginFilled'
        )
      }
    ])
    expect(phone.swipes).toBe(20)
    phone.size = undefined
    await expect(rig(phone).setSlow(true)).rejects.toThrow(
      new HarnessError('The device gave no screen size')
    )
  })
})
