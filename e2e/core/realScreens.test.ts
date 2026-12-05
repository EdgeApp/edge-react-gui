/**
 * @jest-environment node
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { signInWithPassword } from '../rigs/login'
import { dismissModals } from '../rigs/modals'
import { goBack, openAssets } from '../rigs/navigation'
import { openSettings, openSideMenu } from '../rigs/sideMenu'
import {
  type FakeDevice,
  type FakeDeviceOptions,
  makeFakeDevice
} from '../test/fakeDevice'
import { INFO_HOST, makeE2eDir, makeHandoff } from '../test/handoff'
import hello from '../tests/accounts/login/wallets.e2e'
import tour from '../tests/platform/devices/tour.e2e'
import { type EdgeE2eContext, makeContext } from './context'
import type { ControlClient } from './control'
import type { EdgeE2eSpec } from './e2eSpec'
import { type Handoff, runScenario } from './harness'

/**
 * The texts and ids each screen the specs visit shows on the bench phones,
 * from Mason hierarchies the gate captured (test account only). A selector
 * that a real phone does not show fails here, before it reaches a phone.
 * The iPhone captures stop short of the wallet rows and the bottom of
 * Settings (Mason's WDA snapshot depth), so the iPhone case drives the rigs
 * around them.
 */
type Screens = Record<string, string[]>

const readScreens = (platform: string): Screens =>
  JSON.parse(
    readFileSync(
      join(__dirname, '..', 'test', 'screens', `${platform}.json`),
      'utf8'
    )
  )
const androidScreens = readScreens('android')
const iosScreens = readScreens('ios')

let dir: string
let accessLog: string
let control: ControlClient

/** The screen a tap on each element moves the app to. */
const TAP_MOVES: Record<string, string> = {
  'Already have an account? Sign in': 'login',
  Dismiss: 'notifications-sheet',
  Cancel: 'after-login',
  Assets: 'wallet-list',
  sideMenuButton: 'side-menu',
  Settings: 'settings-bottom',
  chevronBack: 'back-home'
}

/**
 * A fake whose screen follows the captures: each step that moves the app
 * swaps in the next captured screen.
 */
function realPhone(
  screens: Screens,
  appId: string,
  opts: FakeDeviceOptions = {}
): FakeDevice {
  const device = makeFakeDevice({
    ...opts,
    screen: screens.welcome,
    foreground: appId,
    // The Pixel's geometry, which only the row swipe reads: My Bitcoin's
    // row sits where the gate saw it:
    boundsOf: {
      'walletListRow.My Bitcoin.BTC': {
        x: 24,
        y: 951,
        width: 1032,
        height: 281
      }
    }
  })
  const show = (name: string): void => {
    const next = screens[name]
    if (next == null) throw new Error(`no captured screen ${name}`)
    device.screen.splice(0, device.screen.length, ...next)
  }
  const after =
    <A extends unknown[], R>(
      run: (...args: A) => Promise<R>,
      move: (...args: A) => string | undefined
    ) =>
    async (...args: A): Promise<R> => {
      const out = await run(...args)
      const name = move(...args)
      if (name != null) show(name)
      return out
    }
  const firstModal = screens.survey != null ? 'survey' : 'notifications-sheet'

  device.launchApp = after(device.launchApp, () => {
    accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
    return undefined
  })
  device.tapOn = after(device.tapOn, params => {
    if (
      params.optional === true &&
      !device.screen.includes(String(params.text))
    )
      return undefined
    return TAP_MOVES[String(params.text ?? params.id)]
  })
  device.pressKey = after(device.pressKey, () => firstModal)
  // A swipe to the left opens the row, and one to the right closes it:
  device.swipe = after(device.swipe, params =>
    (params.startX ?? 0) > (params.endX ?? 0) ? 'row-swiped' : 'wallet-list'
  )
  device.back = after(device.back, () => 'back-home')
  return device
}

function handoff(platform: 'ios' | 'android'): Handoff {
  return makeHandoff(dir, {
    devices: {
      phone: {
        id: 'device-1',
        deviceClass: platform === 'ios' ? 'ios-phone' : 'android-phone',
        lease: 'lease-1'
      }
    },
    surface: platform === 'ios' ? 'ios-app' : 'android-app'
  })
}

async function run(spec: EdgeE2eSpec, scenario: string): Promise<FakeDevice> {
  const device = realPhone(androidScreens, 'test.edge.android')
  const result = await runScenario(
    spec,
    scenario,
    handoff('android'),
    { mason: { attach: async () => device } },
    // No pins: the goldens stay unbaselined whatever the gate commits:
    { control, e2eDir: makeE2eDir(dir) }
  )
  expect([result.reason, result.status]).toEqual([
    scenario === 'tour'
      ? 'unbaselined: wallets-listed, settings-scrolled'
      : undefined,
    scenario === 'tour' ? 'unbaselined' : 'passed'
  ])
  return device
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'real-screens-test-'))
  mkdirSync(join(dir, 'hello'))
  writeFileSync(
    join(dir, 'hello', 'accounts.json'),
    JSON.stringify({
      world: 'hello',
      accounts: [
        {
          role: 'user',
          username: 'fixture-user',
          password: 'fixture-pass',
          pin: '1111',
          ipValidation: 'bypass',
          loginId: 'eA==',
          loginIds: ['eA=='],
          repos: [],
          wallets: []
        }
      ]
    })
  )
  accessLog = ''
  control = {
    health: async () => ({ active: true, units: {} }),
    restoreWorld: async () => ({ restored: {} }),
    find: async () => [],
    createApiKey: async () => {},
    deleteApiKey: async () => {},
    serverLog: async (unit, since = 0) => {
      const from = since === 'end' ? accessLog.length : since
      return { unit, from, to: accessLog.length, text: accessLog.slice(from) }
    }
  }
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe("the specs on a Pixel's real screens", () => {
  it('runs the hello world', async () => {
    const device = await run(hello, 'hello')
    expect(device.steps()).toContain('tapOn Already have an account? Sign in')
    expect(device.steps()).toContain('tapOn Assets')
  })

  it('runs the tour, every selector found where the phone shows it', async () => {
    const device = await run(tour, 'tour')
    expect(device.steps()).toContain('back')
    // My Bitcoin's row centre, 951 + 281 / 2, from 60% to 40% of its
    // width, 24 + 619.2 and 24 + 412.8:
    expect(
      device.log.filter(c => c.command === 'swipe').map(c => c.params)
    ).toEqual([
      { startX: 850, startY: 1092, endX: 437, endY: 1092, duration: 400 },
      { startX: 437, startY: 1092, endX: 850, endY: 1092, duration: 400 }
    ])
    expect(device.steps()).toContain('assertVisible Close drawer')
  })
})

describe("the rigs on an iPhone's real screens", () => {
  const iPhoneContext = (device: FakeDevice): EdgeE2eContext =>
    makeContext({
      devices: { phone: { device, deviceClass: 'ios-phone' } },
      apps: { 'edge-ios': 'test.edge.ios' },
      accounts: [],
      stack: {
        name: 'p01',
        hosts: { login: 'l', sync: 's', info: 'i', control: 'c' },
        control
      },
      declaredSecrets: [],
      secrets: {},
      checkpoint: async () => {},
      recordScreen: async () => {},
      streamScreen: async () => {},
      runDir: dir,
      log: () => {}
    })

  it('signs in, dismisses the sheet, opens Assets, Settings and goes back', async () => {
    // A tap on an iPhone's field label leaves the focus where it was:
    const device = realPhone(iosScreens, 'test.edge.ios', {
      labelsDoNotFocus: true
    })
    const ctx = iPhoneContext(device)
    await signInWithPassword(ctx, { username: 'u', password: 'p' })
    await dismissModals(ctx)
    await openAssets(ctx)
    await openSideMenu(ctx)
    await openSettings(ctx)
    await device.assertVisible({ text: 'Clear Logs' })
    await goBack(ctx)
    expect(device.steps()).toEqual([
      'tapOn Already have an account? Sign in',
      'tapOn usernameFormField.textInput',
      'inputText u',
      'tapOn passwordFormField.textInput',
      'inputText p',
      'pressKey Enter',
      'tapOn Cancel',
      'tapOn Dismiss',
      'tapOn Not Now',
      'tapOn Assets',
      'waitForAnimationToEnd',
      'tapOn sideMenuButton',
      'assertVisible Close drawer',
      'tapOn Settings',
      'waitForAnimationToEnd',
      'assertVisible Clear Logs',
      'tapOn chevronBack',
      'waitForAnimationToEnd'
    ])
    expect(device.screen).toEqual(iosScreens['back-home'])
    expect(device.inputs).toEqual([
      { field: 'usernameFormField.textInput', text: 'u' },
      { field: 'passwordFormField.textInput', text: 'p' }
    ])
  })

  it('fails to open the side menu when its tap does not move the screen', async () => {
    // The wallet list already shows "Settings" while the drawer is closed:
    expect(iosScreens['wallet-list']).toContain('Settings')
    const device = realPhone(iosScreens, 'test.edge.ios')
    const tap = device.tapOn
    device.tapOn = async params =>
      params.id === 'sideMenuButton' ? {} : await tap(params)
    device.screen.splice(0, device.screen.length, ...iosScreens['wallet-list'])
    await expect(openSideMenu(iPhoneContext(device))).rejects.toThrow(
      'Close drawer is not visible'
    )
  })

  it('shows "Close drawer" only with the drawer open', () => {
    for (const screens of [androidScreens, iosScreens]) {
      expect(screens['side-menu']).toContain('Close drawer')
      expect(screens['wallet-list']).not.toContain('Close drawer')
    }
  })
})
