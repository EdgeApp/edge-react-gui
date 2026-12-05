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
  makeFakeDevice,
  PNG
} from '../test/fakeDevice'
import {
  INFO_HOST,
  makeE2eDir,
  makeHandoff,
  writeGolden,
  writePin
} from '../test/handoff'
import hello from '../tests/accounts/login/wallets.e2e'
import tour from '../tests/platform/devices/tour.e2e'
import { type EdgeE2eContext, makeContext } from './context'
import type { ControlClient } from './control'
import type { EdgeE2eSpec } from './e2eSpec'
import { goldenKey } from './goldens'
import { type Handoff, runScenario } from './harness'
import type { RunResult } from './result'

/**
 * The texts and ids each screen the specs visit shows on the bench phones,
 * from Mason hierarchies the gate captured (test account only). A selector
 * that a real phone does not show fails here, before it reaches a phone.
 * The iPhone's screens after sign-in come from captures taken once Mason's
 * snapshot reached the wallet rows (depth 58): there an accessible row is
 * one label joining its texts, and the side menu and back-home captures
 * show the BTC row's Request side left open by a probe.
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
/** Where the gate saw My Bitcoin's row: Pixel pixels, iPhone points. */
const ROW_BOUNDS = {
  android: { x: 24, y: 951, width: 1032, height: 281 },
  ios: { x: 9, y: 340, width: 372, height: 105 }
}

/** Each phone's own ways: an iPhone's labels neither focus nor stand alone. */
const PHONE: Record<'ios' | 'android', FakeDeviceOptions> = {
  android: {},
  ios: { labelsDoNotFocus: true, mergedLabels: true }
}

function realPhone(
  platform: 'ios' | 'android',
  opts: FakeDeviceOptions = {}
): FakeDevice {
  const screens = platform === 'ios' ? iosScreens : androidScreens
  const device = makeFakeDevice({
    ...PHONE[platform],
    ...opts,
    screen: screens.welcome,
    foreground: `test.edge.${platform}`,
    // Only the row swipe reads the geometry:
    boundsOf: { 'walletListRow.My Bitcoin.BTC': ROW_BOUNDS[platform] }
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
        lease: 'lease-1',
        os: platform,
        osMajor: platform === 'ios' ? 26 : 16
      }
    },
    surface: platform === 'ios' ? 'ios-app' : 'android-app'
  })
}

async function run(
  spec: EdgeE2eSpec,
  scenario: string,
  platform: 'ios' | 'android' = 'android'
): Promise<FakeDevice> {
  const device = realPhone(platform)
  const result = await runScenario(
    spec,
    scenario,
    handoff(platform),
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

/** The tour's goldens, each pinned and its image handed. */
const TOUR_GOLDENS = ['wallets-listed', 'settings-scrolled']

/**
 * Runs the tour (or a spec in its place, under its id) with its goldens
 * pinned and handed, so each golden reaches the phone's `assertScreenshot`
 * with its mask; `seen` is the screen each compare ran on.
 */
async function runPinned(
  spec: EdgeE2eSpec,
  platform: 'ios' | 'android'
): Promise<{ device: FakeDevice; result: RunResult; seen: string[][] }> {
  const e2eDir = makeE2eDir(dir)
  const goldensDir = join(dir, 'pinned')
  const deviceClass = platform === 'ios' ? 'ios-phone' : 'android-phone'
  for (const id of TOUR_GOLDENS) {
    const key = goldenKey(
      tour.id,
      'tour',
      id,
      deviceClass,
      platform,
      platform === 'ios' ? 26 : 16
    )
    writePin(e2eDir, key, PNG)
    writeGolden(goldensDir, key, PNG)
  }
  const device = realPhone(platform)
  const seen: string[][] = []
  const compare = device.assertScreenshot
  device.assertScreenshot = async params => {
    seen.push([...device.screen])
    return await compare(params)
  }
  const result = await runScenario(
    spec,
    'tour',
    {
      ...handoff(platform),
      goldens: { dir: goldensDir, stage: 'paul_e2eHarness' }
    },
    { mason: { attach: async () => device } },
    { control, e2eDir }
  )
  return { device, result, seen }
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
    // My Bitcoin's row centre, 951 + 281 / 2, from 80% to 40% of its
    // width, 24 + 825.6 and 24 + 412.8:
    expect(
      device.log.filter(c => c.command === 'swipe').map(c => c.params)
    ).toEqual([
      { startX: 850, startY: 1092, endX: 437, endY: 1092, duration: 400 },
      { startX: 437, startY: 1092, endX: 850, endY: 1092, duration: 400 }
    ])
    expect(device.steps()).toContain('assertVisible Close drawer')
  })
})

describe("the specs on an iPhone's real screens", () => {
  it("runs the hello world, the wallets found in their rows' labels", async () => {
    const device = await run(hello, 'hello', 'ios')
    expect(device.steps()).toContain('assertVisible My Bitcoin')
    expect(device.inputs.map(input => input.field)).toEqual([
      'usernameFormField.textInput',
      'passwordFormField.textInput'
    ])
  })

  it('runs the tour, the row swiped in points', async () => {
    const device = await run(tour, 'tour', 'ios')
    expect(device.steps()).toContain('tapOn chevronBack')
    expect(device.steps()).not.toContain('back')
    // My Bitcoin's row centre, 340 + 105 / 2, from 80% to 40% of its
    // width, 9 + 297.6 and 9 + 148.8:
    expect(
      device.log.filter(c => c.command === 'swipe').map(c => c.params)
    ).toEqual([
      { startX: 307, startY: 393, endX: 158, endY: 393, duration: 400 },
      { startX: 158, startY: 393, endX: 307, endY: 393, duration: 400 }
    ])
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
    const device = realPhone('ios')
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
    const device = realPhone('ios')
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

describe("the tour's golden masks on both phones' real screens", () => {
  const MASK = [
    { id: 'walletListRow.My Bitcoin.BTC' },
    { id: 'walletListRow.My Ethereum.ETH' }
  ]

  for (const platform of ['android', 'ios'] as const) {
    it(`finds each mask's element on the ${platform} wallet list`, async () => {
      const { device, result, seen } = await runPinned(tour, platform)
      expect([result.reason, result.status]).toEqual([undefined, 'passed'])
      const compares = device.log
        .filter(c => c.command === 'assertScreenshot')
        .map(c => (c.params as { mask?: unknown }).mask)
      expect(compares).toEqual([MASK, undefined])
      // The wallets-listed compare ran on the captured wallet list, which
      // shows each mask's id, so the fake's mask lookup found them there:
      const screens = readScreens(platform)
      expect(seen[0]).toEqual(screens['wallet-list'])
      for (const { id } of MASK) expect(seen[0]).toContain(id)
      expect(
        result.checkpoints.map(c => [c.id, c.layers.golden?.verdict])
      ).toEqual([
        ['wallets-listed', 'passed'],
        ['wallet-row-actions', undefined],
        ['settings-scrolled', 'passed'],
        ['back-home', undefined]
      ])
    })

    it(`fails wallets-listed on the ${platform} when a mask id is renamed`, async () => {
      // The ETH row's id as a rename in the app or the rig would leave it:
      const renamed: EdgeE2eSpec = {
        ...tour,
        scenarios: {
          tour: async ctx => {
            await tour.scenarios.tour({
              ...ctx,
              checkpoint: async (id, opts) => {
                await ctx.checkpoint(
                  id,
                  opts?.golden?.mask == null
                    ? opts
                    : {
                        ...opts,
                        golden: {
                          ...opts.golden,
                          mask: opts.golden.mask.map(selector =>
                            selector.id === 'walletListRow.My Ethereum.ETH'
                              ? { id: 'walletListRow.Ethereum.ETH' }
                              : selector
                          )
                        }
                      }
                )
              }
            })
          }
        }
      }
      const { result } = await runPinned(renamed, platform)
      expect(result.status).toBe('failed')
      const listed = result.checkpoints.find(c => c.id === 'wallets-listed')
      expect(listed?.status).toBe('failed')
      expect(listed?.layers.golden).toMatchObject({
        verdict: 'failed',
        reason: 'mask element walletListRow.Ethereum.ETH not found'
      })
      expect(listed?.layers.golden?.differingPercent).toBeUndefined()
    })
  }
})
