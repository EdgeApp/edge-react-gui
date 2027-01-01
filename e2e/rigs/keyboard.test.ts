import { describe, expect, it, jest } from '@jest/globals'

import { TEXT_INPUT_SECTIONS } from '../../src/testing/textInputs'
import type { EdgeE2eContext } from '../core/context'
import type { HierarchyNode } from '../core/device'
import {
  CheckpointFailure,
  HarnessError,
  isProgrammingError
} from '../core/result'
import { makeFakeClock } from '../test/fakeClock'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import {
  gboardNodes,
  pngOf,
  SAMSUNG_DIMMED,
  samsungImage,
  samsungNodes
} from '../test/keyboardScreens'
import { settle } from '../test/settle'
import type * as Component from './component'
import {
  bringField,
  checkPasswordField,
  closeKeyboard,
  expectOffer,
  focusField,
  focusNthField,
  OFFERS_ALL,
  OFFERS_NONE,
  openProvenFixture,
  readKeyboardOffer,
  requireOffers,
  typeInField
} from './keyboard'

jest.mock('./component', () => ({
  ...jest.requireActual<typeof Component>('./component'),
  launchComponent: jest.fn(async () => {})
}))

const FIELD = 'notes'

interface Phone {
  ctx: EdgeE2eContext
  device: FakeDevice
  logs: string[]
  /** What may change under a step. */
  state: {
    open: boolean
    focused: boolean
    text: string
    /** What the keyboard offers at each look in turn, then the last again. */
    offers: Array<boolean | undefined>
  }
}

/** A phone with one field, whose tap opens the keyboard and Back closes it. */
function makePhone(start: Partial<Phone['state']> = {}): Phone {
  const state: Phone['state'] = {
    open: false,
    focused: false,
    text: '',
    offers: [true],
    ...start
  }
  const device = makeFakeDevice({ elements: [{ id: `${FIELD}.textInput` }] })
  const { tapOn, back, inputText } = device
  device.tapOn = async (...args) => {
    const done = await tapOn(...args)
    state.open = state.focused = true
    return done
  }
  device.back = async (...args) => {
    const done = await back(...args)
    state.open = false
    return done
  }
  device.inputText = async (params, opts) => {
    const done = await inputText(params, opts)
    state.text += (params as { text: string }).text
    return done
  }
  device.keyboardVisible = async () =>
    ({ data: { visible: state.open } } as unknown as Awaited<
      ReturnType<FakeDevice['keyboardVisible']>
    >)
  device.hierarchy = async (): Promise<HierarchyNode> => {
    const offers =
      state.offers.length > 1 ? state.offers.shift() : state.offers[0]
    return {
      children: [
        {
          id: `${FIELD}.textInput`,
          focused: state.focused,
          text: state.text
        },
        // A look with no answer finds the keyboard's window gone:
        ...(offers == null ? [] : gboardNodes(offers))
      ]
    }
  }
  const logs: string[] = []
  const ctx = {
    device: () => device,
    log: (line: string) => logs.push(line)
  } as unknown as EdgeE2eContext
  return { ctx, device, logs, state }
}

const clock = (): ReturnType<typeof makeFakeClock>['clock'] =>
  makeFakeClock().clock

describe('focusField and closeKeyboard', () => {
  it('opens the keyboard with a tap, and closes it with Back', async () => {
    const { ctx, device, state } = makePhone()
    await focusField(ctx, FIELD, 'phone', clock())
    expect(state).toMatchObject({ open: true, focused: true })
    await closeKeyboard(ctx, 'phone', clock())
    expect(state.open).toBe(false)
    // Another Back would leave the screen:
    await closeKeyboard(ctx, 'phone', clock())
    expect(device.steps().filter(step => step === 'back')).toHaveLength(1)
  })

  it('fails when the keyboard never opens, or will not close', async () => {
    const { ctx, device, state } = makePhone()
    device.tapOn = async () => await device.command('tapOn', { point: '1, 1' })
    await expect(focusField(ctx, FIELD, 'phone', clock())).rejects.toThrow(
      new CheckpointFailure('The keyboard did not open')
    )
    state.open = true
    device.back = async () => await device.command('pressKey', { key: 'x' })
    await expect(closeKeyboard(ctx, 'phone', clock())).rejects.toThrow(
      new CheckpointFailure('The keyboard did not close')
    )
  })

  it('fails when the field lets the focus go', async () => {
    const { ctx, device, state } = makePhone()
    const { tapOn } = device
    device.tapOn = async (...args) => {
      const done = await tapOn(...args)
      state.focused = false
      return done
    }
    await expect(focusField(ctx, FIELD, 'phone', clock())).rejects.toThrow(
      new CheckpointFailure('notes does not have the focus')
    )
  })
})

describe('an answer that does not tell whether the keyboard is open', () => {
  const answer = (device: FakeDevice, data: unknown): void => {
    device.keyboardVisible = async () =>
      ({ data } as unknown as Awaited<
        ReturnType<FakeDevice['keyboardVisible']>
      >)
  }

  it.each([[undefined], [{}], [{ visible: 'no' }]])(
    'ends the run as a fault of the harness: %j',
    async data => {
      const { ctx, device } = makePhone()
      answer(device, data)
      for (const step of [
        async () => {
          await closeKeyboard(ctx, 'phone', clock())
        },
        async () => {
          await focusField(ctx, FIELD, 'phone', clock())
        }
      ]) {
        const error = await step().catch((error: unknown) => error)
        expect(isProgrammingError(error)).toBe(true)
      }
    }
  )

  it('never takes a keyboard with no place for a closed one', async () => {
    const { ctx, device } = makePhone()
    answer(device, { visible: false, state: 'shown' })
    for (const step of [
      async () => {
        await closeKeyboard(ctx, 'phone', clock())
      },
      async () => {
        await focusField(ctx, FIELD, 'phone', clock())
      }
    ]) {
      const error = await step().catch((error: unknown) => error)
      expect(error).toBeInstanceOf(HarnessError)
      expect(String(error)).toContain('where the open keyboard is')
    }
  })

  it('looks again while the keyboard opens', async () => {
    const { ctx, device } = makePhone()
    const { keyboardVisible } = device
    let looks = 0
    device.keyboardVisible = async () => {
      if (++looks > 1) return await keyboardVisible()
      return { data: { visible: false, state: 'shown' } } as unknown as Awaited<
        ReturnType<FakeDevice['keyboardVisible']>
      >
    }
    await focusField(ctx, FIELD, 'phone', clock())
    expect(looks).toBeGreaterThan(1)
  })
})

describe('focusNthField', () => {
  it('has Mason tap the field at that place, by no coordinates', async () => {
    const { ctx, device } = makePhone()
    await focusNthField(ctx, FIELD, 1, 'phone', clock())
    expect(
      device.log.find(({ command }) => command === 'tapOn')?.params
    ).toMatchObject({ id: `${FIELD}.textInput`, index: '1' })
  })
})

describe('typeInField', () => {
  it('types by key events, and waits for the whole text', async () => {
    const { ctx, device } = makePhone({ focused: true })
    await typeInField(ctx, FIELD, 'hello', {}, 'phone', clock())
    expect(
      device.log.find(({ command }) => command === 'inputText')?.params
    ).toEqual({ text: 'hello', keyPress: true })
  })

  it('fails on a lost letter, without quoting the text', async () => {
    const { ctx, device, state } = makePhone({ focused: true })
    device.inputText = async () => {
      state.text = 'helo'
      return await device.command('pressKey', { key: 'x' })
    }
    await expect(
      typeInField(ctx, FIELD, 'hello', {}, 'phone', clock())
    ).rejects.toThrow(
      new CheckpointFailure('notes shows 4 letters that are not the 5 typed')
    )
  })

  it.each([[false], [true]])(
    'says that the field lost the focus, hidden: %s',
    async hidden => {
      const { ctx } = makePhone({ focused: false })
      await expect(
        typeInField(ctx, FIELD, 'hello', { hidden }, 'phone', clock())
      ).rejects.toThrow(new CheckpointFailure('notes does not have the focus'))
    }
  )

  it('tells a lost letter of a hidden text from a readable one', async () => {
    const { ctx, device, state } = makePhone({ focused: true })
    device.inputText = async () => {
      state.text = '••••'
      return await device.command('pressKey', { key: 'x' })
    }
    await expect(
      typeInField(ctx, FIELD, 'hello', { hidden: true }, 'phone', clock())
    ).rejects.toThrow(
      new CheckpointFailure('notes shows 4 letters that are not the 5 typed')
    )
  })

  it('wants a hidden text hidden', async () => {
    const { ctx, device, state } = makePhone({ focused: true })
    const hidden = { hidden: true }
    await expect(
      typeInField(ctx, FIELD, 'hello', hidden, 'phone', clock())
    ).rejects.toThrow(
      new CheckpointFailure('notes does not hide its text of 5 letters')
    )
    device.inputText = async () => {
      state.text = '•••••'
      return await device.command('pressKey', { key: 'x' })
    }
    await typeInField(ctx, FIELD, 'hello', hidden, 'phone', clock())
  })
})

describe('reading what the keyboard offers', () => {
  const OPEN = { open: true, focused: true }

  it('waits until two looks in a row agree', async () => {
    const { ctx } = makePhone({
      ...OPEN,
      offers: [true, undefined, true, false, false]
    })
    expect(await readKeyboardOffer(ctx, 'phone', clock())).toEqual({
      keyboard: 'Gboard',
      ...OFFERS_NONE
    })
  })

  it('ends the run when it cannot read the keyboard', async () => {
    const { ctx } = makePhone({ ...OPEN, offers: [undefined] })
    const read = readKeyboardOffer(ctx, 'phone', clock())
    await expect(read).rejects.toThrow(HarnessError)
    await expect(read).rejects.toThrow(/its window is not in the hierarchy/)
  })

  it('ends the run when the keyboard never comes to rest', async () => {
    const offers = Array.from({ length: 200 }, (_, i) => i % 2 === 0)
    const { ctx } = makePhone({ ...OPEN, offers })
    await expect(readKeyboardOffer(ctx, 'phone', clock())).rejects.toThrow(
      new HarnessError('The keyboard never came to rest')
    )
  })

  /** The same phone with Samsung Keyboard, one picture for each look. */
  function samsungPhone(
    ...looks: Array<Parameters<typeof samsungImage>[0]>
  ): Phone {
    const phone = makePhone(OPEN)
    const { device } = phone
    device.hierarchy = async () => ({
      children: [{ id: `${FIELD}.textInput`, focused: true }, ...samsungNodes()]
    })
    const pngs = looks.map(look => pngOf(samsungImage(look)))
    device.screenshot = async () =>
      pngs.length > 1 ? pngs.shift() ?? pngs[0] : pngs[0]
    return phone
  }

  it.each([
    ['microphone', { tools: 40 }],
    ['tools', { microphone: 25 }]
  ])(
    'waits while only the %s changes, on Samsung Keyboard',
    async (_, first) => {
      // Taking the second look for the settled one would read it as dimmed:
      const { ctx } = samsungPhone(first, SAMSUNG_DIMMED, {})
      expect(await readKeyboardOffer(ctx, 'phone', clock())).toEqual({
        keyboard: 'Samsung Keyboard',
        ...OFFERS_ALL
      })
    }
  )

  it.each([
    [{}, OFFERS_ALL],
    [SAMSUNG_DIMMED, OFFERS_NONE]
  ])('reads Samsung Keyboard from the picture: %j', async (opts, expected) => {
    const { ctx } = samsungPhone(opts)
    await expectOffer(ctx, FIELD, expected, 'phone', clock())
  })

  it('takes no picture of a screen with Gboard', async () => {
    const { ctx, device } = makePhone(OPEN)
    await readKeyboardOffer(ctx, 'phone', clock())
    expect(device.steps()).not.toContain('screenshot')
  })

  it('throws any other fault as it is', async () => {
    const { ctx, device } = samsungPhone({})
    const fault = new Error('no picture')
    device.screenshot = async () => {
      throw fault
    }
    await expect(readKeyboardOffer(ctx, 'phone', clock())).rejects.toBe(fault)
  })

  it('passes on what is expected, and says what it saw', async () => {
    const { ctx, logs } = makePhone(OPEN)
    await expectOffer(ctx, FIELD, OFFERS_ALL, 'phone', clock())
    expect(logs).toEqual([
      'notes: Gboard offers a microphone and its suggestions'
    ])
  })

  it.each([
    [true, OFFERS_NONE, 'a microphone and its suggestions'],
    [false, OFFERS_ALL, 'no microphone and no suggestions']
  ])('fails on anything else: %s', async (offers, expected, seen) => {
    const { ctx } = makePhone({ ...OPEN, offers: [offers] })
    await expect(
      expectOffer(ctx, FIELD, expected, 'phone', clock())
    ).rejects.toThrow(`notes: Gboard offers ${seen}, not `)
  })

  it.each([
    ['microphone', { tools: SAMSUNG_DIMMED.tools }],
    ['suggestions', { microphone: SAMSUNG_DIMMED.microphone }]
  ])('fails on a keyboard that offers only its %s', async (_, opts) => {
    const { ctx } = samsungPhone(opts)
    for (const expected of [OFFERS_ALL, OFFERS_NONE]) {
      await expect(
        expectOffer(ctx, FIELD, expected, 'phone', clock())
      ).rejects.toThrow(CheckpointFailure)
    }
  })

  /** The keyboard's window leaves the hierarchy as it closes. */
  const GONE = { open: false, offers: [undefined] }

  it.each([
    [
      'expectOffer',
      async (ctx: EdgeE2eContext) => {
        await expectOffer(ctx, FIELD, OFFERS_ALL, 'phone', clock())
      }
    ],
    [
      'requireOffers',
      async (ctx: EdgeE2eContext) => {
        await requireOffers(ctx, FIELD, 'phone', clock())
      }
    ]
  ])('blames the app when the keyboard closes: %s', async (_, step) => {
    const { ctx } = makePhone({ ...GONE, focused: true })
    await expect(step(ctx)).rejects.toThrow(
      new CheckpointFailure('The keyboard closed while notes had the focus')
    )
    const { ctx: blurred } = makePhone({ ...GONE, focused: false })
    await expect(step(blurred)).rejects.toThrow(
      new CheckpointFailure('notes does not have the focus')
    )
  })

  it('blames the harness when an open keyboard cannot be read', async () => {
    const { ctx } = makePhone({ ...OPEN, offers: [undefined] })
    const seen = expectOffer(ctx, FIELD, OFFERS_ALL, 'phone', clock())
    await expect(seen).rejects.toThrow(HarnessError)
    await expect(seen).rejects.toThrow(/its window is not in the hierarchy/)
  })

  it('proves nothing on a phone that offers nothing anywhere', async () => {
    const { ctx } = makePhone(OPEN)
    await requireOffers(ctx, FIELD, 'phone', clock())
    const { ctx: silent } = makePhone({ ...OPEN, offers: [false] })
    const required = requireOffers(silent, FIELD, 'phone', clock())
    await expect(required).rejects.toThrow(HarnessError)
    await expect(required).rejects.toThrow(/its own settings/)
  })

  it.each([
    ['microphone', { tools: SAMSUNG_DIMMED.tools }],
    ['suggestions', { microphone: SAMSUNG_DIMMED.microphone }]
  ])('proves nothing on a phone that offers only its %s', async (_, opts) => {
    const { ctx } = samsungPhone(opts)
    await expect(requireOffers(ctx, FIELD, 'phone', clock())).rejects.toThrow(
      /its own settings/
    )
  })

  it('fails when the field loses the focus under the keyboard', async () => {
    const lost = new CheckpointFailure('notes does not have the focus')
    const { ctx, state } = makePhone({ open: true, focused: false })
    await expect(
      expectOffer(ctx, FIELD, OFFERS_ALL, 'phone', clock())
    ).rejects.toThrow(lost)
    expect(state.open).toBe(true)

    // Nor does it blame the phone's settings for that:
    const none = makePhone({ open: true, focused: false, offers: [false] })
    await expect(
      requireOffers(none.ctx, FIELD, 'phone', clock())
    ).rejects.toThrow(lost)
  })
})

describe('bringField', () => {
  const IDS: string[] = TEXT_INPUT_SECTIONS.map(({ id }) => id)
  const HEIGHT = 1000

  /** The fixture, a section every 400, which ends `foot` under the last one. */
  function makeList(
    offset: number,
    foot = 300
  ): {
    ctx: EdgeE2eContext
    device: FakeDevice
    drags: Array<{ startY: number; endY: number }>
    topOf: (id: string) => number
  } {
    const drags: Array<{ startY: number; endY: number }> = []
    const device = makeFakeDevice({
      bounds: { x: 0, y: 0, width: 500, height: HEIGHT }
    })
    const end = (IDS.length - 1) * 400 + foot - HEIGHT
    const swipe = device.swipe
    device.swipe = async (params, opts) => {
      const drag = params as { startY: number; endY: number }
      drags.push(drag)
      offset = Math.max(0, Math.min(end, offset + drag.startY - drag.endY))
      return await swipe(params, opts)
    }
    const topOf = (id: string): number => IDS.indexOf(id) * 400 - offset + 150
    device.hierarchy = async () => ({
      children: IDS.flatMap(id =>
        topOf(id) < 0 || topOf(id) > HEIGHT
          ? []
          : [
              {
                id: `${id}.textInput`,
                bounds: { x: 20, y: topOf(id), width: 400, height: 80 }
              }
            ]
      )
    })
    const ctx = {
      app: () => 'app.edge',
      device: () => device
    } as unknown as EdgeE2eContext
    return { ctx, device, drags, topOf }
  }

  it('leaves a field that is clear of the keyboard', async () => {
    const { ctx, drags } = makeList(0)
    await bringField(ctx, 'appSimple', 'phone')
    expect(drags).toEqual([])
  })

  it.each([
    ['down to', 0, 'appFilledPassword'],
    ['up to', 2600, 'appFilled'],
    ['a little up to', 1900, 'appFilledPassword']
  ])('goes %s a field', async (_, offset, id) => {
    const { ctx, topOf } = makeList(offset)
    await bringField(ctx, id, 'phone')
    expect(topOf(id)).toBeGreaterThanOrEqual(100)
    expect(topOf(id)).toBeLessThanOrEqual(420)
  })

  it('takes the last field where the screen ends', async () => {
    const { ctx, topOf } = makeList(0, 500)
    await bringField(ctx, 'appFilledName', 'phone')
    expect(topOf('appFilledName')).toBe(650)
  })

  it('refuses a section the fixture does not have', async () => {
    const { ctx, drags } = makeList(0)
    const brought = bringField(ctx, 'appFiled', 'phone')
    await expect(brought).rejects.toThrow(HarnessError)
    await expect(brought).rejects.toThrow(
      'The text-inputs fixture has no section appFiled'
    )
    expect(drags).toEqual([])
  })

  it('fails when the field never shows', async () => {
    const { ctx, device } = makeList(0)
    device.hierarchy = async () => ({ children: [] })
    await expect(bringField(ctx, 'appFilled', 'phone')).rejects.toThrow(
      'The component screen never showed the field appFilled'
    )
  })
})

describe('checkPasswordField and openProvenFixture', () => {
  /** A phone whose field is a password with an eye, or an ordinary one. */
  function passwordPhone(
    opts: { eyeWorks?: boolean; leaks?: boolean; offersShown?: boolean } = {}
  ): Phone {
    const { eyeWorks = true, leaks = false, offersShown = false } = opts
    const phone = makePhone({ offers: [false] })
    const { device, state } = phone
    const { tapOn, hierarchy } = device
    let shown = false
    device.tapOn = async (...args) => {
      const { id } = args[0] as { id?: string }
      if (id !== `${FIELD}.eyeIcon`) return await tapOn(...args)
      shown = eyeWorks && !shown
      state.offers = [shown && offersShown]
      return await device.command('pressKey', { key: 'x' })
    }
    device.hierarchy = async () => {
      const text = state.text
      state.text = shown || leaks ? text : '•'.repeat(text.length)
      const screen = await hierarchy()
      state.text = text
      return screen
    }
    return phone
  }

  /** Runs a step on a clock that skips its waits. */
  async function skipping(step: () => Promise<void>): Promise<unknown> {
    jest.useFakeTimers()
    try {
      return await settle(step().catch((error: unknown) => error))
    } finally {
      jest.useRealTimers()
    }
  }

  it('turns the eye twice, and checks each state', async () => {
    const { ctx } = passwordPhone()
    const states: string[] = []
    const failed = await skipping(async () => {
      await checkPasswordField(ctx, FIELD, async state => {
        states.push(state)
      })
    })
    expect(failed).toBeUndefined()
    expect(states).toEqual(['hidden', 'shown', 'hidden-again'])
  })

  it('fails when the eye does nothing, or the text is never hidden', async () => {
    const check = async (): Promise<void> => {}
    const { ctx } = passwordPhone({ eyeWorks: false })
    expect(
      await skipping(async () => {
        await checkPasswordField(ctx, FIELD, check)
      })
    ).toEqual(
      new CheckpointFailure('notes shows 8 letters that are not the 8 typed')
    )
    const { ctx: leaky } = passwordPhone({ leaks: true })
    expect(
      await skipping(async () => {
        await checkPasswordField(leaky, FIELD, check)
      })
    ).toEqual(
      new CheckpointFailure('notes does not hide its text of 8 letters')
    )
  })

  it('fails when the keyboard offers dictation for a shown password', async () => {
    const { ctx } = passwordPhone({ offersShown: true })
    const states: string[] = []
    const failed = await skipping(async () => {
      await checkPasswordField(ctx, FIELD, async state => {
        states.push(state)
      })
    })
    expect(failed).toBeInstanceOf(CheckpointFailure)
    expect(String(failed)).toContain(
      'notes: Gboard offers a microphone and its suggestions, not '
    )
    expect(states).toEqual(['hidden'])
  })

  /** A phone with the fixture's ordinary field. */
  function fixturePhone(start: Partial<Phone['state']> = {}): Phone {
    const phone = makePhone(start)
    const { ctx, device, state } = phone
    const { hierarchy } = device
    device.tapOn = async () => {
      state.open = state.focused = true
      return await device.command('pressKey', { key: 'x' })
    }
    device.screenSize = async () => ({ width: 500, height: 1000 })
    device.hierarchy = async () => {
      const { children = [] } = await hierarchy()
      const [field, ...keyboard] = children
      const bounds = { x: 20, y: 150, width: 400, height: 80 }
      return {
        bounds: { x: 0, y: 0, width: 500, height: 1000 },
        children: [{ ...field, id: 'appSimple.textInput', bounds }, ...keyboard]
      }
    }
    Object.assign(ctx, { app: () => 'app.edge' })
    return phone
  }

  it('ends the run on a phone that offers nothing in an ordinary field', async () => {
    const { ctx } = fixturePhone({ offers: [false] })
    const failed = await skipping(async () => {
      await openProvenFixture(ctx, 'phone')
    })
    expect(failed).toBeInstanceOf(HarnessError)
    expect(String(failed)).toContain('its own settings')
  })

  it('leaves the fixture with the keyboard closed, once it has proved it', async () => {
    const { ctx, state } = fixturePhone()
    expect(
      await skipping(async () => {
        await openProvenFixture(ctx, 'phone')
      })
    ).toBeUndefined()
    expect(state).toMatchObject({ open: false, text: 'Hello there' })
  })
})
