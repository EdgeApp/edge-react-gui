import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { madeUpWords, type MeasureFile, noteOf } from '../rigs/textMeasure'
import { commandFailure, stepResult } from '../test/fakeDevice'
import spec from '../tests/components/textInputs/measure.e2e'
import type { EdgeE2eContext } from './context'
import type { HierarchyNode } from './device'

const FORM = ['simple', 'filled', 'number', 'simpleMounted', 'filledMounted']
const FIELDS = [['simple', 'filled'], FORM, FORM, ['simple', 'filled']]

const group = (digits: string): string =>
  digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')

interface Faults {
  /** What the field of a setup ends up with for a whole typed text. */
  typed?: (id: string, text: string, n: number) => string | undefined
  /** Mason's note on its n-th answer. */
  note?: (id: string, n: number) => string | undefined
  /** The cursor of a number goes to the end when it is formatted. */
  cursorJumps?: string
  /** A field that shows an empty text when its colour changes. */
  looksLost?: string
}

/** A phone showing the fixture: enough of it for the rig to drive. */
class FakePhone {
  time = 0
  /** What each call takes, in ms. */
  costs = {
    act: 100,
    element: 1000,
    key: 0,
    launch: 100,
    screen: 400,
    type: 1500
  }

  setup = 1
  field = 'simple'
  slow = false
  disabled = false
  spinner = false
  focused = false
  held = ''
  shown = ''
  cursor = 0
  typed = 0
  launches = 0
  inputs: Array<Record<string, unknown>> = []
  recorded: string[] = []

  constructor(
    readonly platform: 'android' | 'ios',
    readonly faults: Faults = {}
  ) {}

  get id(): string {
    return `s${this.setup}.${this.field}`
  }

  mount(): void {
    this.disabled = this.spinner = this.focused = false
    this.put(this.field.endsWith('Mounted') ? '500' : '')
  }

  put(held: string): void {
    this.held = held
    this.shown = this.show(held)
    this.cursor = this.shown.length
  }

  show(held: string): string {
    if (this.field !== 'number') return held
    const [whole, decimals] = held.split('.')
    return group(whole) + (decimals == null ? '' : '.' + decimals.slice(0, 2))
  }

  key(letter: string): void {
    const before = this.shown.slice(0, this.cursor)
    const after = this.shown.slice(this.cursor)
    const raw = before + letter + after
    if (this.field === 'number') {
      const plain = raw.replace(/,/g, '')
      if (isNaN(Number(plain))) return
      this.held = plain
      this.shown = this.show(plain)
      this.cursor =
        this.faults.cursorJumps === this.id
          ? this.shown.length
          : Math.max(0, this.shown.length - after.length)
      return
    }
    this.held = this.shown = raw
    this.cursor += 1
  }

  tap(params: { id?: string; text?: string; point?: string }): void {
    const { id, text, point } = params
    if (id === 'measure.setup') {
      this.setup = (this.setup % 4) + 1
      if (!FIELDS[this.setup - 1].includes(this.field)) this.field = 'simple'
      this.mount()
    } else if (id === 'measure.field') {
      const fields = FIELDS[this.setup - 1]
      this.field = fields[(fields.indexOf(this.field) + 1) % fields.length]
      this.mount()
    } else if (text === 'Slow screen') this.slow = !this.slow
    else if (text === 'Disable the app fields') {
      this.disabled = !this.disabled
      if (this.faults.looksLost === this.id) this.shown = ''
    } else if (text === 'Show the spinner') this.spinner = !this.spinner
    else if (point === '95, 5') this.put('')
    else if (id === `${this.id}.textInput`) {
      this.focused = true
      this.cursor = this.shown.length
    } else if (id === `${this.id}.held`) this.focused = false
    else if (id === `${this.id}.set`)
      this.put(this.field === 'number' ? '1234.5' : 'from the app')
    else if (id === `${this.id}.empty`) this.put('')
    else throw commandFailure(`nothing at ${JSON.stringify(params)}`)
  }

  nodes(): HierarchyNode[] {
    const look = [
      this.disabled ? 'disabled' : 'enabled',
      this.spinner ? 'spinner' : 'plain',
      this.focused ? 'focused' : 'blurred'
    ].join(' ')
    const hint = this.field.startsWith('simple') ? 'Search here' : ''
    return [
      { id: `${this.id}.held`, text: `[${this.held}]` },
      {
        id: `${this.id}.textInput`,
        text: this.shown === '' ? hint : this.shown
      },
      { id: `${this.id}.look`, text: look },
      {
        id: `${this.id}.clearIcon`,
        bounds: { x: 90, y: 0, width: 10, height: 10 }
      },
      { id: 'measure.slow', text: this.slow ? '300' : '0' },
      { id: 'measure.phone', text: 'Fake Phone' }
    ]
  }

  device(): unknown {
    const answer = (name: string, message?: string): unknown => ({
      ...stepResult(name),
      message
    })
    const only = async (name: string): Promise<unknown> => {
      this.time +=
        name === 'openLink'
          ? this.costs.launch
          : name === 'pressKey'
          ? this.costs.key
          : this.costs.act
      return answer(name)
    }
    return {
      killApp: async () => await only('killApp'),
      openLink: async () => {
        this.launches += 1
        this.setup = 1
        this.field = 'simple'
        this.slow = false
        this.mount()
        return await only('openLink')
      },
      tapOn: async (params: { text?: string }) => {
        if (params.text !== 'Just once') this.tap(params)
        return await only('tapOn')
      },
      assertVisible: async (params: { id?: string }) => {
        if (
          params.id != null &&
          !this.nodes().some(node => node.id === params.id)
        )
          throw commandFailure(`${params.id} is not visible`)
        return await only('assertVisible')
      },
      pressKey: async () => {
        this.cursor = Math.max(0, this.cursor - 1)
        return await only('pressKey')
      },
      copyTextFrom: async ({ id }: { id: string }) => {
        this.time += this.costs.element
        const node = this.nodes().find(node => node.id === id)
        if (node == null) throw commandFailure(`${id} not found`)
        return { ...stepResult('copyTextFrom'), data: node.text }
      },
      hierarchy: async () => {
        this.time += this.costs.screen
        return { children: this.nodes() }
      },
      screenshot: async () => Uint8Array.from([1]),
      inputText: async (params: { text: string }) => {
        this.time += this.costs.type
        if (!this.focused)
          throw commandFailure('no keyboard appeared and no element took it')
        this.inputs.push(params)
        const n = ++this.typed
        const { id } = this
        for (const letter of params.text) this.key(letter)
        const instead = this.faults.typed?.(id, params.text, n)
        if (instead != null) this.put(instead)
        return answer(
          'inputText',
          `Entered text: <redacted>${this.faults.note?.(id, n) ?? ''}`
        )
      }
    }
  }
}

let runDir: string
beforeEach(() => {
  runDir = mkdtempSync(join(tmpdir(), 'textMeasure-'))
})
afterEach(() => {
  rmSync(runDir, { recursive: true })
})

async function run(scenario: string, phone: FakePhone): Promise<MeasureFile> {
  const device = phone.device()
  const ctx = {
    runDir,
    device: () => device,
    platform: () => phone.platform,
    app: () => 'app',
    log: () => {},
    recordScreen: async (
      _role: string,
      name: string,
      fn: () => Promise<void>
    ) => {
      phone.recorded.push(`${name} ${phone.id}`)
      await fn()
    },
    stack: {
      hosts: {
        login: 'https://login.p07.example.com',
        info: 'https://info.p07.example.com',
        sync: 'https://sync.p07.example.com'
      },
      control: {
        serverLog: async () => ({
          to: 0,
          text:
            JSON.stringify({
              request: {
                host: 'info.p07.example.com',
                method: 'GET',
                uri: '/',
                headers: { 'User-Agent': ['Edge/1'] }
              }
            }) + '\n'
        })
      }
    }
  } as unknown as EdgeE2eContext
  const clock = {
    now: () => phone.time,
    sleep: async (ms: number) => {
      phone.time += ms
    }
  }
  const act = spec.scenarios[scenario] as (
    ctx: EdgeE2eContext,
    opts: typeof clock
  ) => Promise<void>
  await act(ctx, clock)
  return JSON.parse(readFileSync(join(runDir, 'measure.json'), 'utf8'))
}

/** How many texts each setup and field got, slow and not. */
const countsOf = (file: MeasureFile): Record<string, number> => {
  const out: Record<string, number> = {}
  for (const { setup, field, slowMs } of file.texts) {
    const key = `${setup} ${field} ${slowMs}`
    out[key] = (out[key] ?? 0) + 1
  }
  return out
}
const everyField = (slow: number, quick: number): Record<string, number> =>
  Object.fromEntries(
    [1, 2, 3, 4].flatMap(setup =>
      ['simple', 'filled'].flatMap(field => [
        [`${setup} ${field} 300`, slow],
        ...(quick > 0 ? [[`${setup} ${field} 0`, quick]] : [])
      ])
    )
  )

describe('the lost-text measurement', () => {
  it('makes up words that differ, of plain letters', () => {
    const words = [1, 2, 3].flatMap(seed => madeUpWords(seed, 200, 12))
    expect(new Set(words).size).toBe(600)
    for (const word of words) expect(word).toMatch(/^[a-z]{12}$/)
    expect(madeUpWords(1, 5, 12)).toEqual(words.slice(0, 5))
  })

  it("tells Mason's notes apart", () => {
    expect(noteOf('Entered text: x')).toBe('')
    expect(noteOf('Entered text: x (retyped after dropped characters)')).toBe(
      'retyped'
    )
    expect(
      noteOf('x (warning: characters are still missing after retyping)')
    ).toBe('warning')
  })

  it("types a third of an Android phone's texts, by key events", async () => {
    const phone = new FakePhone('android')
    const file = await run('typing1', phone)
    expect(countsOf(file)).toEqual(everyField(20, 5))
    expect(file.texts.length).toBe(file.planned.texts)
    expect(file.texts.filter(entry => entry.lost)).toEqual([])
    expect(file.checks).toEqual([])
    expect(phone.inputs.every(({ keyPress }) => keyPress === true)).toBe(true)
    expect(phone.recorded).toEqual(['typing-unfixed s1.simple'])
    expect(file).toMatchObject({
      phone: 'Fake Phone',
      platform: 'android',
      slowConstant: 300
    })
    expect(file.finishedAt).toBeDefined()
    // The setups take turns, five texts each:
    expect(
      [0, 5, 10, 15, 20].map(
        i => `${file.texts[i].setup} ${file.texts[i].field}`
      )
    ).toEqual(['1 simple', '2 simple', '3 simple', '4 simple', '1 filled'])
  })

  it("types a third of the iPhone's, without key events", async () => {
    const phone = new FakePhone('ios')
    const file = await run('typing2', phone)
    expect(countsOf(file)).toEqual(everyField(10, 0))
    expect(phone.inputs.some(params => 'keyPress' in params)).toBe(false)
  })

  it('counts a loss and both notes, and types none of them again', async () => {
    const phone = new FakePhone('android', {
      typed: (_id, text, n) => (n === 2 ? text.slice(0, 6) : undefined),
      note: (_id, n) =>
        n === 4
          ? ' (retyped after dropped characters)'
          : n === 7
          ? ' (warning: characters are still missing after retyping)'
          : undefined
    })
    const file = await run('typing1', phone)
    const lost = file.texts.filter(entry => entry.lost)
    expect(lost.map(({ setup, note }) => [setup, note])).toEqual([
      [1, ''],
      [1, 'retyped'],
      [2, 'warning']
    ])
    expect(lost[0].fieldText).toBe(lost[0].typed.slice(0, 6))
    expect(phone.inputs.length).toBe(file.planned.texts)
  })

  it('types into the middle at the cursor, 20 for each form', async () => {
    const file = await run('middle', new FakePhone('android'))
    expect(countsOf(file)).toEqual({
      '2 simple 300': 5,
      '2 filled 300': 5,
      '3 simple 300': 5,
      '3 filled 300': 5,
      '2 simple 0': 5,
      '2 filled 0': 5,
      '3 simple 0': 5,
      '3 filled 0': 5
    })
    expect(file.texts.filter(entry => entry.lost)).toEqual([])
    const { expected, typed } = file.texts[0]
    expect(expected.slice(5, 8)).toBe(typed)
    expect(expected).toHaveLength(11)
  })

  it.each(['appTexts', 'numbers', 'lookSet', 'lookTyped'])(
    'passes every check of %s on a field that is right',
    async scenario => {
      for (const platform of ['android', 'ios'] as const) {
        const phone = new FakePhone(platform)
        const file = await run(scenario, phone)
        expect(file.checks.filter(entry => !entry.ok)).toEqual([])
        expect(file.checks.length).toBe(file.planned.checks)
        expect(phone.launches).toBe(scenario === 'lookSet' ? 5 : 1)
        if (scenario === 'lookSet') expect(phone.inputs).toEqual([])
      }
    }
  )

  it('fails the number whose cursor jumps, and only that one', async () => {
    const file = await run(
      'numbers',
      new FakePhone('android', { cursorJumps: 's2.number' })
    )
    const failed = file.checks.filter(entry => !entry.ok)
    expect(new Set(failed.map(entry => entry.setup))).toEqual(new Set([2]))
    expect(failed[0]).toMatchObject({
      name: 'numberCursor',
      step: 'second digit',
      expected: '19,823,456',
      reached: true
    })
  })

  it('fails a set text that goes when the field is disabled', async () => {
    const file = await run(
      'lookSet',
      new FakePhone('android', { looksLost: 's3.filled' })
    )
    const failed = file.checks.filter(entry => !entry.ok)
    expect(failed.length).toBe(6 * 5)
    expect(failed[0]).toMatchObject({
      setup: 3,
      field: 'filled',
      step: 'disabled',
      reached: true
    })
  })
})
