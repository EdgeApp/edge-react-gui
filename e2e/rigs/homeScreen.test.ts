import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import type { HierarchyNode } from '../core/device'
import { makeFakeClock } from '../test/fakeClock'
import {
  openShortcut,
  SAVE_2FA_SHORTCUT,
  waitForUninstallArticle
} from './homeScreen'

const at = (text: string, x: number, y: number): HierarchyNode => ({
  text,
  bounds: { x, y, width: 60, height: 40 }
})
const screen = (...children: HierarchyNode[]): HierarchyNode => ({ children })

const ICON = at('Edge Develop', 100, 200)
const ANDROID_MENU = screen(
  at(`Add ${SAVE_2FA_SHORTCUT} to home screen`, 200, 300),
  at(SAVE_2FA_SHORTCUT, 100, 300),
  at('Contact Support', 100, 400)
)
const IPHONE_MENU = screen(
  at('Remove App', 100, 250),
  at('Contact Support, Get help from our support team', 100, 350),
  at(`${SAVE_2FA_SHORTCUT}, Login requires 2FA & credentials!`, 100, 300)
)

interface Bench {
  ctx: EdgeE2eContext
  steps: string[]
  logs: string[]
  clock: ReturnType<typeof makeFakeClock>['clock']
}

/** A phone that shows these screens, one for each look; the last one stays. */
function bench(
  platform: 'android' | 'ios',
  ...screens: HierarchyNode[]
): Bench {
  const steps: string[] = []
  const logs: string[] = []
  const device = {
    hierarchy: async () => (screens.length > 1 ? screens.shift() : screens[0]),
    screenSize: async () => ({ width: 400, height: 800 }),
    pressKey: async ({ key }: { key: string }) => {
      steps.push(key)
    },
    swipe: async ({ start }: { start: string }) => {
      steps.push(`swipe from ${start}`)
    },
    tapOnPoint: async ({
      x,
      y,
      longPress
    }: {
      x: number
      y: number
      longPress?: boolean
    }) => {
      steps.push(`${longPress === true ? 'hold' : 'tap'} ${x}, ${y}`)
    },
    tapOn: async ({ point }: { point: string }) => {
      steps.push(`tap ${point}`)
    },
    waitForAnimationToEnd: async () => {}
  }
  const ctx = {
    device: () => device,
    platform: () => platform,
    app: () => DEVELOP_APP_ID,
    log: (line: string) => logs.push(line)
  } as unknown as EdgeE2eContext
  return { ctx, steps, logs, clock: makeFakeClock().clock }
}

describe('openShortcut', () => {
  it("taps the shortcut's own row, never the one that pins it", async () => {
    for (const [platform, menu] of [
      ['android', ANDROID_MENU],
      ['ios', IPHONE_MENU]
    ] as const) {
      const b = bench(platform, screen(ICON), menu)
      await openShortcut(b.ctx, SAVE_2FA_SHORTCUT, 'phone', b.clock)
      // An iPhone's second press goes to the first page of its home screen:
      const home = platform === 'ios' ? ['Home', 'Home'] : ['Home']
      expect(b.steps).toEqual([...home, 'hold 130, 220', 'tap 130, 320'])
    }
  })

  it('looks on for an icon that is not on this screen', async () => {
    const offScreen = screen(at('Edge Develop', 500, 200))
    const android = bench('android', screen(), screen(ICON), ANDROID_MENU)
    await openShortcut(android.ctx, SAVE_2FA_SHORTCUT, 'phone', android.clock)
    expect(android.steps[1]).toBe('swipe from 50%, 80%')
    const ios = bench('ios', offScreen, screen(ICON), IPHONE_MENU)
    await openShortcut(ios.ctx, SAVE_2FA_SHORTCUT, 'phone', ios.clock)
    expect(ios.steps[2]).toBe('swipe from 85%, 45%')
  })

  it('fails with no icon, touching nothing', async () => {
    const b = bench('ios', screen(at('Edge', 100, 200)))
    await expect(
      openShortcut(b.ctx, SAVE_2FA_SHORTCUT, 'phone', b.clock)
    ).rejects.toThrow(/no Edge Develop icon on 6 screens/)
    expect(b.steps.filter(step => /hold|tap/.test(step))).toEqual([])
  })

  it('goes Home and fails with no such row, tapping nothing', async () => {
    const menus = [
      // The menu never opens:
      screen(at(SAVE_2FA_SHORTCUT, 100, 300)),
      // Only the row that pins the shortcut:
      screen(
        at(`Add ${SAVE_2FA_SHORTCUT} to home screen`, 200, 300),
        at('Contact Support', 100, 400)
      )
    ]
    for (const menu of menus) {
      const b = bench('android', screen(ICON), menu)
      await expect(
        openShortcut(b.ctx, SAVE_2FA_SHORTCUT, 'phone', b.clock)
      ).rejects.toThrow(/offers no "⚠️ Save 2FA First!" shortcut/)
      expect(b.steps).toEqual(['Home', 'hold 130, 220', 'Home'])
    }
  })

  it('says why it failed, also when it cannot go Home after it', async () => {
    const b = bench('android', screen(ICON), screen())
    const device = b.ctx.device()
    const { pressKey } = device
    device.pressKey = async params => {
      if (b.steps.length > 1) throw new Error('no answer')
      return await pressKey(params)
    }
    await expect(
      openShortcut(b.ctx, SAVE_2FA_SHORTCUT, 'phone', b.clock)
    ).rejects.toThrow(/offers no /)
    expect(b.logs).toEqual(['cleanup failed: no answer'])
  })
})

describe('waitForUninstallArticle', () => {
  it('waits for the article, and fails without it', async () => {
    const title =
      "Warning: Don't Uninstall Edge Without Your Login Credentials and 2FA Backup"
    const b = bench('ios', screen(), screen(at(title, 0, 0)))
    await waitForUninstallArticle(b.ctx, 'phone', b.clock)
    const none = bench('ios', screen(at('Edge Support', 0, 0)))
    await expect(
      waitForUninstallArticle(none.ctx, 'phone', none.clock)
    ).rejects.toThrow(/did not show the article/)
  })
})
