import { describe, expect, it } from '@jest/globals'

import { edgeLoginLinkOf } from '../core/appLinks'
import { ASK_AGAIN_MS, ASKED_AGAIN } from '../core/assertGone'
import { ELEMENT_TIMEOUT_MS, type HierarchyNode } from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { inTurn, makeFakeClock } from '../test/fakeClock'
import { contextOf } from '../test/fakeContext'
import {
  afterTap,
  commandFailure,
  type FakeDevice,
  makeFakeDevice
} from '../test/fakeDevice'
import { PHONE_SYNC_MS } from './edgeCli'
import {
  acceptScamWarning,
  CHOOSER_SWIPES,
  CHOOSER_WAIT_MS,
  declineGetCrypto,
  DROPDOWN_CLOSE_TAPS,
  LINK_POLL_MS,
  openAppLink,
  SCAM_WARNING,
  settleWalletConnect,
  WC_SETTLE_MS
} from './links'

const LINK = edgeLoginLinkOf('lobby1')
const LANDING = 'Warning!'

/** The phone's screen, in the units of its hierarchy's bounds. */
const SCREEN = { x: 0, y: 0, width: 1080, height: 2400 }

/** A row of Android's chooser, its label's centre `y` down the screen. */
const row = (text: string, y = 1200): HierarchyNode => ({
  text,
  id: 'android:id/text1',
  bounds: { x: 200, y: y - 50, width: 600, height: 100 }
})

/**
 * A device on `SCREEN` whose hierarchy answers each of `screens` in turn,
 * then the last: a text, or a node such as a chooser `row`. `tapFailures`
 * as `makeFakeDevice` takes them.
 */
function deviceShowing(
  screens: Array<Array<string | HierarchyNode>>,
  extra: string[] = [],
  tapFailures?: Record<string, number>
): FakeDevice {
  const device = makeFakeDevice({ screen: extra, bounds: SCREEN, tapFailures })
  const next = inTurn(screens)
  device.hierarchy = async () => {
    device.log.push({ command: 'hierarchy' })
    const tree: HierarchyNode = {
      children: next().map(item =>
        typeof item === 'string' ? { text: item } : item
      )
    }
    return tree
  }
  return device
}

const count = (device: FakeDevice, command: string): number =>
  device.steps().filter(step => step.split(' ')[0] === command).length

describe('openAppLink on Android', () => {
  it('stops at the landing on the first look, tapping nothing', async () => {
    const device = deviceShowing([[LANDING]])
    const { clock, sleeps } = makeFakeClock()
    const opened = clock.now()
    expect(
      await openAppLink(
        makeDeviceContext(device),
        LINK,
        LANDING,
        'phone',
        clock
      )
    ).toBe(opened)
    expect(device.steps()).toEqual([`openLink ${LINK}`, 'hierarchy'])
    expect(sleeps).toEqual([])
  })

  it('stops at the landing on the second look', async () => {
    const device = deviceShowing([[], [`${LANDING} more`]])
    const { clock, sleeps } = makeFakeClock()
    await openAppLink(makeDeviceContext(device), LINK, LANDING, 'phone', clock)
    expect(count(device, 'hierarchy')).toBe(2)
    expect(sleeps).toEqual([LINK_POLL_MS])
    expect(count(device, 'tapOn')).toBe(0)
  })

  it('returns without failing at its deadline when neither shows', async () => {
    const device = deviceShowing([['Assets']])
    const { clock, sleeps } = makeFakeClock()
    await openAppLink(makeDeviceContext(device), LINK, LANDING, 'phone', clock)
    expect(count(device, 'hierarchy')).toBe(CHOOSER_WAIT_MS / LINK_POLL_MS + 1)
    expect(sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(CHOOSER_WAIT_MS)
    expect(count(device, 'tapOn')).toBe(0)
  })

  it('runs to its deadline with no landing, whatever shows', async () => {
    const device = deviceShowing([['Assets', 'Link Wallet']])
    const { clock, sleeps } = makeFakeClock()
    await openAppLink(
      makeDeviceContext(device),
      LINK,
      undefined,
      'phone',
      clock
    )
    expect(count(device, 'hierarchy')).toBe(CHOOSER_WAIT_MS / LINK_POLL_MS + 1)
    expect(sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(CHOOSER_WAIT_MS)
  })

  it('taps Just once on a chooser that names the app', async () => {
    const device = deviceShowing(
      [['Open with Edge Develop', 'Just once', 'Always']],
      ['Just once']
    )
    const { clock } = makeFakeClock()
    await openAppLink(makeDeviceContext(device), LINK, LANDING, 'phone', clock)
    expect(device.steps()).toEqual([
      `openLink ${LINK}`,
      'hierarchy',
      'tapOn Just once'
    ])
  })

  it("taps the app's own row by its whole name, then Just once", async () => {
    const device = deviceShowing([
      [
        'Open with',
        row('Edge', 900),
        row('Edge Develop', 1000),
        row('Bitcoin Wallet', 1100)
      ]
    ])
    const { clock } = makeFakeClock()
    await openAppLink(makeDeviceContext(device), LINK, LANDING, 'phone', clock)
    expect(device.steps()).toEqual([
      `openLink ${LINK}`,
      'hierarchy',
      'screenSize',
      'tapOn 500, 1000',
      'tapOn Just once'
    ])
    // Just once is asked for only when Android shows it:
    expect(device.log[4].params).toMatchObject({ optional: true })
  })

  it('picks the app on a chooser that names another app', async () => {
    const device = deviceShowing([
      ['Open with Bitcoin Wallet', row('Edge Develop')]
    ])
    const { clock } = makeFakeClock()
    await openAppLink(makeDeviceContext(device), LINK, LANDING, 'phone', clock)
    expect(device.steps()).toContain('tapOn 500, 1200')
  })

  it('finds a chooser that comes late, before the landing', async () => {
    const device = deviceShowing(
      [[], [], [], ['Open with Edge Develop', 'Just once']],
      ['Just once']
    )
    const { clock, sleeps } = makeFakeClock()
    const opened = clock.now()
    // The time the app was handed the link, once the chooser was answered:
    expect(
      await openAppLink(
        makeDeviceContext(device),
        LINK,
        LANDING,
        'phone',
        clock
      )
    ).toBe(opened + 3 * LINK_POLL_MS)
    expect(sleeps).toEqual([LINK_POLL_MS, LINK_POLL_MS, LINK_POLL_MS])
    expect(device.steps().slice(-1)).toEqual(['tapOn Just once'])
  })

  it('gives the app its whole wait after a chooser when there is no landing', async () => {
    // The chooser's screen can still show at the next look:
    const device = deviceShowing(
      [[], ['Open with Edge Develop', 'Just once'], ['Assets']],
      ['Just once']
    )
    const { clock, sleeps } = makeFakeClock()
    const opened = clock.now()
    expect(
      await openAppLink(
        makeDeviceContext(device),
        LINK,
        undefined,
        'phone',
        clock
      )
    ).toBe(opened + LINK_POLL_MS)
    expect(count(device, 'tapOn')).toBe(1)
    expect(sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(
      LINK_POLL_MS + CHOOSER_WAIT_MS
    )
  })

  it("swipes the chooser up until the app's row shows", async () => {
    const device = deviceShowing([
      ['Open with', row('Edge'), row('Bitcoin Wallet')],
      ['Open with', row('Bitcoin Wallet'), row('Mail')],
      ['Open with', row('Mail'), row('Edge Develop', 1400)]
    ])
    const { clock } = makeFakeClock()
    await openAppLink(makeDeviceContext(device), LINK, LANDING, 'phone', clock)
    expect(device.steps()).toEqual([
      `openLink ${LINK}`,
      'hierarchy',
      'screenSize',
      'swipe',
      'hierarchy',
      'swipe',
      'hierarchy',
      'tapOn 500, 1400',
      'tapOn Just once'
    ])
  })

  it('swipes up a row the hierarchy lists below the screen', async () => {
    const device = deviceShowing([
      ['Open with', row('Edge', 2200), row('Edge Develop', 2500)],
      ['Open with', row('Edge', 1100), row('Edge Develop', 1400)]
    ])
    const { clock } = makeFakeClock()
    await openAppLink(makeDeviceContext(device), LINK, LANDING, 'phone', clock)
    expect(count(device, 'swipe')).toBe(1)
    expect(device.steps().slice(-2)).toEqual([
      'tapOn 500, 1400',
      'tapOn Just once'
    ])
  })

  it("taps the chooser's row, not a label of the same name outside it", async () => {
    // A launcher label of the same name shows beside the list's own row:
    const device = deviceShowing([
      [
        'Open with',
        {
          text: 'Edge Develop',
          id: 'android:id/text1',
          bounds: { x: 100, y: 300, width: 200, height: 100 }
        },
        {
          id: 'android:id/resolver_list',
          children: [row('Mail', 1000), row('Edge Develop', 1600)]
        }
      ]
    ])
    const { clock } = makeFakeClock()
    await openAppLink(makeDeviceContext(device), LINK, LANDING, 'phone', clock)
    expect(count(device, 'swipe')).toBe(0)
    expect(device.steps().slice(-2)).toEqual([
      'tapOn 500, 1600',
      'tapOn Just once'
    ])
  })

  it("does not take a text outside the chooser's rows for the row", async () => {
    // A launcher label of the same name, not a row of the chooser's list:
    const device = deviceShowing([
      [
        'Open with',
        'Edge Develop',
        { id: 'android:id/resolver_list', children: [row('Mail')] }
      ]
    ])
    const { clock } = makeFakeClock()
    await expect(
      openAppLink(makeDeviceContext(device), LINK, LANDING, 'phone', clock)
    ).rejects.toThrow(HarnessError)
    expect(count(device, 'swipe')).toBe(CHOOSER_SWIPES)
  })

  it("fails as the harness, naming the chooser, when the app's row never shows", async () => {
    const device = deviceShowing([
      ['Open with', row('Edge'), row('Bitcoin Wallet')]
    ])
    const { clock } = makeFakeClock()
    const error = await openAppLink(
      makeDeviceContext(device),
      LINK,
      LANDING,
      'phone',
      clock
    ).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(HarnessError)
    expect(error).toEqual(
      new HarnessError(
        `Android's "Open with" chooser shows no "Edge Develop" row on the screen after ${CHOOSER_SWIPES} swipes, showing: Open with | Edge | Bitcoin Wallet`
      )
    )
    expect(count(device, 'swipe')).toBe(CHOOSER_SWIPES)
    expect(count(device, 'tapOn')).toBe(0)
  })

  it("fails as the harness when the app's row cannot be tapped", async () => {
    // Listed in the hierarchy, but the tap at its centre fails:
    const device = deviceShowing([['Open with', row('Edge Develop')]], [], {
      '500, 1200': 1
    })
    const { clock } = makeFakeClock()
    const error = await openAppLink(
      makeDeviceContext(device),
      LINK,
      LANDING,
      'phone',
      clock
    ).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(HarnessError)
    expect(error).toEqual(
      new HarnessError(
        `Android's "Open with" chooser lists "Edge Develop", but its row could not be tapped, showing: Open with | Edge Develop`
      )
    )
  })

  it('fails as the harness when a chooser naming the app has no Just once', async () => {
    const device = deviceShowing([['Open with Edge Develop', 'Always']])
    const { clock } = makeFakeClock()
    const error = await openAppLink(
      makeDeviceContext(device),
      LINK,
      LANDING,
      'phone',
      clock
    ).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(HarnessError)
    expect(error).toEqual(
      new HarnessError(
        `Android's "Open with Edge Develop" chooser has no "Just once" to tap, showing: Open with Edge Develop | Always`
      )
    )
  })
})

describe('openAppLink on an iPhone', () => {
  it('never looks for a chooser when the link has a landing', async () => {
    const device = deviceShowing([['Open with', 'Edge Develop']])
    const { clock, sleeps } = makeFakeClock()
    await openAppLink(
      makeDeviceContext(device, 'ios'),
      LINK,
      LANDING,
      'phone',
      clock
    )
    expect(device.steps()).toEqual([`openLink ${LINK}`])
    expect(sleeps).toEqual([])
  })

  it('waits to its deadline with no landing, then looks once', async () => {
    const device = deviceShowing([['Link Wallet']])
    const { clock, sleeps } = makeFakeClock()
    await openAppLink(
      makeDeviceContext(device, 'ios'),
      LINK,
      undefined,
      'phone',
      clock
    )
    expect(sleeps).toEqual([CHOOSER_WAIT_MS])
    expect(device.steps()).toEqual([`openLink ${LINK}`, 'hierarchy'])
  })

  it('looks again while its clock is short of the deadline', async () => {
    const device = deviceShowing([['Link Wallet']])
    const sleeps: number[] = []
    let time = 0
    // A first sleep that wakes 1 ms early:
    const clock = {
      now: () => time,
      sleep: async (ms: number) => {
        time += sleeps.length === 0 ? ms - 1 : ms
        sleeps.push(ms)
      }
    }
    await openAppLink(
      makeDeviceContext(device, 'ios'),
      LINK,
      undefined,
      'phone',
      clock
    )
    expect(sleeps).toEqual([CHOOSER_WAIT_MS, 1])
    expect(count(device, 'hierarchy')).toBe(2)
  })
})

describe('settleWalletConnect', () => {
  const CLOSE = 'alertDropdownClose'
  const MESSAGE = 'Alert! Connection timed out'
  const BOUNDS = { x: 300, y: 40, width: 20, height: 20 }

  interface Dropdowns {
    /** From when on the fake clock the dropdowns show. */
    showsAt?: number
    /** Their labels, all drawn at once; a close tap takes the first. */
    labels?: string[]
    /** How many close taps the phone loses before one closes a dropdown. */
    lostTaps?: number
  }

  /**
   * A phone whose error dropdowns, if any, show from `showsAt` on the fake
   * clock, each going when its close icon is tapped.
   */
  function dropdownDevice(
    clock: { now: () => number },
    { showsAt, labels = [MESSAGE], lostTaps = 0 }: Dropdowns = {}
  ): FakeDevice {
    const device = makeFakeDevice({ boundsOf: { [CLOSE]: BOUNDS } })
    const { hierarchy, tapOn, assertNotVisible } = device
    const up = [...labels]
    let lost = lostTaps
    const sync = (): void => {
      device.screen.length = 0
      if (showsAt != null && up.length > 0 && clock.now() >= showsAt)
        device.screen.push(CLOSE, ...up, 'Report Error')
    }
    device.hierarchy = async () => {
      sync()
      return await hierarchy()
    }
    device.tapOn = async (params, opts) => {
      sync()
      const result = await tapOn(params, opts)
      if (typeof params === 'object' && params.id === CLOSE) {
        if (lost > 0) --lost
        else up.shift()
      }
      sync()
      return result
    }
    device.assertNotVisible = async (params, opts) => {
      sync()
      return await assertNotVisible(params, opts)
    }
    return device
  }

  /** The steps of one close tap that the next look finds closed or not. */
  const CLOSE_STEPS = [`tapOn ${CLOSE}`, 'waitForAnimationToEnd', 'hierarchy']

  it('sleeps to its deadline, looks once and taps nothing without a dropdown', async () => {
    const { clock, sleeps } = makeFakeClock()
    const device = dropdownDevice(clock)
    const openedAt = clock.now() - 3000
    await settleWalletConnect(
      makeDeviceContext(device),
      openedAt,
      'phone',
      clock
    )
    expect(sleeps).toEqual([WC_SETTLE_MS - 3000])
    expect(device.steps()).toEqual([
      'hierarchy',
      'assertNotVisible Report Error'
    ])
  })

  it('does not sleep once its deadline has passed', async () => {
    const { clock, sleeps } = makeFakeClock()
    const device = dropdownDevice(clock)
    await settleWalletConnect(
      makeDeviceContext(device),
      clock.now() - WC_SETTLE_MS - 1,
      'phone',
      clock
    )
    expect(sleeps).toEqual([])
    expect(count(device, 'hierarchy')).toBe(1)
  })

  it('closes a dropdown that showed early', async () => {
    const { clock, sleeps } = makeFakeClock()
    const device = dropdownDevice(clock, { showsAt: 0 })
    const logs: string[] = []
    await settleWalletConnect(
      makeDeviceContext(device, 'android', logs),
      clock.now(),
      'phone',
      clock
    )
    expect(logs).toEqual([
      `closing the error dropdown WalletConnect left: ${MESSAGE}`
    ])
    expect(sleeps).toEqual([WC_SETTLE_MS])
    expect(device.steps()).toEqual([
      'hierarchy',
      ...CLOSE_STEPS,
      'assertNotVisible Report Error'
    ])
  })

  it('closes a dropdown that showed late, after the sleep', async () => {
    const { clock } = makeFakeClock()
    const openedAt = clock.now()
    const device = dropdownDevice(clock, {
      showsAt: openedAt + WC_SETTLE_MS - 1
    })
    await settleWalletConnect(
      makeDeviceContext(device),
      openedAt,
      'phone',
      clock
    )
    expect(count(device, 'hierarchy')).toBe(2)
    expect(count(device, 'tapOn')).toBe(1)
  })

  it('logs that it found no message when no label starts with one', async () => {
    const { clock } = makeFakeClock()
    const device = dropdownDevice(clock, {
      showsAt: 0,
      labels: ['Connection timed out']
    })
    const logs: string[] = []
    await settleWalletConnect(
      makeDeviceContext(device, 'ios', logs),
      clock.now(),
      'phone',
      clock
    )
    expect(logs).toEqual([
      'closing the error dropdown WalletConnect left: no message found'
    ])
    expect(device.screen).toEqual([])
  })

  it("logs the message from an iPhone's joined label", async () => {
    const { clock } = makeFakeClock()
    const device = dropdownDevice(clock, {
      showsAt: 0,
      labels: ['warning, Alert! Timeout of 20000ms exceeded']
    })
    const logs: string[] = []
    await settleWalletConnect(
      makeDeviceContext(device, 'ios', logs),
      clock.now(),
      'phone',
      clock
    )
    expect(logs).toEqual([
      'closing the error dropdown WalletConnect left: Alert! Timeout of 20000ms exceeded'
    ])
  })

  it('taps the close icon again when the phone lost the tap', async () => {
    const { clock } = makeFakeClock()
    const device = dropdownDevice(clock, { showsAt: 0, lostTaps: 1 })
    const logs: string[] = []
    await settleWalletConnect(
      makeDeviceContext(device, 'android', logs),
      clock.now(),
      'phone',
      clock
    )
    expect(device.steps()).toEqual([
      'hierarchy',
      ...CLOSE_STEPS,
      ...CLOSE_STEPS,
      'assertNotVisible Report Error'
    ])
    expect(logs).toContain(
      'the dropdown is still up after a tap on its close icon'
    )
  })

  it('counts the lost taps in a row, not those that each closed one of several', async () => {
    const { clock } = makeFakeClock()
    const device = dropdownDevice(clock, {
      showsAt: 0,
      labels: [MESSAGE, MESSAGE, MESSAGE],
      lostTaps: DROPDOWN_CLOSE_TAPS - 1
    })
    await settleWalletConnect(
      makeDeviceContext(device),
      clock.now(),
      'phone',
      clock
    )
    expect(count(device, 'tapOn')).toBe(DROPDOWN_CLOSE_TAPS + 2)
    expect(device.screen).toEqual([])
  })

  it('fails, naming the message, when every close tap is lost', async () => {
    const { clock } = makeFakeClock()
    const device = dropdownDevice(clock, { showsAt: 0, lostTaps: 99 })
    const failing = settleWalletConnect(
      makeDeviceContext(device),
      clock.now(),
      'phone',
      clock
    )
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        `The error dropdown WalletConnect left is still up after ${DROPDOWN_CLOSE_TAPS} taps on its close icon: ${MESSAGE}`
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
    expect(count(device, 'tapOn')).toBe(DROPDOWN_CLOSE_TAPS)
  })

  it('fails, naming it and leaving it up, when a second error is stacked', async () => {
    const { clock } = makeFakeClock()
    const second = 'Alert! Unable to connect'
    const device = dropdownDevice(clock, {
      showsAt: 0,
      labels: [MESSAGE, second]
    })
    const failing = settleWalletConnect(
      makeDeviceContext(device),
      clock.now(),
      'phone',
      clock
    )
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        `Another error dropdown is up once the one WalletConnect left has closed: ${second}`
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
    expect(count(device, 'tapOn')).toBe(1)
    expect(device.screen).toContain(second)
  })

  it('looks again while its clock is short of the deadline', async () => {
    const device = makeFakeDevice()
    const sleeps: number[] = []
    let time = 0
    // A first sleep that wakes 1 ms early:
    const clock = {
      now: () => time,
      sleep: async (ms: number) => {
        time += sleeps.length === 0 ? ms - 1 : ms
        sleeps.push(ms)
      }
    }
    await settleWalletConnect(makeDeviceContext(device), 0, 'phone', clock)
    expect(sleeps).toEqual([WC_SETTLE_MS, 1])
    expect(count(device, 'hierarchy')).toBe(2)
  })

  it('fails, naming the screen, when an error is still up at the end', async () => {
    const { clock } = makeFakeClock()
    // An error with no close icon to tap:
    const device = makeFakeDevice({ screen: ['Report Error', 'Assets'] })
    const failing = settleWalletConnect(
      makeDeviceContext(device),
      clock.now(),
      'phone',
      clock
    )
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        "Report Error is still up after WalletConnect's pairing ended, showing: Report Error | Assets"
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
    expect(count(device, 'tapOn')).toBe(0)
  })

  it('names only the dropdown messages when the error left has one', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      screen: [MESSAGE, 'Report Error', 'Assets']
    })
    const failing = settleWalletConnect(
      makeDeviceContext(device),
      clock.now(),
      'phone',
      clock
    )
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        `Report Error is still up after WalletConnect's pairing ended, showing: ${MESSAGE}`
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
  })
})

describe('acceptScamWarning', () => {
  const AGREE = '^I understand and agree to the terms$'
  const CONFIRM = 'Confirm & Finish'

  it('agrees, then confirms, and checks the warning has gone', async () => {
    const device = makeFakeDevice({ screen: [SCAM_WARNING, AGREE] })
    afterTap(device, ({ text }, screen) => {
      // The agreement brings Confirm & Finish, which closes the warning:
      if (text === AGREE) screen.push(CONFIRM)
      if (text === CONFIRM) screen.length = 0
    })
    await acceptScamWarning(makeDeviceContext(device), 'phone')
    expect(device.steps()).toEqual([
      `assertVisible ${SCAM_WARNING}`,
      `scrollUntilVisible ${AGREE}`,
      'hierarchy',
      `tapOn ${AGREE}`,
      `scrollUntilVisible ${CONFIRM}`,
      `tapOn ${CONFIRM}`,
      `assertNotVisible ${SCAM_WARNING}`
    ])
    expect(device.log[0].params).toMatchObject({ timeout: PHONE_SYNC_MS })
  })

  it('does not untick an agreement already given', async () => {
    const device = makeFakeDevice({ screen: [SCAM_WARNING, AGREE, CONFIRM] })
    afterTap(device, ({ text }, screen) => {
      if (text === CONFIRM) screen.length = 0
    })
    await acceptScamWarning(makeDeviceContext(device), 'phone')
    expect(device.steps()).not.toContain(`tapOn ${AGREE}`)
    expect(device.steps()).toContain(`tapOn ${CONFIRM}`)
  })

  it('fails when the warning never shows', async () => {
    const device = makeFakeDevice({ screen: ['Send'] })
    const failing = acceptScamWarning(makeDeviceContext(device), 'phone')
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        `The Send scene's ${SCAM_WARNING} never showed within ${
          PHONE_SYNC_MS / 1000
        } s`
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
    expect(count(device, 'tapOn')).toBe(0)
  })

  it('fails when the warning stays up, asked twice, with the first answer', async () => {
    const device = makeFakeDevice({ screen: [SCAM_WARNING, AGREE, CONFIRM] })
    const logs: string[] = []
    await expect(
      acceptScamWarning(contextOf(device, logs), 'phone')
    ).rejects.toThrow(`${SCAM_WARNING} is visible`)
    expect(
      device.log
        .filter(({ command }) => command === 'assertNotVisible')
        .map(({ params }) => (params as any).timeout)
    ).toEqual([ELEMENT_TIMEOUT_MS, ASK_AGAIN_MS])
    expect(logs).toEqual([])
  })

  it('gets past a wait that kept finding the closed warning, and says so', async () => {
    const device = makeFakeDevice({ screen: [SCAM_WARNING, AGREE, CONFIRM] })
    afterTap(device, ({ text }, screen) => {
      if (text === CONFIRM) screen.length = 0
    })
    const ask = device.assertNotVisible.bind(device)
    let asked = 0
    device.assertNotVisible = async (...args) => {
      if (++asked > 1) return await ask(...args)
      throw commandFailure('element is visible')
    }
    const logs: string[] = []
    await acceptScamWarning(contextOf(device, logs), 'phone')
    expect(asked).toBe(2)
    expect(logs).toEqual([ASKED_AGAIN])
    expect(device.steps().filter(step => step.startsWith('tapOn'))).toEqual([
      `tapOn ${CONFIRM}`
    ])
  })

  it('asks no second time after an error that is no failed step', async () => {
    const device = makeFakeDevice({
      screen: [SCAM_WARNING, AGREE, CONFIRM],
      faults: { assertNotVisible: 'TIMEOUT' }
    })
    await expect(
      acceptScamWarning(makeDeviceContext(device), 'phone')
    ).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(count(device, 'assertNotVisible')).toBe(1)
  })
})

describe('declineGetCrypto', () => {
  const OFFER = 'Wallet Empty'
  const DECLINE = '^Not at this time$'

  it('declines the offer by its own button, and checks it has gone', async () => {
    const device = makeFakeDevice({ screen: [OFFER, DECLINE] })
    afterTap(device, ({ text }, screen) => {
      if (text === DECLINE) screen.length = 0
    })
    await declineGetCrypto(makeDeviceContext(device), 'phone')
    expect(device.steps()).toEqual([
      `tapOn ${DECLINE}`,
      `assertNotVisible ${OFFER}`
    ])
    expect(device.log[0].params).toMatchObject({ below: { text: OFFER } })
  })

  it('fails when no offer shows, or it stays up', async () => {
    const none = makeFakeDevice({ screen: ['Send'] })
    await expect(
      declineGetCrypto(makeDeviceContext(none), 'phone')
    ).rejects.toThrow()
    const stuck = makeFakeDevice({ screen: [OFFER, DECLINE] })
    await expect(
      declineGetCrypto(makeDeviceContext(stuck), 'phone')
    ).rejects.toThrow(`${OFFER} is visible`)
  })
})
