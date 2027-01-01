import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import {
  challengeLog,
  checkWidget,
  HELD_MAXIMUM,
  holdChallenge,
  MOST_TAPS,
  OFF_SIGN_UP_RATES,
  openChallenge,
  releaseChallenge,
  requireUnanswered,
  requireVerified,
  signUpPastWidget,
  tapRefusedWidget,
  tapWidget,
  waitForChallenge,
  waitForSolved,
  whileHeld,
  widgetRegions,
  widgetText,
  withCaptcha
} from '../rigs/captcha'
import {
  CHALLENGE_TITLE,
  CHALLENGE_TITLE_SELECTOR,
  closeChallenge
} from '../rigs/challengeModal'
import {
  acceptUsername,
  typeUsername,
  USERNAME_TRIES
} from '../rigs/credentials'
import { WELCOME_TEXT } from '../rigs/launch'
import { SIGN_IN_TEXT } from '../rigs/login'
import { finishSignUp, landOnHome, openSignUp } from '../rigs/signUp'
import { waitGone } from '../rigs/waitGone'
import type { CouchDoc } from '../stack/couch'
import { captchaFixture } from '../test/captchaFixture'
import { contextOf } from '../test/fakeContext'
import { fakeServerLog, makeFakeControl } from '../test/fakeControl'
import {
  commandFailure,
  type FakeDevice,
  hide,
  makeFakeDevice,
  show
} from '../test/fakeDevice'
import { settingsFixture } from '../test/settingsFixture'
import { settle } from '../test/settle'
import { ASK_AGAIN_MS } from './assertGone'
import type { EdgeE2eContext } from './context'
import type { ControlClient } from './control'
import { ELEMENT_TIMEOUT_MS, type HierarchyNode } from './device'
import { BlockedError, CheckpointFailure, HarnessError } from './result'

const TITLE = CHALLENGE_TITLE_SELECTOR

const MAXIMUMS = { altcha: 1, hcaptcha: 2, procaptcha: 3, recaptcha: 4 }

/** How each of a new account's terms begins, as the rig agrees to them. */
const TERMS = [
  'I understand that my funds are held securely',
  'I understand that if I lose this device',
  'I understand that if I lose my username and password',
  'I understand that I am responsible for safekeeping'
]

/** The login server's own. */
const DEFAULTS = {
  altcha: 1000000,
  hcaptcha: 1000000,
  procaptcha: 1000000,
  recaptcha: 1000000
}

/** A phone on a stack whose login server has settings and a log. */
interface FakeStack {
  ctx: EdgeE2eContext
  /** The `settings` document as it stands. */
  settings: CouchDoc
  /** The control calls that write, in order. */
  calls: string[]
  logs: string[]
  log: string
}

function makeStack(
  settings: Record<string, unknown> = {},
  over: Partial<ControlClient> = {},
  device: FakeDevice = makeFakeDevice()
): FakeStack {
  const modes = captchaFixture()
  const logs: string[] = []
  const stack: FakeStack = {
    ctx: contextOf(device, logs),
    settings: { ...settingsFixture(), ...modes.off, ...settings },
    calls: [],
    logs,
    log: ''
  }
  const control = makeFakeControl({
    find: async db => (db === 'login-settings' ? [{ ...stack.settings }] : []),
    putDocs: async (db, [doc]) => {
      stack.calls.push(`put ${db}`)
      stack.settings = doc
    },
    captcha: async mode => {
      stack.calls.push(`captcha ${mode}`)
      stack.settings = { ...stack.settings, ...modes[mode] }
    },
    serverLog: fakeServerLog(() => stack.log),
    ...over
  })
  stack.ctx = {
    ...stack.ctx,
    stack: { name: 'e2e-stack', hosts: {}, control }
  } as unknown as EdgeE2eContext
  return stack
}

/** A log line as the login server writes it, from an address no test may see. */
const ADDRESS = '203.0.113.7'
const line = (method: string, path: string, status: number): string =>
  `2026-12-22T14:00:00.000Z ${ADDRESS} ${method} ${path} ${status} 12ms\n`

describe('withCaptcha', () => {
  it("knows the sign-up rates of the fixture's mode off", () => {
    expect(OFF_SIGN_UP_RATES).toEqual(
      captchaFixture().off.challengeCreationsPerSecond
    )
  })

  it('runs the body in the mode, then puts everything back', async () => {
    const stack = makeStack({ altchaMaximums: MAXIMUMS })
    const before = { ...stack.settings }
    const during: unknown[] = []
    // The context has no `cli`: a CLI call would throw.
    await withCaptcha(stack.ctx, 'altcha', async () => {
      during.push(stack.settings.challengeCreationsPerSecond)
      stack.settings = { ...stack.settings, altchaMaximums: { altcha: 9 } }
    })
    expect(during).toEqual([{ altcha: 0 }])
    expect(stack.settings).toEqual(before)
    expect(stack.calls).toEqual([
      'captcha altcha',
      'put login-settings',
      'captcha off'
    ])
    expect(stack.logs).toEqual(['login-settings: mode off'])
  })

  it.each([undefined, null, { altcha: 1 }])(
    "gives a document with the maximums %j the server's defaults",
    async altchaMaximums => {
      const stack = makeStack({ altchaMaximums })
      const { putDocs } = stack.ctx.stack.control
      const written: unknown[] = []
      stack.ctx.stack.control.putDocs = async (db, docs) => {
        written.push(docs[0].altchaMaximums)
        await putDocs(db, docs)
      }
      await withCaptcha(stack.ctx, 'hcaptcha', async () => {
        await holdChallenge(stack.ctx, 'hcaptcha', 'hcaptcha')
      })
      // Never a missing map, which the login server would write back itself:
      expect(written).toEqual([
        { ...DEFAULTS, hcaptcha: HELD_MAXIMUM },
        DEFAULTS
      ])
      expect(stack.settings).toMatchObject({
        ...settingsFixture(),
        altchaMaximums: DEFAULTS
      })
      // It was never held, so nothing says that it was:
      expect(stack.logs).toEqual(['login-settings: mode off'])
    }
  )

  it('puts everything back after a body that throws, and throws its error', async () => {
    const stack = makeStack({ altchaMaximums: MAXIMUMS })
    const failure = new CheckpointFailure('the body failed')
    await expect(
      withCaptcha(stack.ctx, 'recaptcha', async () => {
        throw failure
      })
    ).rejects.toBe(failure)
    expect(stack.settings).toMatchObject({
      altchaMaximums: MAXIMUMS,
      challengeCreationsPerSecond: OFF_SIGN_UP_RATES
    })
    expect(stack.logs).toEqual(['login-settings: mode off'])
  })

  it('sets off after a mode call that throws, which may have set the mode', async () => {
    const modes: string[] = []
    const stack = makeStack(
      {},
      {
        captcha: async mode => {
          modes.push(mode)
          if (mode === 'altcha') throw new Error('no restart')
        }
      }
    )
    const body = jest.fn(async () => {})
    await expect(withCaptcha(stack.ctx, 'altcha', body)).rejects.toThrow(
      'no restart'
    )
    expect(body).not.toHaveBeenCalled()
    expect(modes).toEqual(['altcha', 'off'])
  })

  it.each([{ altcha: 0 }, { hcaptcha: 0, altcha: 1000000000 }, undefined])(
    'is a harness error when the server is left with rates %j',
    async challengeCreationsPerSecond => {
      const stack = makeStack(
        { challengeCreationsPerSecond },
        { captcha: async () => {} }
      )
      const left = withCaptcha(stack.ctx, 'altcha', async () => {})
      await expect(left).rejects.toBeInstanceOf(HarnessError)
      expect(stack.logs).toEqual([
        'cleanup failed: login-settings: the sign-up rates are not those of mode off'
      ])
    }
  )

  it("reports the body's error over the cleanup's, and tries every step", async () => {
    const stack = makeStack(
      {},
      {
        putDocs: async () => {
          throw new Error('no write')
        }
      }
    )
    await expect(
      withCaptcha(stack.ctx, 'altcha', async () => {
        throw new Error('the body failed')
      })
    ).rejects.toThrow('the body failed')
    expect(stack.logs).toEqual([
      'cleanup failed: no write',
      'login-settings: mode off'
    ])
  })

  it('logs no value of the document', async () => {
    const stack = makeStack(
      { altchaMaximums: MAXIMUMS },
      { captcha: async () => {} }
    )
    stack.settings.challengeCreationsPerSecond = { altcha: 0 }
    await expect(
      withCaptcha(stack.ctx, 'altcha', async () => {})
    ).rejects.toThrow(HarnessError)
    for (const { syncApiKey, ipApiKey } of [settingsFixture()]) {
      expect(stack.logs.join('\n')).not.toContain(syncApiKey)
      expect(stack.logs.join('\n')).not.toContain(ipApiKey)
    }
  })

  /**
   * A stack on which a run held an hCaptcha and could not clean up, with
   * what the server's own maximums were before it.
   */
  async function leftHeld(own?: Record<string, number>): Promise<FakeStack> {
    let down = false
    const stack: FakeStack = makeStack(
      own == null ? {} : { altchaMaximums: own }
    )
    const { control } = stack.ctx.stack
    const { captcha, putDocs } = control
    const refuse = (): void => {
      if (down) throw new Error('fetch failed')
    }
    control.captcha = async mode => {
      refuse()
      await captcha(mode)
    }
    control.putDocs = async (...args) => {
      refuse()
      await putDocs(...args)
    }
    await expect(
      withCaptcha(stack.ctx, 'hcaptcha', async () => {
        await holdChallenge(stack.ctx, 'hcaptcha', 'hcaptcha')
        down = true
      })
    ).rejects.toThrow('fetch failed')
    down = false
    expect(stack.settings.altchaMaximums).toMatchObject({
      hcaptcha: HELD_MAXIMUM
    })
    stack.calls.length = 0
    stack.logs.length = 0
    return stack
  }

  it.each([
    ['no maximums', undefined, DEFAULTS],
    [
      'maximums of its own',
      MAXIMUMS,
      // What the held one was is lost, so the server's default stands in:
      { ...MAXIMUMS, hcaptcha: 1000000 }
    ]
  ])(
    'lets go of a maximum a failed cleanup left held, on a server with %s',
    async (_, own, after) => {
      const stack = await leftHeld(own)
      const seen: unknown[] = []
      await withCaptcha(stack.ctx, 'hcaptcha', async () => {
        seen.push(stack.settings.altchaMaximums)
        const held = await holdChallenge(stack.ctx, 'hcaptcha', 'hcaptcha')
        seen.push(stack.settings.altchaMaximums)
        await releaseChallenge(stack.ctx, 'hcaptcha', held)
        seen.push(stack.settings.altchaMaximums)
      })
      expect(seen).toEqual([
        after,
        expect.objectContaining({ hcaptcha: HELD_MAXIMUM }),
        after
      ])
      expect(stack.settings.altchaMaximums).toEqual(after)
      // The restart into the mode comes after the write, and loads it:
      expect(stack.calls.slice(0, 2)).toEqual([
        'put login-settings',
        'captcha hcaptcha'
      ])
      expect(stack.logs).toEqual([
        'login-settings: an earlier run left an Altcha maximum held',
        'login-settings: mode off'
      ])
    }
  )

  it('is a harness error on a stack with no settings document', async () => {
    const stack = makeStack({}, { find: async () => [] })
    await expect(
      withCaptcha(stack.ctx, 'altcha', async () => {})
    ).rejects.toThrow(
      new HarnessError('login-settings has no settings document')
    )
    expect(stack.calls).toEqual([])
  })
})

describe('holdChallenge and releaseChallenge', () => {
  it("raises one kind's maximum and puts back exactly what was there", async () => {
    const stack = makeStack({ altchaMaximums: MAXIMUMS })
    const before = { ...stack.settings }
    const held = await holdChallenge(stack.ctx, 'hcaptcha', 'hcaptcha')
    // Under 2^31, where the login server's arithmetic wraps:
    expect(HELD_MAXIMUM).toBeLessThan(2 ** 31)
    expect(stack.settings).toEqual({
      ...before,
      ...captchaFixture().hcaptcha,
      altchaMaximums: { ...MAXIMUMS, hcaptcha: HELD_MAXIMUM }
    })
    expect(stack.calls).toEqual(['put login-settings', 'captcha hcaptcha'])

    await releaseChallenge(stack.ctx, 'hcaptcha', held)
    expect(stack.settings).toEqual({
      ...before,
      ...captchaFixture().hcaptcha
    })
    expect(stack.calls.slice(2)).toEqual([
      'put login-settings',
      'captcha hcaptcha'
    ])
  })

  it('never hands over a held maximum as the original', async () => {
    const stack = makeStack({
      altchaMaximums: { ...MAXIMUMS, recaptcha: HELD_MAXIMUM }
    })
    const held = await holdChallenge(stack.ctx, 'hcaptcha', 'hcaptcha')
    expect(stack.settings.altchaMaximums).toEqual({
      ...MAXIMUMS,
      hcaptcha: HELD_MAXIMUM,
      recaptcha: 1000000
    })
    expect(held).toEqual({
      altchaMaximums: { ...MAXIMUMS, recaptcha: 1000000 }
    })
  })

  it('writes all four kinds into a document with none', async () => {
    const stack = makeStack()
    const held = await holdChallenge(stack.ctx, 'procaptcha-pass', 'procaptcha')
    expect(stack.settings.altchaMaximums).toEqual({
      altcha: 1000000,
      hcaptcha: 1000000,
      procaptcha: HELD_MAXIMUM,
      recaptcha: 1000000
    })
    await releaseChallenge(stack.ctx, 'procaptcha-pass', held)
    expect(stack.settings.altchaMaximums).toEqual(DEFAULTS)
  })
})

describe('waitForChallenge', () => {
  it('waits for the title', async () => {
    const device = makeFakeDevice({ screen: [TITLE] })
    await waitForChallenge(contextOf(device), 'phone')
    expect(device.steps()).toEqual([`assertVisible ${TITLE}`])
  })
})

/**
 * The challenge page as an iPhone lists it: one point is one CSS pixel. The
 * web view and its form are where a phone had them.
 */
const iosPage = (children: HierarchyNode[] = []): HierarchyNode => ({
  type: 'WebView',
  bounds: { x: 18, y: 214, width: 357, height: 319 },
  children: [
    { text: 'form', bounds: { x: 38, y: 234, width: 317, height: 162 } },
    ...children
  ]
})

/** The same page on an Android phone, at 3.5 pixels to a CSS pixel. */
const androidPage = (children: HierarchyNode[] = []): HierarchyNode => ({
  type: 'WebView',
  bounds: { x: 64, y: 552, width: 1314, height: 1568 },
  children: [
    { id: 'container', bounds: { x: 134, y: 622, width: 1176, height: 556 } },
    ...children
  ]
})

/** What the log says of a widget tapped by its element, or without one. */
const byElement = (provider: string): string =>
  `tapped the ${provider} widget by its element`
const byPoint = (provider: string): string =>
  `tapped the ${provider} widget at a fixed point: the phone listed no element to tap`

/** What a phone lists of the open challenge's own modal. */
const OPEN = [CHALLENGE_TITLE]

/** How long a read of `phone` takes. */
const READ_MS = 100

/** A phone whose reads take time, and list what `page` answers by then. */
function phone(
  page: (elapsedMs: number) => HierarchyNode[],
  screen: string[] = [...OPEN, widgetText('procaptcha')]
): FakeDevice {
  const device = makeFakeDevice({ screen })
  const { hierarchy } = device
  const started = Date.now()
  device.hierarchy = async () => {
    await new Promise(resolve => setTimeout(resolve, READ_MS))
    const tree = await hierarchy()
    const elements = page(Date.now() - started)
    return { children: [...(tree.children ?? []), ...elements] }
  }
  return device
}

describe('tapWidget', () => {
  it.each([
    [
      'hcaptcha' as const,
      iosPage([
        {
          text: 'I am human',
          bounds: { x: 106, y: 263, width: 76, height: 19 }
        }
      ]),
      '144, 273'
    ],
    [
      'recaptcha' as const,
      iosPage([
        {
          text: "Recaptcha requires verification. I'm not a robot",
          bounds: { x: 57, y: 256, width: 29, height: 30 }
        }
      ]),
      '72, 271'
    ],
    [
      'recaptcha' as const,
      androidPage([
        {
          id: 'recaptcha-anchor',
          bounds: { x: 232, y: 699, width: 101, height: 101 }
        }
      ]),
      '283, 750'
    ]
  ])("taps %s's checkbox by its element", async (provider, page, point) => {
    const device = makeFakeDevice({ screen: OPEN, elements: [page] })
    const logs: string[] = []
    await tapWidget(contextOf(device, logs), provider, 'phone')
    expect(device.steps()).toEqual([
      `assertVisible ${widgetText(provider)}`,
      'hierarchy',
      `tapOn ${point}`
    ])
    expect(logs).toEqual([byElement(provider)])
  })

  it.each([
    ['hcaptcha' as const, '77, 273'],
    ['recaptcha' as const, '73, 272']
  ])(
    'works out where the page draws the checkbox of %s',
    async (provider, point) => {
      const device = makeFakeDevice({ screen: OPEN, elements: [iosPage()] })
      const logs: string[] = []
      await tapWidget(contextOf(device, logs), provider)
      expect(device.steps()).toContain(`tapOn ${point}`)
      expect(logs).toEqual([byPoint(provider)])
    }
  )

  it('scales by the margin of a web view that lists nothing', async () => {
    const empty = { ...androidPage(), children: undefined }
    const device = makeFakeDevice({
      screen: OPEN,
      elements: [{ children: [empty] }]
    })
    await tapWidget(contextOf(device), 'recaptcha')
    // The phone drew it at 283, 750, in a box of 101:
    expect(device.steps()).toContain('tapOn 282, 758')
  })

  it('passes over a checkbox whose box is empty', async () => {
    const hidden = { x: 0, y: 0, width: 0, height: 0 }
    const page = iosPage([{ text: 'I am human', bounds: hidden }])
    const device = makeFakeDevice({ screen: OPEN, elements: [page] })
    const logs: string[] = []
    await tapWidget(contextOf(device, logs), 'hcaptcha')
    expect(device.steps()).toContain('tapOn 77, 273')
    expect(logs).toEqual([byPoint('hcaptcha')])
  })
})

describe("tapWidget on procaptcha's checkbox", () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  const LABEL = widgetText('procaptcha')

  /** The label, whose text is the checkbox's too, right of the checkbox. */
  const label: HierarchyNode = {
    type: 'StaticText',
    text: LABEL,
    bounds: { x: 243, y: 247, width: 50, height: 42 }
  }
  const checkbox = (
    type: string,
    bounds: HierarchyNode['bounds']
  ): HierarchyNode => ({ type, text: LABEL, bounds })
  /** The checkbox as an iPhone listed it before Prosopo moved it. */
  const OLD = checkbox('Switch', { x: 200, y: 253, width: 29, height: 30 })

  const tapsOf = (device: FakeDevice): string[] =>
    device.steps().filter(step => step.startsWith('tapOn'))

  it.each<[string, HierarchyNode, string]>([
    ['the old layout on an iPhone', iosPage([OLD, label]), '215, 268'],
    [
      'the old layout on an Android phone',
      androidPage([
        checkbox('CheckBox', { x: 739, y: 688, width: 105, height: 102 }),
        { ...label, bounds: { x: 890, y: 671, width: 175, height: 136 } }
      ]),
      '792, 739'
    ],
    [
      // From the widget's corner, x 121 to 149 and y 5 to 33:
      'the new layout, its label listed first',
      iosPage([
        label,
        checkbox('Switch', { x: 166, y: 239, width: 28, height: 28 })
      ]),
      '180, 253'
    ]
  ])('taps it in %s', async (_, page, point) => {
    const device = phone(() => [page])
    const logs: string[] = []
    await settle(tapWidget(contextOf(device, logs), 'procaptcha', 'phone'))
    expect(device.steps()).toEqual(['hierarchy', `tapOn ${point}`])
    expect(logs).toEqual([byElement('procaptcha')])
  })

  it.each<[string, HierarchyNode[]]>([
    ['is not listed', [label]],
    [
      'has an empty box',
      [label, checkbox('Switch', { x: 0, y: 0, width: 0, height: 0 })]
    ]
  ])('waits for one that at first %s', async (_, early) => {
    const lateMs = ELEMENT_TIMEOUT_MS - 1000
    const device = phone(elapsed => [
      iosPage(elapsed < lateMs ? early : [OLD, label])
    ])
    const started = Date.now()
    await settle(tapWidget(contextOf(device), 'procaptcha'))
    expect(tapsOf(device)).toEqual(['tapOn 215, 268'])
    expect(Date.now() - started).toBeLessThan(ELEMENT_TIMEOUT_MS)
  })

  const noCheckbox = (listed: string): CheckpointFailure =>
    new CheckpointFailure(
      `The procaptcha widget shows no checkbox to tap; its page lists ${listed}`
    )

  it.each<[string, string[], HierarchyNode, Error]>([
    [
      'an open challenge lists its page but never a checkbox',
      [...OPEN, LABEL],
      iosPage([label]),
      noCheckbox(`"form", "${LABEL}"`)
    ],
    [
      'an open challenge lists the page without its widget',
      OPEN,
      androidPage([{ type: 'View', bounds: label.bounds }]),
      noCheckbox('elements with no text')
    ],
    [
      // A phone that shows the page as one empty view:
      'an open challenge lists its web view empty',
      OPEN,
      { type: 'WebView', bounds: { x: 18, y: 214, width: 357, height: 319 } },
      new HarnessError(
        "The phone listed the open challenge's page as an empty view"
      )
    ],
    [
      'an open challenge lists its checkbox with an empty box only',
      [...OPEN, LABEL],
      iosPage([label, checkbox('Switch', { x: 0, y: 0, width: 0, height: 0 })]),
      noCheckbox(`"form", "${LABEL}", "${LABEL}"`)
    ],
    [
      'the challenge has gone',
      [LABEL],
      iosPage([label]),
      new CheckpointFailure('The challenge is not on screen')
    ]
  ])('fails, and taps nothing, when %s', async (_, screen, page, error) => {
    const device = phone(() => [page], screen)
    const started = Date.now()
    await expect(
      settle(tapWidget(contextOf(device), 'procaptcha'))
    ).rejects.toEqual(error)
    expect(tapsOf(device)).toEqual([])
    // One wait, and the read that starts once it is up:
    expect(Date.now() - started).toBeLessThanOrEqual(
      ELEMENT_TIMEOUT_MS + 2 * READ_MS
    )
  })
})

describe.each([
  ['tapWidget', tapWidget],
  ['widgetRegions', widgetRegions]
])('what %s makes of a widget it cannot find', (_, rig) => {
  it.each<[string, HierarchyNode[]]>([
    ['is not listed', []],
    ['has no bounds', [{ type: 'WebView' }]],
    [
      'has an empty box',
      [{ type: 'WebView', bounds: { x: 18, y: 214, width: 0, height: 0 } }]
    ]
  ])(
    "is a harness error when an open challenge's web view %s",
    async (_, elements) => {
      const device = makeFakeDevice({ screen: OPEN, elements })
      await expect(rig(contextOf(device), 'hcaptcha')).rejects.toEqual(
        new HarnessError(
          "The hierarchy gives no bounds for the challenge's web view"
        )
      )
      expect(device.steps()).not.toContainEqual(expect.stringMatching(/^tapOn/))
    }
  )

  it.each<[string, HierarchyNode[]]>([
    ['with its page', []],
    ['before its page', [iosPage()]]
  ])(
    "is the app's failure when the challenge has gone %s",
    async (_, elements) => {
      const device = makeFakeDevice({ screen: ['Choose Username'], elements })
      await expect(rig(contextOf(device), 'hcaptcha')).rejects.toEqual(
        new CheckpointFailure('The challenge is not on screen')
      )
      expect(device.steps()).not.toContainEqual(expect.stringMatching(/^tapOn/))
    }
  )
})

describe('tapRefusedWidget', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  const LABEL = widgetText('procaptcha')
  const SPIN_MS = 1000

  /**
   * A refused Procaptcha on a phone whose reads take `readMs`. A tap on its
   * checkbox does each of `taps` in turn; one beside it does nothing.
   */
  function refused(
    type: string,
    readMs: number,
    taps: Array<'spins' | 'hangs' | 'closes'>,
    dy: number = 0,
    workingLists: HierarchyNode[] = [],
    workingDropsText: boolean = false
  ): { device: FakeDevice; logs: string[]; ctx: EdgeE2eContext } {
    const box = { x: 192, y: 253, width: 29, height: 30 }
    const left = [...taps]
    let spinsUntil = 0
    let open = true
    const device = makeFakeDevice({ screen: [LABEL] })
    const { tapOn } = device
    device.tapOn = async (...args) => {
      const { point } = args[0] as { point: string }
      const [x, y] = point.split(', ').map(Number)
      const moved = { point: `${x}, ${y + dy}` }
      const result = await tapOn(moved)
      if (moved.point !== '207, 268' || Date.now() < spinsUntil) return result
      const tap = left.shift()
      if (tap === 'spins') spinsUntil = Date.now() + SPIN_MS
      if (tap === 'hangs') spinsUntil = Infinity
      if (tap === 'closes') open = false
      return result
    }
    device.hierarchy = async () => {
      await new Promise(resolve => setTimeout(resolve, readMs))
      if (!open) return { children: [] }
      const works = Date.now() < spinsUntil
      return {
        children: [
          { type: 'StaticText', text: CHALLENGE_TITLE },
          iosPage([
            ...(works
              ? [
                  { type: 'Other', text: 'Checking that you are human' },
                  ...workingLists
                ]
              : [{ type, text: LABEL, bounds: box }]),
            ...(works && workingDropsText
              ? []
              : [{ type: 'StaticText', text: LABEL }])
          ])
        ]
      }
    }
    const logs: string[] = []
    return { device, logs, ctx: contextOf(device, logs) }
  }
  const tapsOf = (device: FakeDevice): number =>
    device.steps().filter(step => step.startsWith('tapOn')).length

  it.each(['CheckBox', 'Switch'])(
    'sees the %s give way, and waits for it to come back',
    async type => {
      const { ctx, device, logs } = refused(type, 100, ['spins'])
      const started = Date.now()
      await settle(tapRefusedWidget(ctx, 'phone'))
      expect(tapsOf(device)).toBe(1)
      expect(Date.now() - started).toBeGreaterThanOrEqual(SPIN_MS)
      expect(logs).toEqual(['the refused widget took tap 1'])
    }
  )

  it('sees the widget at work while a phone lists its checkbox with an empty box', async () => {
    const empty = { x: 0, y: 0, width: 0, height: 0 }
    const { ctx, device, logs } = refused('Switch', 100, ['spins'], 0, [
      { type: 'Switch', text: LABEL, bounds: empty }
    ])
    await settle(tapRefusedWidget(ctx, 'phone'))
    expect(tapsOf(device)).toBe(1)
    expect(logs).toEqual(['the refused widget took tap 1'])
  })

  it("fails when the spec's tap took the checkbox and it never comes back", async () => {
    // The spec's tapWidget has tapped already, and the widget still spins:
    const device = phone(() => [iosPage([{ type: 'StaticText', text: LABEL }])])
    await expect(settle(tapRefusedWidget(contextOf(device)))).rejects.toEqual(
      new CheckpointFailure(
        'The procaptcha checkbox did not come back after a tap'
      )
    )
    expect(tapsOf(device)).toBe(0)
  })

  it('fails when the spinner hangs, its text gone, and no checkbox comes back', async () => {
    // No read sees the widget at work, so the rig waits to tap again:
    const { ctx, device, logs } = refused(
      'CheckBox',
      100,
      ['hangs'],
      0,
      [],
      true
    )
    await expect(settle(tapRefusedWidget(ctx))).rejects.toEqual(
      new CheckpointFailure(
        'The procaptcha checkbox did not come back after a tap'
      )
    )
    expect(tapsOf(device)).toBe(1)
    expect(logs).toEqual([])
  })

  it('taps again when no read met the spinner', async () => {
    const { ctx, device, logs } = refused('CheckBox', 100, ['spins', 'spins'])
    // The first read after the first tap stalls past the spinner:
    const { hierarchy } = device
    device.hierarchy = async () => {
      if (tapsOf(device) === 1) {
        await new Promise(resolve => setTimeout(resolve, SPIN_MS))
      }
      return await hierarchy()
    }
    await settle(tapRefusedWidget(ctx))
    expect(tapsOf(device)).toBe(2)
    expect(logs).toEqual(['the refused widget took tap 2'])
  })

  it('fails when every tap misses the checkbox', async () => {
    const { ctx, device, logs } = refused('Switch', 100, ['spins'], 150)
    const tapping = settle(tapRefusedWidget(ctx))
    await expect(tapping).rejects.toEqual(
      new CheckpointFailure(
        `The refused procaptcha widget took none of ${MOST_TAPS} taps`
      )
    )
    expect(tapsOf(device)).toBe(MOST_TAPS)
    expect(logs).toEqual([])
  })

  it.each([
    [
      'never comes back',
      'hangs' as const,
      'The procaptcha checkbox did not come back after a tap'
    ],
    [
      'is gone with its challenge',
      'closes' as const,
      'The challenge is not on screen'
    ]
  ])('fails when the checkbox %s', async (_, tap, message) => {
    const { ctx, device } = refused('CheckBox', 100, [tap])
    await expect(settle(tapRefusedWidget(ctx))).rejects.toEqual(
      new CheckpointFailure(message)
    )
    expect(tapsOf(device)).toBe(1)
  })
})

describe('widgetRegions', () => {
  it.each(['recaptcha' as const, 'procaptcha' as const])(
    "is %s's box alone, whose notice is an element",
    async provider => {
      const height = provider === 'recaptcha' ? 77 : 81
      const ios = makeFakeDevice({ screen: OPEN, elements: [iosPage()] })
      expect(await widgetRegions(contextOf(ios), provider, 'phone')).toEqual([
        { include: { x: 45, y: 234, width: 303, height } }
      ])
      const android = makeFakeDevice({
        screen: OPEN,
        elements: [androidPage()]
      })
      expect(await widgetRegions(contextOf(android), provider)).toEqual([
        {
          include: {
            x: 190.75,
            y: 622,
            width: 303 * 3.5,
            height: height * 3.5
          }
        }
      ])
    }
  )

  it("leaves out hcaptcha's notice, which no element has the box of", async () => {
    const device = makeFakeDevice({ screen: OPEN, elements: [iosPage()] })
    expect(await widgetRegions(contextOf(device), 'hcaptcha')).toEqual([
      { include: { x: 45, y: 234, width: 303, height: 77 } },
      { exclude: { x: 48, y: 281, width: 220, height: 28 } }
    ])
  })
})

describe('checkWidget', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  const POINT = '77, 273'
  const VERIFYING = ['Verifying', 'Verifying...']

  /** How long the provider takes to verify an answer that is on its way. */
  const VERIFY_MS = 20000

  /**
   * A phone with a held hCaptcha on screen, whose taps on its checkbox do
   * each of `taps` in turn. A number is an early solve seen while its answer
   * is on its way: the page no longer says that it is working, and closes
   * once the login server has answered with that status. A challenge that
   * closes comes back when the app is launched again.
   */
  function phone(
    taps: Array<'holds' | 'solves' | 'closes' | 'nothing' | number>
  ): {
    device: FakeDevice
    stack: FakeStack
  } {
    const titles = [TITLE, CHALLENGE_TITLE]
    const left = [...taps]
    const device = makeFakeDevice({
      screen: [...titles, WELCOME_TEXT, SIGN_IN_TEXT, 'Create account'],
      elements: [iosPage()],
      tapMoves: {
        'Create account': show(...titles),
        [POINT]: screen => {
          const tap = left.shift()
          if (tap === 'holds') show(...VERIFYING)(screen)
          if (tap === 'solves' || tap === 'closes') hide(...titles)(screen)
          if (tap === 'solves') stack.log += line('POST', '/captcha/AAA', 200)
          if (typeof tap === 'number') {
            setTimeout(() => {
              stack.log += line('POST', '/captcha/AAA', tap)
              hide(...titles)(screen)
            }, VERIFY_MS)
          }
        }
      }
    })
    const stack = makeStack({}, {}, device)
    return { device, stack }
  }
  const count = (device: FakeDevice, step: RegExp): number =>
    device.steps().filter(text => step.test(text)).length

  it('leaves a held challenge up after one tap', async () => {
    const { device, stack } = phone(['holds'])
    await settle(checkWidget(stack.ctx, 'hcaptcha', 'phone'))
    expect(count(device, /^tapOn 77, 273$/)).toBe(1)
    expect(count(device, /^launchApp/)).toBe(0)
  })

  it('launches once more after an early finish', async () => {
    const { device, stack } = phone(['solves', 'holds'])
    await settle(checkWidget(stack.ctx, 'hcaptcha', 'phone'))
    expect(count(device, /^tapOn 77, 273$/)).toBe(2)
    expect(count(device, /^launchApp/)).toBe(1)
    expect(stack.logs).toEqual([
      byPoint('hcaptcha'),
      'the held hcaptcha challenge was solved early; opening another',
      byPoint('hcaptcha')
    ])
  })

  it('is a harness error after a second early finish', async () => {
    const { device, stack } = phone(['solves', 'solves'])
    const checking = settle(checkWidget(stack.ctx, 'hcaptcha'))
    await expect(checking).rejects.toEqual(
      new HarnessError('The held hcaptcha challenge was solved early twice')
    )
    expect(count(device, /^launchApp/)).toBe(1)
  })

  it('launches once more when its answer was still on its way', async () => {
    const { device, stack } = phone([200, 'holds'])
    await settle(checkWidget(stack.ctx, 'hcaptcha', 'phone'))
    expect(count(device, /^tapOn 77, 273$/)).toBe(2)
    expect(count(device, /^launchApp/)).toBe(1)
    // It lets the solved challenge close before the app is launched again:
    const steps = device.steps()
    expect(steps.indexOf(`assertNotVisible ${TITLE}`)).toBeLessThan(
      steps.findIndex(step => step.startsWith('launchApp'))
    )
    expect(stack.logs).toEqual([
      byPoint('hcaptcha'),
      'the held hcaptcha challenge was solved early; opening another',
      byPoint('hcaptcha')
    ])
  })

  it('blocks when the provider did not verify an answer on its way', async () => {
    const { stack } = phone([503])
    await expect(settle(checkWidget(stack.ctx, 'hcaptcha'))).rejects.toEqual(
      new BlockedError('hcaptcha did not verify for the stack: 503')
    )
  })

  it.each([
    [
      'the login server refuses the answer',
      400,
      'The login server answered the hcaptcha challenge with 400'
    ],
    [
      'the challenge closes with no answer',
      'closes' as const,
      'No answer to the hcaptcha challenge within 58 s: the challenge closed after a tap on its widget'
    ],
    [
      'the widget does not pass the tap',
      'nothing' as const,
      'No answer to the hcaptcha challenge within 58 s: the widget did not pass the user after a tap'
    ]
  ])("is the app's failure when %s", async (_, tap, message) => {
    const { device, stack } = phone([tap])
    await expect(settle(checkWidget(stack.ctx, 'hcaptcha'))).rejects.toEqual(
      new CheckpointFailure(message)
    )
    expect(count(device, /^launchApp/)).toBe(0)
  })

  it("never takes an earlier challenge's answer for this tap's", async () => {
    const { stack } = phone(['nothing'])
    stack.log = line('POST', '/captcha/ZZZ', 200)
    await expect(settle(checkWidget(stack.ctx, 'hcaptcha'))).rejects.toEqual(
      new CheckpointFailure(
        'No answer to the hcaptcha challenge within 58 s: the widget did not pass the user after a tap'
      )
    )
  })
})

describe('whileHeld', () => {
  const TITLES = [CHALLENGE_TITLE, TITLE]
  const CLOSING_TAP = '120, 80'
  const EARLY =
    'The held hcaptcha challenge was solved early, after its widget was checked: '
  const missing = new CheckpointFailure('Checkpoint checked: not visible')

  /** A held hCaptcha on screen, its widget checked. */
  function held(over: Partial<ControlClient> = {}): {
    device: FakeDevice
    stack: FakeStack
    /** The challenge closes by itself, with this answer if it had one. */
    end: (status?: number) => void
    run: (body?: () => Promise<void>) => Promise<void>
  } {
    const device = makeFakeDevice({
      screen: TITLES,
      boundsOf: {
        [CHALLENGE_TITLE]: { x: 20, y: 160, width: 200, height: 30 }
      },
      tapMoves: { [CLOSING_TAP]: hide(...TITLES) }
    })
    const stack = makeStack({}, over, device)
    stack.log = line('GET', '/captcha/AAA', 200)
    return {
      device,
      stack,
      end: status => {
        if (status != null) stack.log += line('POST', '/captcha/AAA', status)
        hide(...TITLES)(device.screen)
      },
      run: async (body = async () => {}) => {
        await whileHeld(stack.ctx, 'hcaptcha', 0, 'phone', body)
      }
    }
  }

  it('closes the challenge after the body, and reads the log last', async () => {
    const { device, stack, run } = held()
    await run(async () => {
      expect(device.screen).toContain(CHALLENGE_TITLE)
      stack.ctx.log('the body')
    })
    expect(device.steps()).toEqual([
      'hierarchy',
      `tapOn ${CLOSING_TAP}`,
      `assertNotVisible ${TITLE}`
    ])
    expect(stack.logs).toEqual([
      'the body',
      'challenges: [{"loads":1,"refusals":[],"answers":[]}]'
    ])
  })

  /** Each moment at which the challenge can end before the rig closes it. */
  const MOMENTS: Array<
    [
      string,
      string,
      (phone: ReturnType<typeof held>, status?: number) => Promise<void>
    ]
  > = [
    [
      'while the body looks at it',
      missing.message,
      async ({ end, run }, status) => {
        await run(async () => {
          end(status)
          throw missing
        })
      }
    ],
    [
      'once the body has looked, before the rig finds the title',
      'The challenge is not on screen',
      async ({ end, run }, status) => {
        await run(async () => {
          end(status)
        })
      }
    ],
    [
      'after the rig found the title, before its tap',
      `The login server got an answer to the open challenge: `,
      async ({ device, end, run }, status) => {
        const { tapOn } = device
        device.tapOn = async (...args) => {
          end(status)
          return await tapOn(...args)
        }
        await run()
      }
    ]
  ]

  describe.each(MOMENTS)('when the challenge ends %s', (_, reason, play) => {
    it('is a harness error for an early solve', async () => {
      const error: unknown = await play(held(), 200).catch(
        (error: unknown) => error
      )
      expect(error).toBeInstanceOf(HarnessError)
      expect(String(error)).toContain(EARLY + reason)
    })

    it('blocks when the provider did not verify the solve', async () => {
      await expect(play(held(), 503)).rejects.toEqual(
        new BlockedError('hcaptcha did not verify for the stack: 503')
      )
    })

    it("stays the app's failure when its answer was refused", async () => {
      const error: unknown = await play(held(), 400).catch(
        (error: unknown) => error
      )
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(String(error)).toContain(reason)
    })
  })

  it.each(MOMENTS.slice(0, 2))(
    "is the app's failure when the challenge closes %s, unsolved",
    async (_, reason, play) => {
      const error: unknown = await play(held()).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(String(error)).toContain(reason)
    }
  )

  it('passes when the answer comes after the tap has closed the challenge', async () => {
    // The app was told of no solve, so it raises another challenge:
    const { device, end, run } = held()
    const { assertNotVisible } = device
    device.assertNotVisible = async (...args) => {
      setTimeout(() => {
        end(200)
      }, 0)
      return await assertNotVisible(...args)
    }
    await run()
  })

  it("stays the app's failure when only an earlier challenge was solved", async () => {
    const { stack, run } = held()
    stack.log +=
      line('POST', '/captcha/AAA', 200) + line('GET', '/captcha/BBB', 200)
    await expect(
      run(async () => {
        throw missing
      })
    ).rejects.toBe(missing)
  })

  it("stays the app's failure when the challenge does not close", async () => {
    const { device, run } = held()
    device.tapOn = async () => await device.waitForAnimationToEnd({})
    await expect(run()).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
  })

  it('is a harness error when an early solve is slow to close it', async () => {
    const { device, stack, run } = held()
    device.tapOn = async () => {
      stack.log += line('POST', '/captcha/AAA', 200)
      return await device.waitForAnimationToEnd({})
    }
    const error: unknown = await run().catch((error: unknown) => error)
    expect(error).toBeInstanceOf(HarnessError)
    expect(String(error)).toContain(EARLY)
  })

  it("is the app's failure when the challenge closes unsolved under a rig's error", async () => {
    const { end, run } = held()
    await expect(
      run(async () => {
        end()
        throw new HarnessError('no bounds')
      })
    ).rejects.toEqual(
      new CheckpointFailure(
        'The held hcaptcha challenge closed unsolved: no bounds'
      )
    )
  })

  it("keeps the rig's own error, and says so, when the screen cannot be read", async () => {
    const { device, stack, run } = held()
    const error = new HarnessError('no bounds')
    await expect(
      run(async () => {
        device.hierarchy = async () => {
          throw new Error('fetch failed')
        }
        throw error
      })
    ).rejects.toBe(error)
    expect(stack.logs).toEqual([
      'whether the held hcaptcha challenge closed unsolved is not known: the screen could not be read: fetch failed'
    ])
  })

  it('keeps an error that says nothing of the app, solved or not', async () => {
    for (const error of [
      new BlockedError('the screenshot has an unknown colour space'),
      new Error('fetch failed')
    ]) {
      const { end, run } = held()
      await expect(
        run(async () => {
          end(200)
          throw error
        })
      ).rejects.toBe(error)
    }
  })

  it("keeps the rig's own error while the challenge is open", async () => {
    const { run } = held()
    const error = new HarnessError('Saving checked.png: no space left')
    await expect(
      run(async () => {
        throw error
      })
    ).rejects.toBe(error)
  })

  it('stays the failure it was, and says so, when the log cannot be read', async () => {
    const { stack, run } = held({
      serverLog: async () => {
        throw new Error('fetch failed')
      }
    })
    await expect(
      run(async () => {
        throw missing
      })
    ).rejects.toBe(missing)
    expect(stack.logs).toEqual([
      'whether the held hcaptcha challenge was solved early is not known: the login log could not be read: fetch failed'
    ])
  })
})

describe('openChallenge', () => {
  it('launches, goes to the username scene and waits for the title', async () => {
    const device = makeFakeDevice({
      screen: [WELCOME_TEXT, SIGN_IN_TEXT, 'Create account'],
      tapMoves: { 'Create account': show(TITLE) }
    })
    await openChallenge(contextOf(device), 'phone')
    expect(device.steps().slice(-3)).toEqual([
      `tapOn ${SIGN_IN_TEXT}`,
      'tapOn Create account',
      `assertVisible ${TITLE}`
    ])
  })
})

describe('signUpPastWidget', () => {
  it("never takes an earlier challenge's answer for its own", async () => {
    const device = makeFakeDevice({
      screen: ['undefined.clearIcon', 'undefined.textInput'],
      elements: [iosPage()],
      tapMoves: {
        'undefined.textInput': show(TITLE, CHALLENGE_TITLE),
        // Where the page draws reCAPTCHA's checkbox:
        '73, 272': () => {
          stack.log += line('POST', '/captcha/BBB', 503)
        }
      }
    })
    const stack = makeStack({}, {}, device)
    // An earlier scenario's, on the lane's one stack:
    stack.log =
      line('GET', '/captcha/AAA', 200) + line('POST', '/captcha/AAA', 200)
    await expect(
      signUpPastWidget(stack.ctx, 'recaptcha', {
        username: 'bob',
        password: 'the-password',
        pin: '3690'
      })
    ).rejects.toEqual(
      new BlockedError('recaptcha did not verify for the stack: 503')
    )
  })

  it('solves the challenge the username raises, then makes the account', async () => {
    const taps = {
      '^Create$': hide('^Create$'),
      'undefined.textInput': show(TITLE, CHALLENGE_TITLE),
      '72, 271': (screen: string[]) => {
        hide(TITLE, CHALLENGE_TITLE)(screen)
        show('Username available')(screen)
        stack.log += line('POST', '/captcha/AAA', 200)
      }
    }
    const device = makeFakeDevice({
      screen: [
        'undefined.clearIcon',
        'undefined.textInput',
        ...TERMS,
        '^Next$',
        'Set Password',
        '^Confirm$',
        '^Create$',
        'Your PIN is a 4 digit code',
        'Choose Wallets to Add',
        'nextButton',
        'Buy Crypto'
      ],
      elements: [
        iosPage([
          {
            id: 'recaptcha-anchor',
            bounds: { x: 57, y: 256, width: 29, height: 30 }
          }
        ])
      ],
      tapMoves: taps
    })
    const stack = makeStack({}, {}, device)
    await signUpPastWidget(
      stack.ctx,
      'recaptcha',
      { username: 'bob', password: 'the-password', pin: '3690' },
      'phone'
    )
    const steps = device.steps()
    expect(steps.slice(0, 13)).toEqual([
      'tapOn undefined.clearIcon',
      'hierarchy',
      'tapOn undefined.textInput',
      'inputText bob',
      'hierarchy',
      `assertVisible ${TITLE}`,
      `assertVisible ${widgetText('recaptcha')}`,
      'hierarchy',
      'tapOn 72, 271',
      `assertNotVisible ${TITLE}`,
      'assertVisible Username available',
      'hierarchy',
      'tapOn ^Next$'
    ])
    expect(steps).toContain('tapOn ^Create$')
    expect(steps[steps.length - 1]).toBe('assertVisible Buy Crypto')
  })
})

/**
 * Makes a phone's first `assertNotVisible` answer that the element is there,
 * whatever the screen shows by then, as an Android phone's sometimes does.
 */
function answerStaleOnce(device: FakeDevice): void {
  const ask = device.assertNotVisible.bind(device)
  let asked = 0
  device.assertNotVisible = async (...args) => {
    if (++asked > 1) return await ask(...args)
    throw commandFailure('found by the first wait')
  }
}

describe('waitGone', () => {
  it('asks once for an element that is gone', async () => {
    const device = makeFakeDevice()
    const logs: string[] = []
    await waitGone(contextOf(device, logs), { text: TITLE }, 'phone')
    expect(device.log).toEqual([
      {
        command: 'assertNotVisible',
        params: { text: TITLE, timeout: ELEMENT_TIMEOUT_MS }
      }
    ])
    expect(logs).toEqual([])
  })

  it('gets past a stale answer, and says so', async () => {
    const device = makeFakeDevice()
    answerStaleOnce(device)
    const logs: string[] = []
    await waitGone(contextOf(device, logs), { text: TITLE })
    expect(device.log).toEqual([
      {
        command: 'assertNotVisible',
        params: { text: TITLE, timeout: ASK_AGAIN_MS }
      }
    ])
    expect(logs).toEqual([
      'an element had gone, though the wait for it ran out: asked again'
    ])
  })

  it("fails with the wait's own error when the element stays", async () => {
    const device = makeFakeDevice({ screen: [TITLE] })
    answerStaleOnce(device)
    const logs: string[] = []
    const waiting = waitGone(contextOf(device, logs), { text: TITLE })
    await expect(waiting).rejects.toThrow('found by the first wait')
    expect(device.steps()).toEqual([`assertNotVisible ${TITLE}`])
    expect(logs).toEqual([])
  })

  it('does not ask again after any other error', async () => {
    const device = makeFakeDevice({ faults: { assertNotVisible: 'TIMEOUT' } })
    await expect(
      waitGone(contextOf(device), { text: TITLE })
    ).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(device.steps()).toEqual([`assertNotVisible ${TITLE}`])
  })

  it('throws the error of a second question that never ran', async () => {
    const device = makeFakeDevice({ faults: { assertNotVisible: 'TIMEOUT' } })
    answerStaleOnce(device)
    await expect(
      waitGone(contextOf(device), { text: TITLE })
    ).rejects.toMatchObject({ code: 'TIMEOUT' })
  })
})

describe('closeChallenge', () => {
  const bounds = { x: 20, y: 160, width: 200, height: 30 }

  it('passes when the modal closed but the wait saw it to the end', async () => {
    const device = makeFakeDevice({
      screen: [CHALLENGE_TITLE],
      boundsOf: { [CHALLENGE_TITLE]: bounds },
      tapMoves: { '120, 80': hide(CHALLENGE_TITLE) }
    })
    answerStaleOnce(device)
    await closeChallenge(contextOf(device), 'phone')
    expect(device.steps()).toContain(`assertNotVisible ${TITLE}`)
  })

  it('fails when the modal really stays open', async () => {
    // The fake matches whole texts, so the title is there as a step finds it:
    const device = makeFakeDevice({
      screen: [CHALLENGE_TITLE, TITLE],
      boundsOf: { [CHALLENGE_TITLE]: bounds }
    })
    await expect(closeChallenge(contextOf(device))).rejects.toMatchObject({
      code: 'COMMAND_FAILED'
    })
    expect(device.steps().slice(-2)).toEqual([
      `assertNotVisible ${TITLE}`,
      `assertNotVisible ${TITLE}`
    ])
  })

  it('taps halfway above the title and waits for it to go', async () => {
    const device = makeFakeDevice({
      screen: [CHALLENGE_TITLE],
      boundsOf: { [CHALLENGE_TITLE]: bounds },
      tapMoves: { '120, 80': hide(CHALLENGE_TITLE) }
    })
    await closeChallenge(contextOf(device), 'phone')
    expect(device.steps()).toEqual([
      'hierarchy',
      'tapOn 120, 80',
      `assertNotVisible ${TITLE}`
    ])
  })

  it.each([
    ['no bounds', undefined],
    ['an empty box', { x: 20, y: 160, width: 0, height: 0 }]
  ])('is a harness error when the title has %s', async (_, box) => {
    const device = makeFakeDevice({
      elements: [{ text: CHALLENGE_TITLE, bounds: box }]
    })
    await expect(closeChallenge(contextOf(device))).rejects.toEqual(
      new HarnessError('The hierarchy gives no bounds for the challenge title')
    )
    expect(device.steps()).toEqual(['hierarchy'])
  })

  it("is the app's failure when the title is not there", async () => {
    const device = makeFakeDevice({ screen: ['Choose Username'] })
    await expect(closeChallenge(contextOf(device))).rejects.toEqual(
      new CheckpointFailure('The challenge is not on screen')
    )
    expect(device.steps()).toEqual(['hierarchy'])
  })
})

describe('challengeLog', () => {
  it('groups by challenge, and passes over everything else', async () => {
    const stack = makeStack()
    stack.log = line('GET', '/captcha/OLD', 200)
    const since = stack.log.length
    stack.log +=
      line('POST', '/api/v2/captcha/create', 201) +
      line('GET', '/captcha/AAA', 200) +
      line('GET', '/captcha/BBB', 200) +
      '  + 3ms: Creating challenge CCC\n' +
      line('POST', '/captcha/AAA', 200) +
      line('GET', '/captcha/AAA/success', 200) +
      line('GET', '/captcha/BBB', 403) +
      line('POST', '/captcha/BBB', 400)
    const challenges = await challengeLog(stack.ctx, since)
    expect(challenges).toEqual([
      { loads: 1, refusals: [], answers: [200] },
      { loads: 1, refusals: [403], answers: [400] }
    ])
    expect(JSON.stringify(challenges)).not.toContain(ADDRESS)
  })

  it('counts one load of a solved page that an Android phone asks for again', async () => {
    const stack = makeStack()
    stack.log =
      line('GET', '/captcha/AAA', 200) +
      line('POST', '/captcha/AAA', 200) +
      line('GET', '/captcha/AAA', 403)
    expect(await challengeLog(stack.ctx, 0)).toEqual([
      { loads: 1, refusals: [403], answers: [200] }
    ])
  })
})

describe('requireUnanswered', () => {
  it('passes when nothing answered the newest challenge', async () => {
    const stack = makeStack()
    stack.log =
      line('GET', '/captcha/AAA', 200) +
      line('POST', '/captcha/AAA', 200) +
      line('GET', '/captcha/BBB', 200)
    await requireUnanswered(stack.ctx, 0)
    expect(stack.logs).toEqual([
      'challenges: [{"loads":1,"refusals":[],"answers":[200]},{"loads":1,"refusals":[],"answers":[]}]'
    ])
  })

  it.each([
    ['no page', '', 'The app loaded no challenge page'],
    [
      'a page the server refused',
      line('GET', '/captcha/AAA', 404),
      'The app loaded no challenge page; the login server refused a page with 404'
    ],
    [
      'an answer',
      line('GET', '/captcha/AAA', 200) + line('POST', '/captcha/AAA', 400),
      'The login server got an answer to the open challenge: 400'
    ]
  ])('fails on %s', async (_, log, message) => {
    const stack = makeStack()
    stack.log = log
    await expect(requireUnanswered(stack.ctx, 0)).rejects.toEqual(
      new CheckpointFailure(message)
    )
  })
})

describe('requireVerified and waitForSolved', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('waits for a 200', async () => {
    const stack = makeStack()
    stack.log = line('GET', '/captcha/AAA', 200)
    setTimeout(() => {
      stack.log += line('POST', '/captcha/AAA', 200)
    }, 5000)
    const started = Date.now()
    await settle(requireVerified(stack.ctx, 'hcaptcha', 0))
    expect(Date.now() - started).toBeGreaterThanOrEqual(5000)
  })

  it('blocks on a provider that did not answer the stack', async () => {
    const stack = makeStack()
    stack.log = line('POST', '/captcha/AAA', 503)
    const blocked = settle(requireVerified(stack.ctx, 'recaptcha', 0))
    await expect(blocked).rejects.toBeInstanceOf(BlockedError)
    await expect(blocked).rejects.toThrow(
      'recaptcha did not verify for the stack: 503'
    )
  })

  it.each([400, 404])('fails on %d', async status => {
    const stack = makeStack()
    stack.log = line('POST', '/captcha/AAA', status)
    const failed = settle(requireVerified(stack.ctx, 'hcaptcha', 0))
    await expect(failed).rejects.toBeInstanceOf(CheckpointFailure)
    await expect(failed).rejects.toThrow(
      `The login server answered the hcaptcha challenge with ${status}`
    )
  })

  it('fails when no answer comes, without quoting the log', async () => {
    const stack = makeStack()
    stack.log = line('GET', '/captcha/AAA', 200)
    const failed = settle(requireVerified(stack.ctx, 'altcha', 0))
    await expect(failed).rejects.toBeInstanceOf(CheckpointFailure)
    await expect(failed).rejects.toThrow(
      /^No answer to the altcha challenge within 58 s: the app loaded 1 challenge pages$/
    )
  })

  it('names the pages the server refused when no answer comes', async () => {
    const stack = makeStack()
    stack.log =
      line('GET', '/captcha/AAA', 404) + line('GET', '/captcha/BBB', 503)
    await expect(
      settle(requireVerified(stack.ctx, 'altcha', 0))
    ).rejects.toThrow(
      /: the app loaded 0 challenge pages; the login server refused a page with 404,503$/
    )
  })

  it('is solved once the title has gone too', async () => {
    const device = makeFakeDevice()
    const stack = makeStack({}, {}, device)
    stack.log = line('POST', '/captcha/AAA', 200)
    await settle(waitForSolved(stack.ctx, 'altcha', 0, 'phone'))
    expect(device.steps()).toEqual([`assertNotVisible ${TITLE}`])
  })

  it('is solved when the wait saw a title that had gone', async () => {
    const device = makeFakeDevice()
    answerStaleOnce(device)
    const stack = makeStack({}, {}, device)
    stack.log = line('POST', '/captcha/AAA', 200)
    await settle(waitForSolved(stack.ctx, 'altcha', 0))
    expect(device.steps()).toEqual([`assertNotVisible ${TITLE}`])
  })

  it('fails when the title stays', async () => {
    const device = makeFakeDevice({ screen: [TITLE] })
    const stack = makeStack({}, {}, device)
    stack.log = line('POST', '/captcha/AAA', 200)
    await expect(
      settle(waitForSolved(stack.ctx, 'altcha', 0))
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
  })
})

describe('openSignUp', () => {
  it('goes by the password sign-in, and waits for no scene text', async () => {
    const device = makeFakeDevice({
      screen: [SIGN_IN_TEXT],
      tapMoves: { [SIGN_IN_TEXT]: show('Create account') }
    })
    await openSignUp(contextOf(device), 'phone')
    expect(device.steps()).toEqual([
      `tapOn ${SIGN_IN_TEXT}`,
      'tapOn Create account'
    ])
  })
})

describe('finishSignUp', () => {
  const INPUT = 'undefined.textInput'
  const PASSWORD_STEPS = [
    // The username scene has left, so the field is the password's:
    'assertVisible Set Password',
    'waitForAnimationToEnd',
    `tapOn ${INPUT}`,
    'inputText the-password',
    'pressKey Enter',
    'waitForAnimationToEnd',
    'inputText the-password',
    'pressKey Enter'
  ]
  const LAST_STEPS = [
    ...TERMS.map(term => `tapOn ${term}`),
    'tapOn ^Confirm$',
    'assertVisible ^Create$',
    'waitForAnimationToEnd',
    'tapOn ^Create$',
    'assertNotVisible ^Create$'
  ]
  const phone = (): FakeDevice =>
    makeFakeDevice({
      screen: [
        'Set Password',
        INPUT,
        ...TERMS,
        '^Confirm$',
        '^Create$',
        '^Next$',
        'Your PIN is a 4 digit code'
      ],
      tapMoves: { '^Create$': hide('^Create$') }
    })

  it('sets the password, agrees to the terms and creates', async () => {
    const device = phone()
    await finishSignUp(contextOf(device), { password: 'the-password' }, 'phone')
    expect(device.steps()).toEqual([...PASSWORD_STEPS, ...LAST_STEPS])
  })

  it('sets a PIN between the two for a new account', async () => {
    const device = phone()
    await finishSignUp(contextOf(device), {
      password: 'the-password',
      pin: '3690'
    })
    expect(device.steps()).toEqual([
      ...PASSWORD_STEPS,
      'assertVisible Your PIN is a 4 digit code',
      'waitForAnimationToEnd',
      'inputText 3',
      'inputText 6',
      'inputText 9',
      'inputText 0',
      'assertNotVisible ^1$',
      'waitForAnimationToEnd',
      'tapOn ^Next$',
      ...LAST_STEPS
    ])
  })
})

describe('landOnHome', () => {
  it('puts away the sheet over the wallets, then what covers Home', async () => {
    const device = makeFakeDevice({
      screen: ['Choose Wallets to Add', 'Cancel'],
      tapMoves: {
        Cancel: show('nextButton'),
        nextButton: show('Buy Crypto')
      }
    })
    await landOnHome(contextOf(device), 'phone')
    expect(device.steps()).toEqual([
      'assertVisible Choose Wallets to Add',
      'tapOn Cancel',
      'waitForAnimationToEnd',
      'tapOn nextButton',
      'tapOn Not Now',
      'assertVisible Buy Crypto'
    ])
  })
})

describe('typeUsername', () => {
  const FIELD = ['undefined.clearIcon', 'undefined.textInput']
  const TRY = [
    'tapOn undefined.clearIcon',
    'hierarchy',
    'tapOn undefined.textInput',
    'inputText bob'
  ]

  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  /** Its steps, without the reads: a wait's count of them says nothing. */
  const acts = (device: FakeDevice): string[] =>
    device.steps().filter(step => step !== 'hierarchy')

  const type = async (
    device: FakeDevice,
    logs: string[] = []
  ): Promise<void> => {
    await settle(typeUsername(contextOf(device, logs), 'bob', 'phone'))
  }

  it('returns once the field holds the name, before any challenge', async () => {
    const device = makeFakeDevice({ screen: FIELD })
    const logs: string[] = []
    await type(device, logs)
    expect(device.steps()).toEqual([...TRY, 'hierarchy'])
    expect(logs).toEqual([])
  })

  it.each([
    ['lost whole', () => '', 'the field is empty'],
    [
      'cut short',
      () => 'bo',
      'the field holds 2 characters that are not the 3 of the name'
    ]
  ])('empties the field and types again a name %s', async (_, lose, says) => {
    const device = makeFakeDevice({ screen: FIELD, landed: [lose] })
    const logs: string[] = []
    await type(device, logs)
    expect(acts(device)).toEqual(
      [...TRY, ...TRY].filter(step => step !== 'hierarchy')
    )
    expect(logs).toEqual([
      `username, try 1 of ${USERNAME_TRIES}: after the name was typed ${says}`
    ])
    const field = (await device.hierarchy()).children?.find(
      ({ id }) => id === 'undefined.textInput'
    )
    expect(field?.text).toBe('bob')
  })

  it('waits for text that comes late, and does not type it twice', async () => {
    const device = makeFakeDevice({ screen: FIELD })
    const read = device.hierarchy.bind(device)
    let stale = 0
    device.hierarchy = async () => {
      const tree = await read()
      const field = tree.children?.find(({ id }) => id === FIELD[1])
      if (field?.text === 'bob' && ++stale < 5) field.text = 'b'
      return tree
    }
    await type(device)
    expect(device.inputs).toHaveLength(1)
  })

  it('types nothing after text that a lost tap left', async () => {
    const device = makeFakeDevice({
      screen: FIELD,
      // The first try loses part of the name, and the second its clear:
      landed: [() => 'bo']
    })
    const tap = device.tapOn.bind(device) as (
      params: unknown
    ) => ReturnType<FakeDevice['tapOn']>
    let clears = 0
    device.tapOn = async (params: unknown) => {
      const lost = (params as { id?: string }).id === FIELD[0] && ++clears === 2
      return await tap(lost ? { point: '1, 1' } : params)
    }
    const logs: string[] = []
    await type(device, logs)
    expect(device.inputs).toHaveLength(2)
    expect(clears).toBe(3)
    expect(logs[1]).toBe(
      `username, try 2 of ${USERNAME_TRIES}: after a tap on its clear button the field holds 2 characters that are not the 3 of the name`
    )
  })

  it('gives up on a field that never empties, having typed nothing', async () => {
    const device = makeFakeDevice({ screen: FIELD, lostClears: 9 })
    await device.tapOn({ id: FIELD[1] })
    await device.inputText({ text: 'ann' })
    await expect(type(device)).rejects.toEqual(
      new CheckpointFailure(
        `The username field did not take the name in ${USERNAME_TRIES} tries: after a tap on its clear button the field holds 3 characters that are not the 3 of the name`
      )
    )
    expect(device.inputs).toHaveLength(1)
  })

  it('gives up on a phone that loses the name every time', async () => {
    const lose = (): string => ''
    const device = makeFakeDevice({ screen: FIELD, landed: [lose, lose, lose] })
    await expect(type(device)).rejects.toEqual(
      new CheckpointFailure(
        `The username field did not take the name in ${USERNAME_TRIES} tries: after the name was typed the field is empty`
      )
    )
    expect(device.inputs).toHaveLength(USERNAME_TRIES)
  })

  /**
   * A phone on which every typed name raises a challenge, and whose first
   * `lost` names lose their last letter. A tap above the title closes it.
   */
  const challenged = (lost: number): FakeDevice => {
    const landed = Array.from({ length: lost }, () => () => 'bo')
    const device = makeFakeDevice({
      screen: FIELD,
      boundsOf: {
        [CHALLENGE_TITLE]: { x: 20, y: 160, width: 200, height: 30 }
      },
      tapMoves: { '120, 80': hide(CHALLENGE_TITLE) },
      landed
    })
    const inputText = device.inputText.bind(device)
    device.inputText = async (...args) => {
      const done = await inputText(...args)
      device.screen.push(CHALLENGE_TITLE)
      return done
    }
    return device
  }
  const CLOSE = ['tapOn 120, 80', `assertNotVisible ${TITLE}`]

  it('closes a challenge that covers a wrong name, and types again', async () => {
    const device = challenged(1)
    const logs: string[] = []
    await type(device, logs)
    const typed = TRY.filter(step => step !== 'hierarchy')
    expect(acts(device)).toEqual([...typed, ...CLOSE, ...typed])
    // The right name's own challenge is left for the scenario:
    expect(device.screen).toContain(CHALLENGE_TITLE)
    expect(logs).toEqual([
      `username, try 1 of ${USERNAME_TRIES}: after the name was typed the field holds 2 characters that are not the 3 of the name`,
      'closing the challenge that the wrong name raised'
    ])
  })

  it('fails after its last try under a challenge, as it does without one', async () => {
    const device = challenged(USERNAME_TRIES)
    await expect(type(device)).rejects.toEqual(
      new CheckpointFailure(
        `The username field did not take the name in ${USERNAME_TRIES} tries: after the name was typed the field holds 2 characters that are not the 3 of the name`
      )
    )
    expect(device.inputs).toHaveLength(USERNAME_TRIES)
    expect(acts(device).filter(step => step === CLOSE[0])).toHaveLength(
      USERNAME_TRIES - 1
    )
  })

  it('types nothing when the screen lists no username field', async () => {
    const device = makeFakeDevice({ screen: ['undefined.clearIcon'] })
    await expect(type(device)).rejects.toEqual(
      new CheckpointFailure('The username field is not on screen')
    )
    expect(device.inputs).toEqual([])
  })

  it("is the app's failure when the app is gone once the name is typed", async () => {
    const device = makeFakeDevice({ screen: FIELD })
    const inputText = device.inputText.bind(device)
    device.inputText = async (...args) => {
      const done = await inputText(...args)
      hide(...FIELD)(device.screen)
      return done
    }
    await expect(type(device)).rejects.toEqual(
      new CheckpointFailure('The username field is not on screen')
    )
    expect(device.inputs).toHaveLength(1)
  })

  // The field as each phone listed it, under a challenge:
  it.each<[string, HierarchyNode]>([
    [
      'an iPhone',
      {
        type: 'TextField',
        id: 'undefined.textInput',
        bounds: { x: 33, y: 266, width: 307, height: 23 }
      }
    ],
    [
      'an Android phone',
      {
        type: 'EditText',
        id: 'undefined.textInput',
        focused: true,
        bounds: { x: 125, y: 902, width: 1139, height: 85 }
      }
    ]
  ])('reads the field of %s, empty and filled', async (_, node) => {
    const device = makeFakeDevice({ screen: FIELD.slice(0, 1) })
    device.hierarchy = async () => {
      const text = device.inputs.map(input => input.text).join('')
      return {
        children: [
          { children: [text === '' ? node : { ...node, text }] },
          { text: CHALLENGE_TITLE }
        ]
      }
    }
    device.tapOn = async () => await device.waitForAnimationToEnd({})
    await type(device)
    expect(device.inputs).toHaveLength(1)
  })
})

describe('acceptUsername', () => {
  it('never taps Next on a name that changed after it was typed', async () => {
    jest.useFakeTimers()
    try {
      const device = makeFakeDevice({
        screen: ['undefined.textInput', 'Username available', '^Next$']
      })
      await device.tapOn({ id: 'undefined.textInput' })
      await device.inputText({ text: 'bobbob' })
      await expect(
        settle(acceptUsername(contextOf(device), 'bob', 'phone'))
      ).rejects.toEqual(
        new CheckpointFailure(
          'The username changed before Next: the field holds 6 characters that are not the 3 of the name'
        )
      )
      expect(device.steps()).not.toContain('tapOn ^Next$')
    } finally {
      jest.useRealTimers()
    }
  })
})
