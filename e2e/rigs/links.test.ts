import { describe, expect, it } from '@jest/globals'

import { edgeLoginLinkOf } from '../core/appLinks'
import { DEVELOP_APP_ID } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import type { HierarchyNode } from '../core/device'
import { makeFakeClock } from '../test/fakeClock'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import { CHOOSER_WAIT_MS, LINK_POLL_MS, openAppLink } from './links'

const LINK = edgeLoginLinkOf('lobby1')
const LANDING = 'Warning!'

const contextOf = (
  device: FakeDevice,
  platform: 'android' | 'ios' = 'android'
): EdgeE2eContext =>
  ({
    device: () => device,
    platform: () => platform,
    app: () => DEVELOP_APP_ID
  } as unknown as EdgeE2eContext)

/** A device whose hierarchy answers each of `screens` in turn, then the last. */
function deviceShowing(screens: string[][], extra: string[] = []): FakeDevice {
  const device = makeFakeDevice({ screen: extra })
  let look = 0
  device.hierarchy = async () => {
    device.log.push({ command: 'hierarchy' })
    const texts = screens[Math.min(look++, screens.length - 1)]
    const tree: HierarchyNode = { children: texts.map(text => ({ text })) }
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
    await openAppLink(contextOf(device), LINK, LANDING, 'phone', clock)
    expect(device.steps()).toEqual([`openLink ${LINK}`, 'hierarchy'])
    expect(sleeps).toEqual([])
  })

  it('stops at the landing on the second look', async () => {
    const device = deviceShowing([[], [`${LANDING} more`]])
    const { clock, sleeps } = makeFakeClock()
    await openAppLink(contextOf(device), LINK, LANDING, 'phone', clock)
    expect(count(device, 'hierarchy')).toBe(2)
    expect(sleeps).toEqual([LINK_POLL_MS])
    expect(count(device, 'tapOn')).toBe(0)
  })

  it('returns without failing at its deadline when neither shows', async () => {
    const device = deviceShowing([['Assets']])
    const { clock, sleeps } = makeFakeClock()
    await openAppLink(contextOf(device), LINK, LANDING, 'phone', clock)
    expect(count(device, 'hierarchy')).toBe(CHOOSER_WAIT_MS / LINK_POLL_MS + 1)
    expect(sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(CHOOSER_WAIT_MS)
    expect(count(device, 'tapOn')).toBe(0)
  })

  it('runs to its deadline with no landing, whatever shows', async () => {
    const device = deviceShowing([['Assets', 'Link Wallet']])
    const { clock, sleeps } = makeFakeClock()
    await openAppLink(contextOf(device), LINK, undefined, 'phone', clock)
    expect(count(device, 'hierarchy')).toBe(CHOOSER_WAIT_MS / LINK_POLL_MS + 1)
    expect(sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(CHOOSER_WAIT_MS)
  })

  it('taps Just once on a chooser that names the app', async () => {
    const device = deviceShowing(
      [['Open with Edge Develop', 'Just once', 'Always']],
      ['Just once']
    )
    const { clock } = makeFakeClock()
    await openAppLink(contextOf(device), LINK, LANDING, 'phone', clock)
    expect(device.steps()).toEqual([
      `openLink ${LINK}`,
      'hierarchy',
      'tapOn Just once'
    ])
  })

  it("taps the app's own row by its whole name, then Just once", async () => {
    const device = deviceShowing(
      [['Open with', 'Edge', 'Edge Develop', 'Bitcoin Wallet']],
      ['^Edge Develop$']
    )
    const { clock } = makeFakeClock()
    await openAppLink(contextOf(device), LINK, LANDING, 'phone', clock)
    expect(device.steps()).toEqual([
      `openLink ${LINK}`,
      'hierarchy',
      'tapOn ^Edge Develop$',
      'tapOn Just once'
    ])
    // Just once is asked for only when Android shows it:
    expect(device.log[3].params).toMatchObject({ optional: true })
  })

  it('picks the app on a chooser that names another app', async () => {
    const device = deviceShowing(
      [['Open with Bitcoin Wallet', 'Edge Develop']],
      ['^Edge Develop$']
    )
    const { clock } = makeFakeClock()
    await openAppLink(contextOf(device), LINK, LANDING, 'phone', clock)
    expect(device.steps()).toContain('tapOn ^Edge Develop$')
  })

  it('finds a chooser that comes late, before the landing', async () => {
    const device = deviceShowing(
      [[], [], [], ['Open with Edge Develop', 'Just once']],
      ['Just once']
    )
    const { clock, sleeps } = makeFakeClock()
    await openAppLink(contextOf(device), LINK, LANDING, 'phone', clock)
    expect(sleeps).toEqual([LINK_POLL_MS, LINK_POLL_MS, LINK_POLL_MS])
    expect(device.steps().slice(-1)).toEqual(['tapOn Just once'])
  })
})

describe('openAppLink on an iPhone', () => {
  it('never looks for a chooser when the link has a landing', async () => {
    const device = deviceShowing([['Open with', 'Edge Develop']])
    const { clock, sleeps } = makeFakeClock()
    await openAppLink(contextOf(device, 'ios'), LINK, LANDING, 'phone', clock)
    expect(device.steps()).toEqual([`openLink ${LINK}`])
    expect(sleeps).toEqual([])
  })

  it('waits to its deadline with no landing, then looks once', async () => {
    const device = deviceShowing([['Link Wallet']])
    const { clock, sleeps } = makeFakeClock()
    await openAppLink(contextOf(device, 'ios'), LINK, undefined, 'phone', clock)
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
    await openAppLink(contextOf(device, 'ios'), LINK, undefined, 'phone', clock)
    expect(sleeps).toEqual([CHOOSER_WAIT_MS, 1])
    expect(count(device, 'hierarchy')).toBe(2)
  })
})
