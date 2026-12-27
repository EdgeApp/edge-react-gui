import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MasonError } from '@edge.app/mason'
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import {
  type CheckEntry,
  madeUpWords,
  makeTyping,
  saysLost,
  type TextEntry,
  type TypingOptions
} from '../rigs/textTyping'
import { commandFailure, stepResult } from '../test/fakeDevice'
import spec from '../tests/components/textInputs/typing.e2e'
import type { EdgeE2eContext } from './context'
import type { EdgeDevice, HierarchyNode } from './device'
import { CheckpointFailure, HarnessError } from './result'

const SWITCHES = ['Slow screen', 'Disable the app fields', 'Show the spinner']
const SECTIONS = [
  'appSimple',
  'appFilled',
  'appFilledNumber',
  'appFilledShort',
  'appFilledPassword',
  'appSimpleMounted',
  'appFilledMounted',
  'loginSimple',
  'loginFilled'
]
const HEIGHT = 1000
const SECTION_HEIGHT = 350
const KEYBOARD_TOP = 660

interface Faults {
  /** What the field ends up with for the n-th typed text. */
  typed?: (id: string, text: string, n: number) => string | undefined
  /** Mason's note on its n-th answer. */
  note?: (id: string, text: string) => string | undefined
  /** The cursor of a number goes to the end when it gains a separator. */
  cursorJumps?: boolean
  /** The field shows an empty text once it is disabled. */
  looksLost?: string
  /** The clear icon leaves the text. */
  clearFails?: boolean
  /** An id whose tap fails as a step. */
  noTap?: string
  stuckSwitch?: boolean
  noMessage?: boolean
  noScroll?: boolean
  noFocus?: boolean
  /** A German phone: 1.234,5. */
  commaPoint?: boolean
}

/** A phone showing the fixture: enough of it for the rig to drive. */
class FakePhone {
  time = 0
  offset = 0
  on: Record<string, boolean> = {}
  focused: string | undefined
  held: Record<string, string> = Object.fromEntries(
    SECTIONS.map(id => [id, id.endsWith('Mounted') ? '500' : ''])
  )

  shown: Record<string, string> = { ...this.held }
  cursor = 0
  typed = 0
  swipes = 0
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

  put(id: string, held: string): void {
    this.held[id] = held
    this.shown[id] = this.show(id, held)
    this.cursor = this.shown[id].length
  }

  show(id: string, held: string): string {
    if (id === 'appFilledShort') return held.slice(0, 10)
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
    if (id === 'appFilledShort' && raw.length > 10) return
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
    const isAndroid = this.platform === 'android'
    const out: HierarchyNode[] = []
    const add = (y: number, node: HierarchyNode): void => {
      const top = y - this.offset
      if (isAndroid && (top < 0 || top > HEIGHT)) return
      out.push({ ...node, bounds: { x: 20, y: top, width: 300, height: 30 } })
    }
    SWITCHES.forEach((text, i) => {
      add(84 + 64 * i, { text })
      const on = this.on[text]
      add(
        84 + 64 * i,
        isAndroid
          ? { type: 'android.widget.Switch', checked: on }
          : { type: 'Switch', text: on ? '1' : '0' }
      )
    })
    SECTIONS.forEach((id, i) => {
      const y = 330 + SECTION_HEIGHT * i
      const hint = id.includes('Simple') ? 'Search here' : ''
      add(y, { id: `${id}.held`, text: `[${this.held[id]}]` })
      add(y + 60, {
        id: `${id}.textInput`,
        text: this.shown[id] === '' ? hint : this.shown[id],
        ...(isAndroid && this.focused === id ? { focused: true } : {})
      })
      add(y + 60, { id: `${id}.clearIcon` })
      if (
        id === 'appFilledShort' &&
        this.shown[id].length === 10 &&
        this.faults.noMessage !== true
      )
        add(y + 90, { text: 'The field is full' })
      add(y + 130, { id: `${id}.set`, text: 'Set text' })
      add(y + 190, { id: `${id}.empty`, text: 'Empty text' })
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
      if (this.faults.stuckSwitch === true) return
      this.on[text] = !this.on[text]
      const lost = this.faults.looksLost
      if (lost != null && text === SWITCHES[1]) this.shown[lost] = ''
      return
    }
    const [section, part] = (id ?? '').split('.')
    if (part === 'textInput' && this.faults.noFocus !== true) {
      this.focused = section
      this.cursor = this.shown[section].length
    } else if (part === 'held') this.focused = undefined
    else if (part === 'set')
      this.put(
        section,
        section === 'appFilledNumber' ? '1234.5' : 'from the app'
      )
    else if (part === 'empty') this.put(section, '')
    else if (part === 'clearIcon' && this.faults.clearFails !== true)
      this.put(section, '')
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
      screenshot: async () => Uint8Array.from([1]),
      hierarchy: async () => {
        this.time += 400
        return { children: this.nodes() }
      },
      copyTextFrom: async ({ id }: { id: string }) => {
        this.time += 900
        const node = this.nodes().find(node => node.id === id)
        return { ...stepResult('copyTextFrom'), data: node?.text }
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
        if (this.faults.noScroll !== true)
          this.offset = Math.max(0, this.offset + startY - endY)
        return answer('swipe')
      },
      inputText: async (params: { text: string }) => {
        const id = this.focused
        if (id == null) throw commandFailure('no keyboard appeared')
        this.inputs.push(params)
        const n = ++this.typed
        for (const letter of params.text) this.key(id, letter)
        const instead = this.faults.typed?.(id, params.text, n)
        if (instead != null) this.put(id, instead)
        const note = this.faults.note?.(id, params.text) ?? ''
        return answer('inputText', `Entered text: <redacted>${note}`)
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
  const file = JSON.parse(readFileSync(join(runDir, 'typing.json'), 'utf8'))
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

  it("reads a loss from both of Mason's notes", () => {
    expect(saysLost('Entered text: x')).toBe(false)
    expect(saysLost(`Entered text: x${RETYPED}`)).toBe(true)
    expect(saysLost(`Entered text: x${WARNING}`)).toBe(true)
  })

  it.each([
    { platform: 'android' as const, scenario: 'appSimple' },
    { platform: 'android' as const, scenario: 'appFilled' },
    { platform: 'ios' as const, scenario: 'appSimple' },
    { platform: 'ios' as const, scenario: 'appFilled' },
    { platform: 'android' as const, scenario: 'loginSimple' },
    { platform: 'ios' as const, scenario: 'loginFilled' }
  ])(
    'passes on $platform with $scenario right',
    async ({ platform, scenario }) => {
      const isForm = scenario === 'appFilled'
      const isLogin = scenario.startsWith('login')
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
      const looks = [
        `${scenario} set`,
        ...look(scenario, 'set text'),
        `${scenario} empty`,
        `${scenario}Mounted typed after mounting`,
        ...look(`${scenario}Mounted`, 'typed text'),
        `${scenario}Mounted empty`
      ]
      expect(names(false)).toEqual([
        ...(isLogin ? [] : looks),
        ...app,
        ...numbers
      ])
      expect(names(true)).toEqual([
        ...app,
        ...numbers,
        ...(isForm
          ? ['appFilledNumber long number', 'appFilledShort ten letters']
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

  it('fails a switch that does not turn', async () => {
    const typing = rig(new FakePhone('ios', { stuckSwitch: true }))
    await expect(typing.setSlow(true)).rejects.toThrow(
      new CheckpointFailure('The switch Slow screen does not turn on')
    )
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

  it('stops at a screen that does not scroll, or has no size', async () => {
    const phone = new FakePhone('android', { noScroll: true })
    await expect(
      rig(phone).part('none', 'loginFilled', async () => {})
    ).rejects.toThrow('The component screen never showed loginFilled')
    expect(phone.swipes).toBe(20)
    phone.size = undefined
    await expect(rig(phone).setSlow(true)).rejects.toThrow(
      new HarnessError('The device gave no screen size')
    )
  })
})
