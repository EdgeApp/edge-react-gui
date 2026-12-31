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

import type { SwipeParams, TapOnParams } from '@edge.app/mason-types/testing'
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { signInWithPassword } from '../rigs/login'
import { dismissModals } from '../rigs/modals'
import { goBack, openAssets } from '../rigs/navigation'
import { openSettings, openSideMenu } from '../rigs/sideMenu'
import { galaxyS23, iPhone15Plus, pixel6Pro } from '../test/barScreens'
import { makeFakeCli } from '../test/fakeCli'
import { fakeServerLog, makeFakeControl } from '../test/fakeControl'
import {
  type FakeDevice,
  type FakeDeviceOptions,
  makeFakeDevice,
  stepResult
} from '../test/fakeDevice'
import {
  INFO_HOST,
  makeE2eDir,
  makeHandoff,
  makeLive,
  writeGolden,
  writePin
} from '../test/handoff'
import hello from '../tests/accounts/login/wallets.e2e'
import largePhone from '../tests/platform/devices/largePhone.e2e'
import tour from '../tests/platform/devices/tour.e2e'
import { type EdgeE2eContext, makeContext } from './context'
import type { ControlClient } from './control'
import type { EdgeE2eSpec } from './e2eSpec'
import { goldenKey } from './goldens'
import { type Handoff, runScenario } from './harness'
import { type Box, encodePng } from './imageMask'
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
  opts: FakeDeviceOptions = {},
  /** Texts every captured screen shows too. */
  also: string[] = []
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
    device.screen.splice(0, device.screen.length, ...next, ...also)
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
  device.tapOn = after(device.tapOn, value => {
    const { text, id, optional } = value as TapOnParams
    if (optional === true && !device.screen.includes(String(text)))
      return undefined
    return TAP_MOVES[String(text ?? id)]
  })
  device.pressKey = after(device.pressKey, () => firstModal)
  // A swipe to the left opens the row, and one to the right closes it:
  device.swipe = after(device.swipe, value => {
    const { startX = 0, endX = 0 } = value as SwipeParams
    return startX > endX ? 'row-swiped' : 'wallet-list'
  })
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
        model: platform === 'ios' ? 'iPhone15' : 'Pixel6Pro',
        os: platform,
        osMajor: platform === 'ios' ? 26 : 16,
        attach: {}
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
    { ...makeLive(device), cli: makeFakeCli().cli },
    // No pins: the goldens stay unbaselined whatever the gate commits:
    { control, e2eDir: makeE2eDir(dir) }
  )
  expect([result.reason, result.status]).toEqual([
    scenario === 'tour' ? 'unbaselined: settings-scrolled' : undefined,
    scenario === 'tour' ? 'unbaselined' : 'passed'
  ])
  return device
}

/** The tour's goldens, each pinned and its image handed. */
const TOUR_GOLDENS = ['settings-scrolled']

/** A real PNG for the tour's golden: pinned, and every screenshot. */
const SCREEN = encodePng({
  width: 4,
  height: 8,
  data: Buffer.alloc(4 * 8 * 4, 128)
})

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
    const key = goldenKey(tour.id, 'tour', id, {
      deviceClass,
      model: platform === 'ios' ? 'iPhone15' : 'Pixel6Pro',
      width: 4,
      height: 8,
      os: platform,
      osMajor: platform === 'ios' ? 26 : 16
    })
    writePin(e2eDir, key, SCREEN)
    writeGolden(goldensDir, key, SCREEN)
  }
  const device = realPhone(platform, { screenshot: SCREEN })
  // The screen each checkpoint's screenshot, the one a golden compares, saw:
  const seen: string[][] = []
  const screenshot = device.screenshot
  device.screenshot = async () => {
    seen.push([...device.screen])
    return await screenshot()
  }
  const result = await runScenario(
    spec,
    'tour',
    {
      ...handoff(platform),
      goldens: { dir: goldensDir, stage: 'paul_e2eHarness' }
    },
    { ...makeLive(device), cli: makeFakeCli().cli },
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
  control = makeFakeControl({ serverLog: fakeServerLog(() => accessLog) })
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
      (params as TapOnParams).id === 'sideMenuButton'
        ? stepResult('tapOn')
        : await tap(params)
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

describe("the tour's goldens on both phones' real screens", () => {
  for (const platform of ['android', 'ios'] as const) {
    it(`compares each golden on a ${platform} screen with no prices`, async () => {
      const { result, seen } = await runPinned(tour, platform)
      expect([result.reason, result.status]).toEqual([undefined, 'passed'])
      // The one golden is of the captured Settings screen, after sign-in,
      // which shows no price from the rates servers:
      const screens = readScreens(platform)
      const at = result.checkpoints.findIndex(c => c.layers.golden != null)
      expect(result.checkpoints[at].id).toBe('settings-scrolled')
      expect(seen[at]).toEqual(screens['settings-bottom'])
      expect(seen[at].filter(text => /\$[0-9]/.test(text))).toEqual([])
      expect(
        result.checkpoints.map(c => [c.id, c.layers.golden?.verdict])
      ).toEqual([
        ['wallets-listed', undefined],
        ['wallet-row-actions', undefined],
        ['settings-scrolled', 'passed'],
        ['back-home', undefined]
      ])
    })
  }

  it('shows a price on the wallet list, which has no golden', () => {
    for (const screens of [androidScreens, iosScreens]) {
      expect(screens['wallet-list'].some(text => /\$[0-9]/.test(text))).toBe(
        true
      )
    }
  })
})

describe('the masks of the goldens on real phones', () => {
  type Size = Pick<Box, 'width' | 'height'>

  /** A grey screen, white in the given boxes. */
  const image = ({ width, height }: Size, boxes: Box[] = []): Buffer => {
    const data = Buffer.alloc(width * height * 4, 128)
    for (const box of boxes) {
      for (let y = box.y; y < box.y + box.height; ++y) {
        const row = (y * width + box.x) * 4
        data.fill(255, row, row + box.width * 4)
      }
    }
    return encodePng({ width, height, data })
  }

  interface Phone {
    spec: EdgeE2eSpec
    scenario: string
    golden: string
    platform: 'ios' | 'android'
    device: Pick<
      Handoff['devices'][string],
      'deviceClass' | 'model' | 'osMajor'
    >
    /**
     * The image's size: a whole number of screen units to a pixel each way,
     * and as few pixels as that leaves, since a compare of many is slow.
     */
    size: Size
    opts: FakeDeviceOptions
    also?: string[]
  }

  /** A golden's verdict once `box` of its screen has changed. */
  async function verdictOf(phone: Phone, box: Box): Promise<unknown> {
    const { spec, scenario, golden, platform, device, size } = phone
    const e2eDir = makeE2eDir(dir)
    const goldensDir = join(dir, 'pinned')
    const pinned = image(size)
    const key = goldenKey(spec.id, scenario, golden, {
      ...device,
      ...size,
      os: platform
    })
    writePin(e2eDir, key, pinned)
    writeGolden(goldensDir, key, pinned)
    const fake = realPhone(
      platform,
      { ...phone.opts, screenshot: image(size, [box]) },
      phone.also
    )
    const base = handoff(platform)
    const result = await runScenario(
      spec,
      scenario,
      {
        ...base,
        devices: { phone: { ...base.devices.phone, ...device } },
        goldens: { dir: goldensDir, stage: 'paul_e2eHarness' }
      },
      { ...makeLive(fake), cli: makeFakeCli().cli },
      { control, e2eDir }
    )
    const checked = result.checkpoints.find(({ id }) => id === golden)
    return checked?.layers.golden?.verdict ?? result.reason
  }

  const settings = {
    spec: tour,
    scenario: 'tour',
    golden: 'settings-scrolled'
  }

  // 1080x2340 at 36 to a pixel: the bar's window is rows 61 to 64.
  const samsung: Phone = {
    ...settings,
    platform: 'android',
    device: { deviceClass: 'android-phone', model: 'GalaxyS23', osMajor: 17 },
    size: { width: 30, height: 65 },
    opts: { elements: galaxyS23 }
  }

  it.each([
    ['passes a change all over the bar', 61, 4, 'passed'],
    ['fails one in the row above it', 60, 1, 'failed']
  ])(
    "the tour on a Galaxy S23's three buttons %s",
    async (_, y, height, verdict) => {
      const changed = { x: 0, y, width: 30, height }
      expect(await verdictOf(samsung, changed)).toBe(verdict)
    }
  )

  // 1440x3120 at 60 to a pixel:
  const pixel: Phone = {
    ...settings,
    platform: 'android',
    device: { deviceClass: 'android-phone', model: 'Pixel6Pro', osMajor: 17 },
    size: { width: 24, height: 52 },
    opts: { elements: pixel6Pro }
  }

  it("compares a Pixel's screen to its foot, where its gesture bar is", async () => {
    const foot = { x: 0, y: 51, width: 24, height: 1 }
    expect(await verdictOf(pixel, foot)).toBe('failed')
  })

  it('masks no navigation bar on an iPhone, whatever its screen lists', async () => {
    const iPhone: Phone = {
      ...settings,
      platform: 'ios',
      device: { deviceClass: 'ios-phone', model: 'iPhone15', osMajor: 27 },
      size: { width: 30, height: 65 },
      opts: { elements: galaxyS23 }
    }
    const foot = { x: 0, y: 61, width: 30, height: 4 }
    expect(await verdictOf(iPhone, foot)).toBe('failed')
  })

  // A row to a point: the header ends at 103, and the line below it at 106.
  // The spec's limit is 0.5%, so it takes five rows to fail.
  const plus: Phone = {
    spec: largePhone,
    scenario: 'walletList',
    golden: 'wallet-list',
    platform: 'ios',
    device: {
      deviceClass: 'ios-phone-plus',
      model: 'iPhone15Plus',
      osMajor: 26
    },
    size: { width: 10, height: 932 },
    opts: {
      elements: iPhone15Plus,
      bounds: { x: 0, y: 0, width: 430, height: 932 }
    },
    also: ['$10,000', '$2,500']
  }

  it.each([
    ['passes the sync line at its full width', 103, 3, 'passed'],
    ['fails a change of the header above it', 97, 6, 'failed'],
    ['fails a change of the scene below it', 106, 6, 'failed']
  ])('the larger iPhone %s', async (_, y, height, verdict) => {
    const changed = { x: 0, y, width: 10, height }
    expect(await verdictOf(plus, changed)).toBe(verdict)
  })
})
