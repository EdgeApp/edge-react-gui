import { MasonError } from '@edge.app/mason'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { asBoolean, asObject } from 'cleaners'

import { cleanUp } from '../rigs/cleanUp'
import {
  COMPONENT_LAUNCH_MS,
  launchComponent,
  SECTION_DRAGS,
  showEverySection,
  waitForFieldText
} from '../rigs/component'
import {
  cliOk,
  cliRequirePlugins,
  cliSignIn,
  cliWalletNames
} from '../rigs/edgeCli'
import { peerForget, peerLoginRefused } from '../rigs/edgePeer'
import {
  launchOffStack,
  OFF_STACK_RETRY_MS,
  OFF_STACK_TRIES,
  WELCOME_TEXT
} from '../rigs/launch'
import {
  openPasswordSignIn,
  SIGN_IN_TEXT,
  signInWithPassword
} from '../rigs/login'
import { dismissModals } from '../rigs/modals'
import { goBack, openAssets, SCROLLS_TO_END } from '../rigs/navigation'
import { signInOnNewPhone } from '../rigs/newPhone'
import {
  openNotification,
  openNotificationsShowing
} from '../rigs/notifications'
import {
  appName,
  launchCameraUnasked,
  launchContactsUnasked
} from '../rigs/permissions'
import { type SentAlert, withBitcoinAlert } from '../rigs/priceAlert'
import { WALLET_PRICES } from '../rigs/prices'
import { readUntil } from '../rigs/readUntil'
import { logoutAndBack } from '../rigs/relogin'
import {
  chooseDefaultFiat,
  chooseDenomination,
  dragWheel,
  openSettingsRow,
  readSwitch,
  readValue,
  readWalletSymbols,
  type SceneRead,
  setSwitch,
  showsText,
  tapSettingsRow,
  waitForValue
} from '../rigs/settings'
import {
  openSettings,
  openSideMenu,
  SETTINGS_SCROLL_MS
} from '../rigs/sideMenu'
import {
  endQuoteSearch,
  EXCHANGE_ERROR,
  QUOTE_SEARCH_MS,
  QUOTE_SEARCH_TITLE
} from '../rigs/swap'
import {
  denySecurityAlert,
  readTwoFactorKey,
  unlockSettings
} from '../rigs/twoFactor'
import {
  commandFailure,
  type FakeDevice,
  makeFakeDevice,
  stepResult
} from '../test/fakeDevice'
import { FRESH_ACCOUNT } from '../test/fakePeer'
import {
  type FakePushStack,
  type FakePushStackOptions,
  makeFakePushStack,
  PUSH_ACCOUNT
} from '../test/fakePushStack'
import {
  FAKE_STACK_NAME,
  type FakeSettings,
  type FakeSettingsOptions,
  makeFakeSettings,
  SLOW_READ_MS
} from '../test/fakeSettings'
import {
  FAKE_KEY,
  KEY_ROW_POINT,
  makeFakeTwoFactor
} from '../test/fakeTwoFactor'
import { settle } from '../test/settle'
import { DEVELOP_APP_ID, PRODUCTION_APP_ID } from './appName'
import { callCli, type CliOptions, type CliRunner } from './cliCalls'
import { componentLinkOf, componentTitleOf } from './componentLink'
import type { EdgeE2eContext } from './context'
import { type HierarchyNode, isCommandFailure } from './device'
import { RATES_DATA } from './rateHistory'
import { CheckpointFailure, HarnessError } from './result'

const APP = DEVELOP_APP_ID

const contextOf = (device: FakeDevice, logs: string[] = []): EdgeE2eContext =>
  ({
    device: () => device,
    app: () => APP,
    log: (line: string) => logs.push(line)
  } as unknown as EdgeE2eContext)

describe('the fake device', () => {
  it('refuses a selector field Mason ignores on a phone, nested or not', async () => {
    const device = makeFakeDevice({ screen: ['Allow'] })
    await expect(
      device.tapOn({ textRegex: '^Allow$', optional: true })
    ).rejects.toThrow(
      'tapOn: Mason ignores textRegex on a phone, so the step would match the first element'
    )
    await expect(
      device.assertVisible({ text: 'Allow', below: { textContains: 'Allo' } })
    ).rejects.toThrow('Mason ignores below.textContains on a phone')
    await device.tapOn({
      text: 'Allow',
      below: { id: 'sheet' },
      optional: true
    })
  })
})

describe('launchOffStack', () => {
  it('clears the app, then launches it to the welcome screen', async () => {
    const device = makeFakeDevice({ screen: [WELCOME_TEXT] })
    const sleeps: number[] = []
    await launchOffStack(contextOf(device), 'phone', async ms => {
      sleeps.push(ms)
    })
    expect(device.steps()).toEqual([
      `clearState ${APP}`,
      `launchApp ${APP}`,
      `assertVisible ${WELCOME_TEXT}`
    ])
    expect(sleeps).toEqual([])
  })

  it('launches again, after a pause, while the reinstall is in progress', async () => {
    const device = makeFakeDevice({ screen: [WELCOME_TEXT] })
    let launches = 0
    const launchApp = device.launchApp.bind(device)
    device.launchApp = async params => {
      await launchApp(params)
      if (++launches === 1) {
        throw MasonError.of('COMMAND_FAILED', 'Installation In progress')
      }
      return stepResult('launchApp')
    }
    const logs: string[] = []
    const sleeps: number[] = []
    await launchOffStack(contextOf(device, logs), 'phone', async ms => {
      sleeps.push(ms)
    })
    expect(launches).toBe(2)
    expect(sleeps).toEqual([OFF_STACK_RETRY_MS])
    expect(
      device.steps().filter(step => step.startsWith('clearState'))
    ).toEqual([`clearState ${APP}`])
    expect(logs).toEqual([
      `launch after clearState: try 1 of ${OFF_STACK_TRIES} failed (Installation In progress (COMMAND_FAILED)); launching again in ${
        OFF_STACK_RETRY_MS / 1000
      } s`
    ])
  })

  it('fails as the last try did when no launch reaches the welcome screen', async () => {
    const device = makeFakeDevice({ screen: [] })
    const sleeps: number[] = []
    await expect(
      launchOffStack(contextOf(device), 'phone', async ms => {
        sleeps.push(ms)
      })
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
    expect(
      device.steps().filter(step => step.startsWith('launchApp'))
    ).toHaveLength(OFF_STACK_TRIES)
    expect(sleeps).toHaveLength(OFF_STACK_TRIES - 1)
  })
})

describe('launchComponent', () => {
  const LINK = 'edge://e2e/component?name=text-inputs'
  const TITLE = 'Component test: text-inputs'
  const request = (host: string, userAgent: string): string =>
    JSON.stringify({
      request: {
        host,
        method: 'GET',
        uri: '/',
        headers: { 'User-Agent': [userAgent] }
      }
    }) + '\n'

  /**
   * A phone and a stack whose access log starts with `before`. Opening the
   * link adds `lines`, one to a read of the log.
   */
  function setup(
    before: string,
    lines: string[],
    screen = [TITLE]
  ): { ctx: EdgeE2eContext; device: FakeDevice } {
    const device = makeFakeDevice({ screen })
    let log = before
    const ctx = {
      ...contextOf(device),
      stack: {
        name: 'p07',
        hosts: {
          login: 'https://login.p07.example.com',
          info: 'https://info.p07.example.com',
          sync: 'https://sync.p07.example.com'
        },
        control: {
          serverLog: async (unit: string, since: number | 'end') => {
            device.log.push({
              command: `serverLog ${unit}`,
              params: { text: since }
            })
            if (since === 'end') return { to: log.length, text: '' }
            log += lines.shift() ?? ''
            return { to: log.length, text: log.slice(since) }
          }
        }
      }
    } as unknown as EdgeE2eContext
    return { ctx, device }
  }

  it('spells the link and the title', () => {
    expect(componentLinkOf('text-inputs')).toBe(LINK)
    expect(componentLinkOf('a b&c')).toBe('edge://e2e/component?name=a%20b%26c')
    expect(componentTitleOf('text-inputs')).toBe(TITLE)
  })

  it('closes the app, marks the log, opens the link, then waits for its request', async () => {
    const { ctx, device } = setup('', [
      '',
      request('info.p07.example.com', 'Edge/1')
    ])
    const sleeps: number[] = []
    await launchComponent(ctx, 'text-inputs', 'phone', async ms => {
      sleeps.push(ms)
    })
    expect(device.steps()).toEqual([
      `killApp ${APP}`,
      'serverLog caddy end',
      `openLink ${LINK}`,
      'tapOn Just once',
      `assertVisible ${TITLE}`,
      'serverLog caddy 0',
      'serverLog caddy 0'
    ])
    expect(device.log[3].params).toMatchObject({
      optional: true,
      platform: 'android'
    })
    expect(device.log[4].params).toMatchObject({ timeout: COMPONENT_LAUNCH_MS })
    expect(sleeps).toEqual([2000])
  })

  it('fails when the only request is older than the launch, or is from Node', async () => {
    const older = request('info.p07.example.com', 'Edge/1')
    const fromNode = request('info.p07.example.com', 'node-fetch/1.0')
    const otherHost = request('info.p08.example.com', 'Edge/1')
    for (const lines of [[], [fromNode], [otherHost]]) {
      const { ctx } = setup(older, lines)
      let waited = 0
      await expect(
        launchComponent(ctx, 'text-inputs', 'phone', async ms => {
          waited += ms
        })
      ).rejects.toThrow(
        new CheckpointFailure(
          'No request to the stack from the component launch within 30 s'
        )
      )
      expect(waited).toBe(30000)
    }
  })

  it('fails as the step does when the fixture never shows', async () => {
    const { ctx } = setup('', [], [])
    await expect(
      launchComponent(ctx, 'text-inputs', 'phone', async () => {})
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
  })
})

describe('showEverySection', () => {
  const TITLES = ['one', 'two', 'three', 'four']
  const SCREEN = { x: 0, y: 0, width: 500, height: 1000 }

  const dragsOf = (device: FakeDevice): unknown[] =>
    device.log
      .filter(({ command }) => command === 'swipe')
      .map(({ params }) => params)

  /**
   * A phone 1000 high over a list that each drag moves, with its titles at
   * `tops`. As Mason does, it cuts bounds off at the screen's edges.
   */
  function listDevice(tops: number[]): FakeDevice {
    let offset = 0
    const device = makeFakeDevice({ bounds: SCREEN })
    device.hierarchy = async () => ({
      children: tops.flatMap((top, i) => {
        const y = Math.max(0, top - offset)
        const bottom = Math.min(1000, top - offset + 40)
        return bottom <= y
          ? []
          : [
              {
                text: TITLES[i],
                bounds: { x: 20, y, width: 100, height: bottom - y }
              }
            ]
      })
    })
    const swipe = device.swipe.bind(device)
    device.swipe = async params => {
      const { startY, endY } = params as { startY: number; endY: number }
      offset += startY - endY
      return await swipe(params)
    }
    return device
  }

  it('drags by the lowest title in reach until each one has shown', async () => {
    const device = listDevice([100, 500, 900, 1200])
    await showEverySection(contextOf(device), TITLES, 'phone')
    // The third title is on screen, but too low to drag by:
    expect(dragsOf(device)).toEqual([
      { startX: 70, startY: 520, endX: 70, endY: 150, duration: 1000 }
    ])
  })

  it('neither counts nor drags by a title cut off at the bottom', async () => {
    const device = listDevice([300, 600, 700, 992])
    await showEverySection(contextOf(device), TITLES, 'phone')
    expect(dragsOf(device)).toEqual([
      { startX: 70, startY: 720, endX: 70, endY: 150, duration: 1000 }
    ])
  })

  it('drags by the gutter when the only title is near the top', async () => {
    const device = listDevice([20, 60, 130, 1300])
    await showEverySection(contextOf(device), TITLES, 'phone')
    expect(dragsOf(device)).toEqual([
      { startX: 13, startY: 800, endX: 13, endY: 150, duration: 1000 }
    ])
  })

  it('names the titles that never show', async () => {
    const device = listDevice([100, 500])
    await expect(
      showEverySection(contextOf(device), TITLES, 'phone')
    ).rejects.toThrow(
      new CheckpointFailure('The component screen never showed three, four')
    )
    expect(dragsOf(device)).toHaveLength(SECTION_DRAGS)
  })

  it('says so when a drag left the app', async () => {
    const device = listDevice([100, 500, 900, 1300])
    const swipe = device.swipe.bind(device)
    device.swipe = async params => {
      device.hierarchy = async () => ({ children: [] })
      device.foregroundApp = async () => 'test.launcher'
      return await swipe(params)
    }
    await expect(
      showEverySection(contextOf(device), TITLES, 'phone')
    ).rejects.toThrow(
      new CheckpointFailure(
        'The app was left while dragging the component screen: test.launcher is in front'
      )
    )
    expect(dragsOf(device)).toHaveLength(1)
  })

  it('needs the screen size', async () => {
    await expect(
      showEverySection(contextOf(makeFakeDevice()), TITLES, 'phone')
    ).rejects.toThrow(new HarnessError('The device gave no screen size'))
  })
})

describe('waitForFieldText', () => {
  const screenOf = (field: string, held: string): FakeDevice =>
    makeFakeDevice({
      elements: [
        { id: 'appSimple.held', text: held },
        { id: 'appSimple.textInput', text: field }
      ]
    })

  it('passes once the field and the app hold the text', async () => {
    const device = screenOf('abc', '[abc]')
    await waitForFieldText(contextOf(device), 'appSimple', 'abc', 'phone')
    expect(device.steps()).toEqual(['hierarchy'])
  })

  it('fails with what each holds when one lacks a letter', async () => {
    for (const [field, held] of [
      ['ab', '[abc]'],
      ['abc', '[ab]']
    ]) {
      await expect(
        waitForFieldText(
          contextOf(screenOf(field, held)),
          'appSimple',
          'abc',
          'phone',
          async () => {}
        )
      ).rejects.toThrow(
        new CheckpointFailure(
          `No appSimple with the text "abc" within 14 s: the field shows "${field}" and the app holds "${held}"`
        )
      )
    }
  })
})

describe.each<[string, typeof launchCameraUnasked]>([
  ['camera', launchCameraUnasked],
  ['contacts', launchContactsUnasked]
])('a launch with %s unasked', (permission, launch) => {
  it.each(['ios', 'android'])(
    'names the permission, and never clears the app, on %s',
    async platform => {
      const device = makeFakeDevice({ screen: [WELCOME_TEXT] })
      const ctx = { ...contextOf(device), platform: () => platform }
      await launch(ctx as unknown as EdgeE2eContext, 'phone')
      const unset = { appId: APP, permissions: { [permission]: 'unset' } }
      expect(device.log).toEqual([
        { command: 'killApp', params: { appId: APP } },
        { command: 'setPermissions', params: unset },
        { command: 'launchApp', params: unset },
        {
          command: 'assertVisible',
          params: { text: WELCOME_TEXT, timeout: 30000 }
        }
      ])
    }
  )

  it('fails when the welcome screen never shows', async () => {
    const device = makeFakeDevice()
    await expect(launch(contextOf(device), 'phone')).rejects.toMatchObject({
      code: 'COMMAND_FAILED'
    })
  })
})

describe('appName', () => {
  it("names the role's app as the phone does", () => {
    const apps: Record<string, string> = {
      phone: DEVELOP_APP_ID,
      other: PRODUCTION_APP_ID
    }
    const ctx = {
      app: (role: string) => apps[role]
    } as unknown as EdgeE2eContext
    expect(appName(ctx, 'phone')).toBe('Edge Develop')
    expect(appName(ctx, 'other')).toBe('Edge')
  })
})

describe('openSettings', () => {
  it('opens Settings only, with no row', async () => {
    const device = makeFakeDevice({ screen: ['Settings'] })
    await openSettings(contextOf(device), 'phone')
    expect(device.steps()).toEqual(['tapOn Settings', 'waitForAnimationToEnd'])
  })

  it("scrolls to a row below the fold with Settings' own wait, and taps it there", async () => {
    const device = makeFakeDevice({ screen: ['Settings', 'Default Currency'] })
    await openSettings(contextOf(device), 'phone', 'Default Currency')
    expect(device.steps()).toEqual([
      'tapOn Settings',
      'waitForAnimationToEnd',
      'scrollUntilVisible Default Currency',
      'tapOn Default Currency'
    ])
    const scroll = device.log.find(
      ({ command }) => command === 'scrollUntilVisible'
    )
    expect(scroll?.params).toEqual({
      element: { text: 'Default Currency' },
      direction: 'DOWN',
      timeout: SETTINGS_SCROLL_MS
    })
  })

  it("rests the list at its end before it taps a row at the foot, clear of Android's bar", async () => {
    const device = makeFakeDevice({ screen: ['Settings', 'Export Logs'] })
    await openSettings(contextOf(device), 'phone', 'Export Logs', {
      atFoot: true
    })
    expect(device.steps()).toEqual([
      'tapOn Settings',
      'waitForAnimationToEnd',
      'scrollUntilVisible Export Logs',
      ...Array.from({ length: SCROLLS_TO_END }, () => 'scroll DOWN'),
      'waitForAnimationToEnd',
      'tapOn Export Logs'
    ])
  })
})

describe('openPasswordSignIn', () => {
  it("taps the sign-in link's text, then its id when the text is missing", async () => {
    const byText = makeFakeDevice({
      screen: ['Already have an account? Sign in']
    })
    await openPasswordSignIn(contextOf(byText), 'phone')
    expect(byText.steps()).toEqual(['tapOn Already have an account? Sign in'])

    const byId = makeFakeDevice({ screen: ['alreadyHaveAccountButton'] })
    await openPasswordSignIn(contextOf(byId), 'phone')
    expect(byId.steps()).toContain('tapOn alreadyHaveAccountButton')
  })
})

describe('endQuoteSearch', () => {
  it('waits for the search to end, then answers the error card from one read', async () => {
    const device = makeFakeDevice({
      screen: ['Exchange', EXCHANGE_ERROR, 'thornode: 503', 'Next']
    })
    expect(await endQuoteSearch(contextOf(device), 'phone')).toEqual([
      EXCHANGE_ERROR,
      'thornode: 503'
    ])
    expect(device.steps()).toEqual([
      `assertNotVisible ${QUOTE_SEARCH_TITLE}`,
      'waitForAnimationToEnd',
      'hierarchy'
    ])
    expect(device.log[0].params).toEqual({
      text: QUOTE_SEARCH_TITLE,
      timeout: QUOTE_SEARCH_MS
    })
  })

  it('finds a card whose title and message share one label', async () => {
    const card = `${EXCHANGE_ERROR}, thornode: 503`
    const device = makeFakeDevice({ screen: [card, 'Next'] })
    expect(await endQuoteSearch(contextOf(device), 'phone')).toEqual([
      card,
      'Next'
    ])
  })

  it('answers undefined when the search ends anywhere else', async () => {
    const device = makeFakeDevice({
      screen: ['Confirm Quote', 'Slide to Confirm']
    })
    expect(await endQuoteSearch(contextOf(device), 'phone')).toBeUndefined()
  })

  it('fails as the step did while the search goes on', async () => {
    const device = makeFakeDevice({ screen: [QUOTE_SEARCH_TITLE] })
    await expect(
      endQuoteSearch(contextOf(device), 'phone')
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
    expect(device.steps()).not.toContain('hierarchy')
  })

  it("lets the screen read's own error through", async () => {
    const device = makeFakeDevice({
      screen: [EXCHANGE_ERROR],
      faults: { hierarchy: 'DEVICE_LOST' }
    })
    await expect(
      endQuoteSearch(contextOf(device), 'phone')
    ).rejects.toMatchObject({ code: 'DEVICE_LOST' })
  })
})

describe('dismissModals', () => {
  const taps = (device: FakeDevice): unknown[] =>
    device.log
      .filter(({ command }) => command === 'tapOn')
      .map(({ params }) => {
        const { text, below, optional } = params as Record<string, unknown>
        return { text, below, optional }
      })

  it('declines notifications with Cancel by default', async () => {
    const device = makeFakeDevice()
    await dismissModals(contextOf(device))
    expect(taps(device)).toEqual([
      {
        text: 'Cancel',
        below: { text: 'Security is Our Priority' },
        optional: true
      },
      {
        text: 'Dismiss',
        below: { text: 'How Did You Discover Edge?' },
        optional: true
      },
      {
        text: 'Not Now',
        below: { text: 'Claim Your Web3 Handle' },
        optional: true
      }
    ])
    const declined = makeFakeDevice()
    await dismissModals(contextOf(declined), undefined, {
      notifications: 'cancel'
    })
    expect(taps(declined)).toEqual(taps(device))
  })

  it("grants notifications: Enable, then the phone's Allow, by its whole label", async () => {
    const device = makeFakeDevice()
    await dismissModals(contextOf(device), 'phone', { notifications: 'enable' })
    expect(taps(device)).toEqual([
      // By its whole label, not the 2FA card's "Enable Two-Factor …":
      {
        text: '^Enable$',
        below: { text: 'Security is Our Priority' },
        optional: true
      },
      // A phone matches an anchored `text` as a regular expression:
      { text: '^Allow$', below: undefined, optional: true },
      {
        text: 'Dismiss',
        below: { text: 'How Did You Discover Edge?' },
        optional: true
      },
      {
        text: 'Not Now',
        below: { text: 'Claim Your Web3 Handle' },
        optional: true
      }
    ])
  })
})

describe('withBitcoinAlert', () => {
  /**
   * A phone on a reused stack. `roles` has every role the rig asked the
   * context for.
   */
  function alertContext(opts?: FakePushStackOptions): {
    ctx: EdgeE2eContext
    device: FakeDevice
    stack: FakePushStack
    roles: Set<string | undefined>
    logs: string[]
  } {
    const device = makeFakeDevice({
      screen: [
        WELCOME_TEXT,
        SIGN_IN_TEXT,
        'usernameFormField.textInput',
        'passwordFormField.textInput'
      ]
    })
    const stack = makeFakePushStack(device, opts)
    const roles = new Set<string | undefined>()
    const logs: string[] = []
    const asked =
      <T>(answer: T) =>
      (role?: string): T => {
        roles.add(role)
        return answer
      }
    const ctx = {
      device: asked(device),
      platform: asked('android'),
      app: asked(APP),
      account: () => PUSH_ACCOUNT,
      stack: { control: stack.control },
      log: (line: string) => logs.push(line)
    } as unknown as EdgeE2eContext
    return { ctx, device, stack, roles, logs }
  }

  /** What the stack is told when Bitcoin moves by twice its 3% threshold. */
  const MOVED = {
    rates: {
      ...WALLET_PRICES,
      overrides: [
        { rate: 10600, pluginId: 'bitcoin', tokenId: null },
        ...WALLET_PRICES.overrides
      ]
    }
  }

  it("hands over this launch's device, never an earlier run's, with Edge in the background", async () => {
    const { ctx, device, stack, roles, logs } = alertContext()
    const { calls, stepsAtMove } = stack
    const sent: SentAlert[] = []
    let callsAtSend: unknown[] = []
    await withBitcoinAlert(ctx, 'receiver', WALLET_PRICES, async alert => {
      sent.push(alert)
      callsAtSend = [...calls]
      expect(device.steps().slice(-1)).toEqual(['pressKey Home'])
      expect(await alert.readPublish()).toBe('Send to device: mine\n')
    })
    expect(sent.map(({ deviceId }) => deviceId)).toEqual(['mine'])
    expect(logs[0]).toContain('price alert mine-bitcoin on device mine')
    expect(logs).toContain('push-publish log:\nSend to device: mine\n')
    // This run's part of the log, not the earlier run's before it:
    expect(logs).toContain('push-price-change log:\nSending price change\n')
    // The login's sheet and the phone's prompt were both answered yes:
    const signedIn = stepsAtMove.slice(0, stepsAtMove.indexOf('pressKey Home'))
    expect(signedIn.filter(step => /\b(Enable|Allow)\b/.test(step))).toEqual([
      'tapOn ^Enable$',
      'tapOn ^Allow$'
    ])
    // Edge was in the background before the price moved:
    expect(stepsAtMove.slice(-1)).toEqual(['pressKey Home'])
    // Every step is on the role's own phone:
    expect([...roles]).toEqual(['receiver'])

    // The earlier prices are stored before the price moves, and both are
    // undone only after `onSent`:
    const ids = expect.any(Array)
    expect(callsAtSend).toEqual([
      { rates: WALLET_PRICES },
      { put: RATES_DATA, ids },
      MOVED
    ])
    const { ids: stored } = calls[1] as { ids: string[] }
    expect(stored.length).toBeGreaterThan(0)
    expect(calls.slice(3)).toEqual([
      { remove: RATES_DATA, ids: stored },
      { rates: null }
    ])
  })

  it('cleans up, and keeps the error, when onSent throws', async () => {
    const { ctx, device, stack } = alertContext()
    const { calls } = stack
    let stepsAtSend = 0
    await expect(
      withBitcoinAlert(ctx, 'receiver', WALLET_PRICES, async () => {
        stepsAtSend = device.steps().length
        throw new Error('no modal')
      })
    ).rejects.toThrow('no modal')
    // The notifications are put away, then the stack is as it was:
    expect(device.steps().slice(stepsAtSend)).toEqual(['pressKey Home'])
    const { ids } = calls[1] as { ids: string[] }
    expect(calls.slice(3)).toEqual([
      { remove: RATES_DATA, ids },
      { rates: null }
    ])
  })

  it('refuses a threshold that is not a number, and moves no price', async () => {
    const { ctx, stack } = alertContext({ hourlyChange: '3' })
    await expect(
      withBitcoinAlert(ctx, 'receiver', WALLET_PRICES, async () => {})
    ).rejects.toThrow('Expected a number, got "3" at .hourlyChange')
    expect(stack.calls).toEqual([{ rates: WALLET_PRICES }, { rates: null }])
  })

  it('fails, and cleans up, for a push the price-change daemon did not decide on', async () => {
    const { ctx, stack } = alertContext({
      logs: { 'push-price-change': 'started\n' }
    })
    const { calls } = stack
    let sent = false
    const error = await withBitcoinAlert(
      ctx,
      'receiver',
      WALLET_PRICES,
      async () => {
        sent = true
      }
    ).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as Error).message).toBe(
      'The price-change daemon logged no "Sending price change":\nstarted\n'
    )
    expect(sent).toBe(false)
    const { ids } = calls[1] as { ids: string[] }
    expect(calls.slice(3)).toEqual([
      { remove: RATES_DATA, ids },
      { rates: null }
    ])
  })
})

describe('openNotificationsShowing', () => {
  const PUSH_TEXT = 'Bitcoin is up'
  const step = (command: string, params: unknown): unknown => ({
    command,
    params
  })
  const look = (...texts: string[]): unknown => step('look', texts)
  const HOME = step('pressKey', { key: 'Home' })
  const SETTLED = step('waitForAnimationToEnd', {})
  const DOWN = step('swipe', { start: '50%, 0%', end: '50%, 70%' })
  const DOWN_IOS = step('swipe', { start: '10%, 0%', end: '10%, 70%' })
  const UP_IOS = step('swipe', { start: '50%, 99%', end: '50%, 20%' })

  /**
   * Looks for the push on a phone whose reads, of the shade and of the home
   * screen alike, show `looks` in turn and then the last one again, letting
   * `ms` pass.
   */
  const showOn = async (
    platform: 'android' | 'ios',
    ms: number,
    looks: string[][]
  ): Promise<{ steps: unknown[]; waited: number; logs: string[] }> => {
    const device = makeFakeDevice()
    let reads = 0
    device.hierarchy = async () => {
      const texts = looks[Math.min(reads++, looks.length - 1)]
      device.log.push({ command: 'look', params: texts })
      return { children: texts.map(text => ({ text })) }
    }
    const roles = new Set<string | undefined>()
    const asked =
      <T>(answer: T) =>
      (role?: string): T => {
        roles.add(role)
        return answer
      }
    const logs: string[] = []
    const ctx = {
      ...contextOf(device, logs),
      device: asked(device),
      platform: asked(platform)
    } as unknown as EdgeE2eContext
    const started = Date.now()
    let waited = -1
    const done = openNotificationsShowing(ctx, '.*is up.*', 'receiver').then(
      () => {
        waited = Date.now() - started
      }
    )
    await jest.advanceTimersByTimeAsync(ms)
    await done
    // Every step is on the role's own phone:
    expect([...roles]).toEqual(['receiver'])
    return { steps: device.log, waited, logs }
  }

  it('opens the shade again at once when no banner shows the text', async () => {
    const looks = [[PUSH_TEXT], [], [PUSH_TEXT]]
    const { steps, waited } = await showOn('android', 0, looks)
    expect(waited).toBe(0)
    expect(steps).toEqual([
      DOWN,
      SETTLED,
      look(PUSH_TEXT),
      HOME,
      // The home screen has no banner:
      look(),
      DOWN,
      SETTLED,
      look(PUSH_TEXT)
    ])
  })

  it('opens the shade again only once the banner has left, and no later', async () => {
    const { steps, waited } = await showOn('ios', 13000, [
      ['Software Update'],
      [PUSH_TEXT],
      [PUSH_TEXT],
      [PUSH_TEXT],
      ['Edge'],
      [PUSH_TEXT]
    ])
    // One look at the shade later, then two at the banner:
    expect(waited).toBe(10000 + 2000)
    expect(steps).toEqual([
      DOWN_IOS,
      SETTLED,
      look('Software Update'),
      // An iPhone's Notification Center goes back up before the next look:
      UP_IOS,
      HOME,
      DOWN_IOS,
      SETTLED,
      look(PUSH_TEXT),
      UP_IOS,
      HOME,
      look(PUSH_TEXT),
      look(PUSH_TEXT),
      look('Edge'),
      DOWN_IOS,
      SETTLED,
      look(PUSH_TEXT)
    ])
  })

  it('goes on looking when the shade opens again without the text', async () => {
    const { steps, waited, logs } = await showOn('android', 10000, [
      [PUSH_TEXT],
      [],
      ['Software Update'],
      [PUSH_TEXT],
      [],
      [PUSH_TEXT]
    ])
    expect(waited).toBe(10000)
    expect(steps).toEqual([
      DOWN,
      SETTLED,
      look(PUSH_TEXT),
      HOME,
      look(),
      DOWN,
      SETTLED,
      look('Software Update'),
      HOME,
      DOWN,
      SETTLED,
      look(PUSH_TEXT),
      HOME,
      look(),
      DOWN,
      SETTLED,
      look(PUSH_TEXT)
    ])
    expect(logs).toEqual([])
  })

  it.each<[string, string, unknown, string[]]>([
    ['a banner that never goes', PUSH_TEXT, look(PUSH_TEXT), []],
    // Only a shade read without the text is said to lack it:
    [
      'a text that never shows',
      'Software Update',
      HOME,
      ['no ".*is up.*" in the shade after 120 s']
    ]
  ])(
    'leaves the shade open at its deadline, after %s',
    async (_name, shown, last, said) => {
      const { steps, waited, logs } = await showOn('android', 120000, [[shown]])
      expect(waited).toBe(120000)
      expect(logs).toEqual(said)
      expect(steps.slice(-4)).toEqual([last, DOWN, SETTLED, look(shown)])
    }
  )
})

describe('cleanUp', () => {
  it('runs every step and throws the first failure after a body that passed', async () => {
    const logs: string[] = []
    const ran: string[] = []
    const step = (name: string, fails: boolean) => async (): Promise<void> => {
      ran.push(name)
      if (fails) throw new Error(`${name} failed`)
    }
    await expect(
      cleanUp(contextOf(makeFakeDevice(), logs), true, [
        step('first', true),
        step('second', true),
        step('third', false)
      ])
    ).rejects.toThrow('first failed')
    expect(ran).toEqual(['first', 'second', 'third'])
    expect(logs).toEqual([
      'cleanup failed: first failed',
      'cleanup failed: second failed'
    ])
  })
})

describe('openNotification', () => {
  it('fails for an iPhone notification the hierarchy gives no box', async () => {
    const text = 'is up'
    const device = makeFakeDevice({ screen: [text] })
    const ctx: EdgeE2eContext = { ...contextOf(device), platform: () => 'ios' }
    const error = await openNotification(ctx, text).catch(
      (error: unknown) => error
    )
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as Error).message).toBe(
      'The hierarchy gives no bounds for the notification "is up"'
    )
    expect(device.steps()).not.toContain('swipe')
  })

  const PUSH_TEXT = 'Bitcoin is up'
  const PATTERN = '.*is up.*'
  /** An iPhone's cell for the push; its age changes while it is listed. */
  const cell = (age: string): HierarchyNode => ({
    id: 'ListCell',
    text: `EDGE, ${age}, ${PUSH_TEXT}`,
    bounds: { x: 14, y: 645, width: 365, height: 79 }
  })
  /** The app's modal, whose message holds the push's text. */
  const modal: HierarchyNode = {
    id: `${PUSH_TEXT} Buy?`,
    text: `${PUSH_TEXT} Buy?`
  }

  /** Opens the push on an iPhone that shows `looks` in turn after the swipe. */
  const openOnIphone = async (
    looks: HierarchyNode[]
  ): Promise<{ reads: number; error: unknown }> => {
    const device = makeFakeDevice({ screen: [PATTERN] })
    let swiped = false
    let reads = 0
    const swipe = device.swipe
    device.swipe = async params => {
      swiped = true
      return await swipe(params)
    }
    device.hierarchy = async () => ({
      children: [
        swiped ? looks[Math.min(reads++, looks.length - 1)] : cell('now')
      ]
    })
    const ctx: EdgeE2eContext = { ...contextOf(device), platform: () => 'ios' }
    const done = openNotification(ctx, PATTERN).catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(15000)
    const error = await done
    expect(device.steps().filter(step => step === 'swipe')).toHaveLength(1)
    return { reads, error }
  }

  it("takes the app's modal, which holds the push's text, for an opened notification", async () => {
    expect(await openOnIphone([modal])).toEqual({ reads: 1, error: undefined })
  })

  it('leaves an app that crashed on opening it to the caller', async () => {
    const home = { id: 'Edge', text: 'Edge' }
    expect(await openOnIphone([home])).toEqual({ reads: 1, error: undefined })
  })

  it('waits while Notification Center is still leaving', async () => {
    expect(await openOnIphone([cell('now'), modal])).toEqual({
      reads: 2,
      error: undefined
    })
  })

  it('blames the harness when the swipe opened nothing', async () => {
    const { error } = await openOnIphone([cell('now'), cell('1m ago')])
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as Error).message).toBe(
      'The swipe did not open the notification ".*is up.*": Notification Center still shows it after 15 s'
    )
  })
})

describe('the CLI rigs', () => {
  const cliCtx = (
    answers: Array<{
      code: number
      stdout?: string
      stderr?: string
      killed?: boolean
    }>
  ): { ctx: EdgeE2eContext; calls: string[][] } => {
    const calls: string[][] = []
    // The runner's side answers each raw result in turn; `callCli` shapes it
    // as `ctx.cli` does:
    const runner: CliRunner = {
      run: async args => {
        calls.push(args)
        const {
          code,
          stdout = '',
          stderr = '',
          killed
        } = answers.shift() ?? { code: 0, stdout: '{}' }
        return { code, stdout, stderr, ...(killed == null ? {} : { killed }) }
      }
    }
    const ctx = {
      cli: async (args: string[], opts?: CliOptions) =>
        await callCli(runner, args, opts ?? {}, () => {})
    } as unknown as EdgeE2eContext
    return { ctx, calls }
  }
  const asOkAnswer = asObject({ ok: asBoolean })

  it('answers the cleaned JSON of a call that succeeds', async () => {
    const { ctx } = cliCtx([{ code: 0, stdout: '{"ok":true}' }])
    expect(await cliOk(ctx, ['logout'], asOkAnswer)).toEqual({ ok: true })
  })

  it('fails a call that answers no JSON, or JSON of another shape', async () => {
    await expect(
      cliOk(cliCtx([{ code: 0, stdout: 'ok' }]).ctx, ['logout'], asOkAnswer)
    ).rejects.toThrow(
      new CheckpointFailure('edge-cli logout exited 0 without a JSON answer')
    )
    await expect(
      cliOk(
        cliCtx([{ code: 0, stdout: '{"ok":1}' }]).ctx,
        ['logout'],
        asOkAnswer
      )
    ).rejects.toThrow(/edge-cli logout answered an unexpected shape/)
  })

  it("fails a call that exits nonzero, with the CLI's error envelope", async () => {
    // The CLI prints its envelope to stderr as pretty JSON:
    const envelope = JSON.stringify(
      { error: { code: 'AUTH', message: 'Bad password', status: 401 } },
      null,
      2
    )
    await expect(
      cliOk(
        cliCtx([{ code: 3, stderr: envelope }]).ctx,
        ['account-info'],
        asOkAnswer
      )
    ).rejects.toThrow(
      new CheckpointFailure(
        'edge-cli account-info exited 3: AUTH: Bad password'
      )
    )
    // A usage error's envelope is followed by the command's usage:
    const usage = `${JSON.stringify(
      { error: { code: 'USAGE', message: 'Missing --username', status: 400 } },
      null,
      2
    )}\nUsage: edge-cli login-with-password --username <name>\n`
    await expect(
      cliOk(
        cliCtx([{ code: 2, stderr: usage }]).ctx,
        ['login-with-password'],
        asOkAnswer
      )
    ).rejects.toThrow(
      'edge-cli login-with-password exited 2, a usage error: USAGE: Missing --username'
    )
    await expect(
      cliOk(cliCtx([{ code: 1, stdout: 'boom\nmore' }]).ctx, ['x'], asOkAnswer)
    ).rejects.toThrow(new CheckpointFailure('edge-cli x exited 1: boom'))
    await expect(
      cliOk(cliCtx([{ code: 1 }]).ctx, ['x'], asOkAnswer)
    ).rejects.toThrow(new CheckpointFailure('edge-cli x exited 1'))
  })
  it('fails the product for an engine that did not boot or closed a call', async () => {
    const said = (code: string, message: string, status: number): string =>
      JSON.stringify({ error: { code, message, status } }, null, 2)
    const cases: Array<[number, string, string]> = [
      [
        7,
        said('ENGINE_UNAVAILABLE', 'The engine did not start', 503),
        'edge-cli x exited 7: ENGINE_UNAVAILABLE: The engine did not start'
      ],
      [
        6,
        said('CONNECTION_CLOSED', 'The engine closed the connection', 502),
        'edge-cli x exited 6: CONNECTION_CLOSED: The engine closed the connection'
      ],
      [
        6,
        said('REQUEST_TIMEOUT', 'The engine did not answer', 504),
        'edge-cli x exited 6: REQUEST_TIMEOUT: The engine did not answer'
      ]
    ]
    // A warning the client printed before the envelope:
    cases.push([
      6,
      `[edge-cli] Warning: engine locale is en_US, not fr_FR\n${said(
        'CONNECTION_CLOSED',
        'The engine closed the connection',
        502
      )}`,
      'edge-cli x exited 6: CONNECTION_CLOSED: The engine closed the connection'
    ])
    for (const [code, stderr, text] of cases) {
      const error = await cliOk(
        cliCtx([{ code, stderr }]).ctx,
        ['x'],
        asOkAnswer
      ).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect((error as Error).message).toBe(text)
    }
  })

  it('names a Node crash by its error line, not the frame Node prints first', async () => {
    const stderr = [
      'node:internal/modules/cjs/loader:1568',
      '  throw err;',
      '  ^',
      '',
      "Error: Cannot find module 'cleaners'",
      'Require stack:'
    ].join('\n')
    await expect(
      cliOk(cliCtx([{ code: 1, stderr }]).ctx, ['x'], asOkAnswer)
    ).rejects.toThrow(
      "edge-cli x exited 1: Error: Cannot find module 'cleaners'"
    )
  })

  it('makes a killed call, a usage error and an unreachable stack harness errors', async () => {
    for (const [answer, text] of [
      [{ code: 1, killed: true }, 'edge-cli x was killed at its time limit'],
      [{ code: 2 }, 'edge-cli x exited 2, a usage error'],
      [{ code: 6 }, 'edge-cli x exited 6, a network error'],
      [
        {
          code: 6,
          stderr: JSON.stringify({
            error: { code: 'NETWORK_ERROR', message: 'No answer', status: 503 }
          })
        },
        'edge-cli x exited 6, a network error: NETWORK_ERROR: No answer'
      ]
    ] as const) {
      const error = await cliOk(cliCtx([answer]).ctx, ['x'], asOkAnswer).catch(
        (error: unknown) => error
      )
      expect(error).toBeInstanceOf(HarnessError)
      expect((error as Error).message).toBe(text)
    }
  })

  it('names unloaded wallets by plugin, else by type', async () => {
    const { ctx } = cliCtx([
      {
        code: 0,
        stdout: JSON.stringify({
          unloadedWallets: [
            {
              pluginId: 'bitcoin',
              walletType: 'wallet:bitcoin',
              pluginRegistered: true
            },
            {
              pluginId: null,
              walletType: 'wallet:zcash',
              pluginRegistered: false
            },
            { pluginId: null, walletType: '', pluginRegistered: false }
          ]
        })
      }
    ])
    const error = await cliWalletNames(ctx).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect((error as Error).message).toBe(
      'edge-cli could not load bitcoin, wallet:zcash, unknown wallets'
    )
  })

  it('blames the setup, not the app, for a plugin the CLI has off', async () => {
    const { ctx, calls } = cliCtx([
      { code: 0, stdout: JSON.stringify({ plugins: ['bitcoin'] }) }
    ])
    const error = await cliRequirePlugins(ctx, ['bitcoin', 'ethereum']).catch(
      (error: unknown) => error
    )
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as Error).message).toBe(
      "edge-cli has no ethereum plugin on: turn it on in this checkout's config.json corePlugins, unless the CLI never loads it (CLI_DISABLED_PLUGINS in src/cli/engine/makeCoreContext.ts) or src/util/corePluginsTable.ts keeps it off"
    )
    expect(calls).toEqual([['engine-config']])
    await expect(
      cliRequirePlugins(
        cliCtx([{ code: 0, stdout: '{"plugins":["bitcoin","ethereum"]}' }]).ctx,
        ['bitcoin', 'ethereum']
      )
    ).resolves.toBeUndefined()
  })

  it('names each loaded wallet, an unnamed one as empty', async () => {
    const { ctx, calls } = cliCtx([
      { code: 0, stdout: '{"unloadedWallets":[]}' },
      {
        code: 0,
        stdout: JSON.stringify({
          currencyWallets: [{ name: 'My Bitcoin' }, { name: null }]
        })
      }
    ])
    expect(await cliWalletNames(ctx)).toEqual(['My Bitcoin', ''])
    expect(calls).toEqual([['wait-for-all-wallets'], ['currency-wallets']])
  })

  it('fails an answer without its list, rather than reading it as empty', async () => {
    const { ctx } = cliCtx([{ code: 0, stdout: '{}' }])
    await expect(cliWalletNames(ctx)).rejects.toThrow(
      /wait-for-all-wallets answered an unexpected shape/
    )
  })

  describe('the peer', () => {
    const account = { username: 'alice', password: 'a-long-password' }
    const refusal = (code: string): { code: number; stderr: string } => ({
      code: 3,
      stderr: JSON.stringify(
        { error: { code, message: 'no', status: 403 } },
        null,
        2
      )
    })

    it('reads its login id before it signs out, then forgets that login', async () => {
      const info = { loggedIn: true, otpEnabled: false, rootLoginId: 'abc' }
      const { ctx, calls } = cliCtx([
        { code: 0, stdout: JSON.stringify(info) },
        { code: 0, stdout: '{"ok":true}' },
        { code: 0, stdout: '{"ok":true}' }
      ])
      await peerForget(ctx)
      expect(calls).toEqual([
        ['account-info'],
        ['logout'],
        ['forget-account', '--root-login-id=abc']
      ])
    })

    it('takes only a refusal for want of the 2FA key as refused', async () => {
      const refused = cliCtx([refusal('OTP_REQUIRED')])
      await peerLoginRefused(refused.ctx, account)
      expect(refused.calls).toEqual([
        ['login-with-password', '--username=alice']
      ])

      await expect(
        peerLoginRefused(cliCtx([{ code: 0, stdout: '{}' }]).ctx, account)
      ).rejects.toThrow(
        new CheckpointFailure(
          'edge-cli login-with-password signed in without the 2FA key of an account with 2FA on'
        )
      )
      const wrong = cliCtx([refusal('PASSWORD_ERROR')])
      await expect(peerLoginRefused(wrong.ctx, account)).rejects.toThrow(
        new CheckpointFailure(
          'edge-cli login-with-password exited 3: PASSWORD_ERROR: no'
        )
      )
      // The answer it has is judged, with no second login:
      expect(wrong.calls).toHaveLength(1)
      // The code alone is not enough: the CLI files a 2FA refusal under 3.
      await expect(
        peerLoginRefused(
          cliCtx([{ ...refusal('OTP_REQUIRED'), code: 1 }]).ctx,
          account
        )
      ).rejects.toThrow(CheckpointFailure)
    })

    it('blames the harness for a login that was killed or got no answer', async () => {
      await expect(
        peerLoginRefused(
          cliCtx([{ ...refusal('OTP_REQUIRED'), killed: true }]).ctx,
          account
        )
      ).rejects.toThrow(HarnessError)
      await expect(
        peerLoginRefused(
          cliCtx([{ ...refusal('NETWORK_ERROR'), code: 6 }]).ctx,
          account
        )
      ).rejects.toThrow(HarnessError)
    })

    it('gives the password and the key in the environment alone', async () => {
      const calls: Array<{ args: string[]; opts?: CliOptions }> = []
      const ctx = {
        cli: async (args: string[], opts?: CliOptions) => {
          calls.push({ args, opts })
          return { code: 0, stdout: '{}', stderr: '', json: {} }
        }
      } as unknown as EdgeE2eContext
      await cliSignIn(ctx, account, FAKE_KEY)
      expect(calls).toEqual([
        {
          args: ['login-with-password', '--username=alice'],
          opts: {
            env: {
              EDGE_CLI_PASSWORD: 'a-long-password',
              EDGE_CLI_OTP_KEY: FAKE_KEY
            }
          }
        }
      ])
    })
  })
})

describe('readUntil', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('looks once more when its first read outlasts the wait', async () => {
    const device = makeFakeDevice()
    let reads = 0
    device.hierarchy = async () => {
      reads += 1
      // The first read started before the change, and stalled:
      const text = reads === 1 ? 'old' : 'new'
      if (reads === 1) jest.setSystemTime(Date.now() + 60000)
      return { text }
    }
    const read = async (wanted: string): Promise<string | undefined> => {
      reads = 0
      return await settle(
        readUntil(
          device,
          30000,
          ({ text }) => (text === wanted ? text : undefined),
          1000
        )
      )
    }
    expect(await read('new')).toBe('new')
    expect(await read('never')).toBeUndefined()
    expect(reads).toBe(2)
  })
})

describe('the 2FA rigs', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  /** What a rig left behind, none of which may hold the key. */
  const traces = (
    device: FakeDevice,
    logs: string[],
    error?: unknown
  ): string => JSON.stringify([device.log, logs, String(error)])

  it("unlocks Settings with the password, in its modal's own field", async () => {
    const { device } = makeFakeTwoFactor({ start: 'settings' })
    await unlockSettings(contextOf(device), 'a-long-password')
    expect(device.inputs).toEqual([
      { field: 'textInputModal.textInput', text: 'a-long-password' }
    ])
    expect(device.steps()).toEqual([
      'tapOn Tap to Unlock Account Settings',
      'tapOn textInputModal.textInput',
      'inputText a-long-password',
      'pressKey Enter',
      'assertVisible Tap to Lock Account Settings',
      'waitForAnimationToEnd'
    ])
  })

  it('scrolls up to the unlocked row when the modal leaves the scene scrolled past it', async () => {
    const { device } = makeFakeTwoFactor({
      start: 'settings',
      unlock: 'scrolled'
    })
    await unlockSettings(contextOf(device), 'a-long-password')
    expect(device.steps()).toEqual([
      'tapOn Tap to Unlock Account Settings',
      'tapOn textInputModal.textInput',
      'inputText a-long-password',
      'pressKey Enter',
      'assertVisible Tap to Lock Account Settings',
      'scrollUntilVisible Tap to Lock Account Settings',
      'waitForAnimationToEnd'
    ])
    const scroll = device.log.find(
      ({ command }) => command === 'scrollUntilVisible'
    )
    expect(scroll?.params).toMatchObject({ direction: 'UP' })
    expect(device.screen).toContain('Tap to Lock Account Settings')
  })

  it('fails the app when the rows stay locked, after looking above them too', async () => {
    const { device } = makeFakeTwoFactor({
      start: 'settings',
      unlock: 'locked'
    })
    const error = await unlockSettings(
      contextOf(device),
      'a-long-password'
    ).catch((error: unknown) => error)
    expect(isCommandFailure(error)).toBe(true)
    expect(device.steps().slice(-2)).toEqual([
      'assertVisible Tap to Lock Account Settings',
      'scrollUntilVisible Tap to Lock Account Settings'
    ])
  })

  it('scrolls nowhere after an error that is not a step failure', async () => {
    const { device } = makeFakeTwoFactor({
      start: 'settings',
      unlock: 'scrolled'
    })
    const fault = new Error('the phone went away')
    device.assertVisible = async () => {
      throw fault
    }
    await expect(
      unlockSettings(contextOf(device), 'a-long-password')
    ).rejects.toBe(fault)
    expect(device.steps()).not.toContain(
      'scrollUntilVisible Tap to Lock Account Settings'
    )
  })

  const KEY_TAP = `tapOn ${KEY_ROW_POINT}`
  /** The calls that cannot fail for what is on the screen, so Mason saves none of it. */
  const safe = (steps: string[]): string[] =>
    steps.filter(step => step !== 'hierarchy' && step !== KEY_TAP)

  it.each([false, true])(
    'reads the key once, and hides it again, with no step that could save it (iPhone: %s)',
    async ios => {
      const { device } = makeFakeTwoFactor({ ios })
      const logs: string[] = []
      expect(await settle(readTwoFactorKey(contextOf(device, logs)))).toBe(
        FAKE_KEY
      )
      expect(device.steps()).toEqual([
        'assertVisible Show 2FA code',
        'waitForAnimationToEnd',
        'hierarchy',
        KEY_TAP,
        'hierarchy',
        'hierarchy',
        KEY_TAP,
        // Two reads in a row without the key:
        'hierarchy',
        'hierarchy'
      ])
      expect(device.screen).toContain('Show 2FA code')
      expect(traces(device, logs)).not.toContain(FAKE_KEY)
    }
  )

  const taps = (device: FakeDevice): number =>
    device.steps().filter(step => step === KEY_TAP).length

  it('taps again to hide the key when the scene swallows a tap', async () => {
    const { device } = makeFakeTwoFactor({ hideFailures: 2 })
    expect(await settle(readTwoFactorKey(contextOf(device)))).toBe(FAKE_KEY)
    expect(taps(device)).toBe(4)
    expect(device.screen).toContain('Show 2FA code')
  })

  it.each([false, true])(
    'taps again to show the key when the scene swallows a tap, with no step that could save it (iPhone: %s)',
    async ios => {
      const { device } = makeFakeTwoFactor({ ios, showFailures: 1 })
      const logs: string[] = []
      expect(await settle(readTwoFactorKey(contextOf(device, logs)))).toBe(
        FAKE_KEY
      )
      const steps = device.steps()
      const hiding = steps.lastIndexOf(KEY_TAP)
      // Two taps to show it, the second only once the first had time to draw:
      expect(steps.slice(0, hiding).filter(step => step === KEY_TAP)).toEqual([
        KEY_TAP,
        KEY_TAP
      ])
      expect(steps.slice(steps.indexOf(KEY_TAP) + 1, hiding)).toEqual([
        'hierarchy',
        'hierarchy',
        'hierarchy',
        'hierarchy',
        KEY_TAP,
        'hierarchy',
        // The hiding tap waits for the second one to draw:
        'hierarchy'
      ])
      expect(safe(steps)).toEqual([
        'assertVisible Show 2FA code',
        'waitForAnimationToEnd'
      ])
      expect(device.screen).toContain('Show 2FA code')
      expect(traces(device, logs)).not.toContain(FAKE_KEY)
    }
  )

  it('taps no more than once per draw while the key never shows', async () => {
    const { device } = makeFakeTwoFactor({ showFailures: Infinity })
    const tappedAt: number[] = []
    const tapOn = device.tapOn.bind(device)
    device.tapOn = async (...args) => {
      tappedAt.push(Date.now())
      return await tapOn(...args)
    }
    await settle(
      readTwoFactorKey(contextOf(device)).catch((error: unknown) => error)
    )
    expect(tappedAt.length).toBeGreaterThan(2)
    for (let i = 1; i < tappedAt.length; ++i) {
      expect(tappedAt[i] - tappedAt[i - 1]).toBeGreaterThanOrEqual(3000)
    }
  })

  it.each([false, true])(
    'taps the key away once when the scene draws each tap late (iPhone: %s)',
    async ios => {
      // A read a second after a tap still shows the scene before it:
      const { device } = makeFakeTwoFactor({ ios, renderMs: 2000 })
      expect(await settle(readTwoFactorKey(contextOf(device)))).toBe(FAKE_KEY)
      expect(taps(device)).toBe(2)
      expect(device.screen).toContain('Show 2FA code')
      expect(device.screen).not.toContain(FAKE_KEY)
    }
  )

  it.each([false, true])(
    'keeps reading while the scene redraws with neither row (iPhone: %s)',
    async ios => {
      const { device } = makeFakeTwoFactor({ ios, redrawReads: 2 })
      expect(await settle(readTwoFactorKey(contextOf(device)))).toBe(FAKE_KEY)
      const steps = device.steps()
      expect(steps.slice(steps.lastIndexOf(KEY_TAP) + 1)).toEqual([
        'hierarchy',
        'hierarchy',
        'hierarchy',
        'hierarchy'
      ])
      expect(device.screen).toContain('Show 2FA code')
    }
  )

  it('taps again when the key comes back after one read without it', async () => {
    const { device } = makeFakeTwoFactor()
    const read = device.hierarchy.bind(device)
    let bounced = false
    device.hierarchy = async () => {
      const tree = await read()
      // A late tap shows the key again just after a read without it:
      if (!bounced && taps(device) === 2) {
        bounced = true
        device.screen.splice(
          0,
          device.screen.length,
          '2FA is enabled',
          'Hide 2FA code',
          FAKE_KEY,
          'Disable 2FA'
        )
      }
      return tree
    }
    expect(await settle(readTwoFactorKey(contextOf(device)))).toBe(FAKE_KEY)
    expect(taps(device)).toBe(3)
    // The read before the bounce does not count toward the two after it:
    const steps = device.steps()
    expect(steps.slice(steps.lastIndexOf(KEY_TAP) + 1)).toEqual([
      'hierarchy',
      'hierarchy'
    ])
    expect(device.screen).toContain('Show 2FA code')
    expect(device.screen).not.toContain(FAKE_KEY)
  })

  it('counts only reads in a row without the key, across a redraw between them', async () => {
    const { device } = makeFakeTwoFactor()
    const read = device.hierarchy.bind(device)
    let after = 0
    device.hierarchy = async () => {
      const tree = await read()
      if (taps(device) < 2) return tree
      // After the hiding tap: "Show", neither row, "Show", "Show".
      after += 1
      if (after !== 2) return tree
      const children = tree.children?.filter(
        node => !/^(Show|Hide) 2FA code$/.test(node.text ?? '')
      )
      return { ...tree, children }
    }
    expect(await settle(readTwoFactorKey(contextOf(device)))).toBe(FAKE_KEY)
    expect(taps(device)).toBe(2)
    expect(after).toBe(4)
    expect(device.screen).toContain('Show 2FA code')
  })

  it('looks once more when a read that started in time outlasts the wait to hide the key', async () => {
    const { device } = makeFakeTwoFactor()
    const read = device.hierarchy.bind(device)
    let after = 0
    device.hierarchy = async () => {
      const tree = await read()
      if (taps(device) < 2) return tree
      after += 1
      // The first read after the hiding tap stalls past the wait:
      if (after === 1) jest.setSystemTime(Date.now() + 60000)
      return tree
    }
    expect(await settle(readTwoFactorKey(contextOf(device)))).toBe(FAKE_KEY)
    expect(after).toBe(2)
    expect(device.steps()).not.toContain(`killApp ${APP}`)
    expect(device.screen).toContain('Show 2FA code')
  })

  it('fails the app when the key never shows, and leaves the app running', async () => {
    const { device } = makeFakeTwoFactor({ showFailures: Infinity })
    const error = await settle(
      readTwoFactorKey(contextOf(device)).catch((error: unknown) => error)
    )
    expect(error).toEqual(
      new CheckpointFailure('The 2FA scene did not show its key within 30 s')
    )
    expect(device.steps()).not.toContain(`killApp ${APP}`)
  })

  it('blames the harness for a row it cannot place', async () => {
    const device = makeFakeDevice({ screen: ['Show 2FA code'] })
    await expect(readTwoFactorKey(contextOf(device))).rejects.toThrow(
      new HarnessError(
        'The hierarchy gives no bounds for the row "Show 2FA code"'
      )
    )
    expect(device.steps().some(step => step.startsWith('tapOn'))).toBe(false)
  })

  it('hides the key after a read that failed, and keeps its error', async () => {
    const { device } = makeFakeTwoFactor()
    const read = device.hierarchy.bind(device)
    let reads = 0
    device.hierarchy = async () => {
      reads += 1
      if (reads === 2) throw new Error('no answer')
      return await read()
    }
    const step = settle(readTwoFactorKey(contextOf(device)))
    await expect(step).rejects.toThrow('no answer')
    expect(device.screen).not.toContain(FAKE_KEY)
    expect(device.screen).toContain('Show 2FA code')
  })

  it('refuses no key, and two, without saying what it read', async () => {
    const other = 'NMLKJIHGFEDCBA76'
    const cases: Array<[string[], Error]> = [
      [[], new CheckpointFailure('The 2FA scene showed no 2FA key')],
      // Not a whole key, and not one's alphabet:
      [
        [`${FAKE_KEY}A`, 'abcdefghijklmn23', 'ABCDEFGHIJKLMN01'],
        new CheckpointFailure('The 2FA scene showed no 2FA key')
      ],
      [
        [FAKE_KEY, other],
        new HarnessError(
          '2 different texts on the 2FA scene look like a 2FA key, so which one is the key is unknown'
        )
      ]
    ]
    for (const [keys, expected] of cases) {
      const { device } = makeFakeTwoFactor({ keys })
      const logs: string[] = []
      const error = await settle(
        readTwoFactorKey(contextOf(device, logs)).catch(
          (error: unknown) => error
        )
      )
      expect(error).toEqual(expected)
      expect(error).toBeInstanceOf(expected.constructor)
      expect(traces(device, logs, error)).not.toContain(FAKE_KEY)
      expect(traces(device, logs, error)).not.toContain(other)
      expect(device.screen).toContain('Show 2FA code')
    }
  })

  it('ends the app, and says why, when the key cannot be hidden', async () => {
    const { device } = makeFakeTwoFactor({ hideFailures: Infinity })
    const logs: string[] = []
    const error = await settle(
      readTwoFactorKey(contextOf(device, logs)).catch((error: unknown) => error)
    )
    const message = 'The 2FA scene did not hide its key within 30 s'
    expect(error).toEqual(new CheckpointFailure(message))
    expect(device.steps().slice(-1)).toEqual([`killApp ${APP}`])
    expect(logs).toEqual([
      `the 2FA key could not be hidden (${message}), so the app is ended on purpose`
    ])
    // Nothing that looks for an element ran while the key showed:
    expect(safe(device.steps())).toEqual([
      'assertVisible Show 2FA code',
      'waitForAnimationToEnd',
      `killApp ${APP}`
    ])
    expect(traces(device, logs, error)).not.toContain(FAKE_KEY)
  })

  it('keeps the first error when the app cannot be ended either', async () => {
    const { device } = makeFakeTwoFactor({ hideFailures: Infinity })
    device.killApp = async () => {
      throw new Error('the phone went away')
    }
    const logs: string[] = []
    const step = settle(readTwoFactorKey(contextOf(device, logs)))
    await expect(step).rejects.toBeInstanceOf(CheckpointFailure)
    expect(logs.slice(-1)).toEqual([
      'the app could not be ended: the phone went away'
    ])
  })

  it("denies the alert, then skips the new password and the new PIN, each by its own scene's text", async () => {
    const { device } = makeFakeTwoFactor()
    device.screen.splice(0, device.screen.length, '^Deny$')
    await denySecurityAlert(contextOf(device))
    expect(device.steps()).toEqual([
      'tapOn ^Deny$',
      'assertVisible Your password is used to encrypt your account',
      'tapOn ^SKIP$',
      'assertVisible Your PIN is a 4 digit code',
      'tapOn ^SKIP$',
      'assertNotVisible Your PIN is a 4 digit code',
      'waitForAnimationToEnd'
    ])
    expect(device.screen).toContain('2FA is enabled')
  })
})

/** The fake's context. */
function settingsPhone(options: FakeSettingsOptions = {}): FakeSettings & {
  ctx: EdgeE2eContext
  logs: string[]
} {
  const fake = makeFakeSettings(options)
  const logs: string[] = []
  const ctx = {
    ...contextOf(fake.device, logs),
    platform: () => options.platform ?? 'android',
    stack: fake.stack
  } as unknown as EdgeE2eContext
  return { ...fake, ctx, logs }
}

/** The same, signed in, with nothing over the app, on a settings scene. */
async function settingsScene(
  rows: string[] = [],
  options: FakeSettingsOptions = {}
): Promise<ReturnType<typeof settingsPhone>> {
  const phone = settingsPhone(options)
  const { ctx, device } = phone
  await launchContactsUnasked(ctx)
  await signInWithPassword(ctx, FRESH_ACCOUNT)
  await dismissModals(ctx)
  await openSideMenu(ctx)
  await openSettings(ctx)
  for (const row of rows) await settle(openSettingsRow(device, row))
  return phone
}

/** A phone that shows these elements and nothing else, whatever is done. */
function stillPhone(
  children: HierarchyNode[],
  { width, height }: { width: number; height: number } = {
    width: 400,
    height: 800
  }
): FakeDevice {
  return makeFakeDevice({
    bounds: { x: 0, y: 0, width, height },
    elements: [
      { id: 'chevronBack', bounds: { x: 10, y: 40, width: 20, height: 20 } },
      ...children
    ] as never
  })
}

const at = (y: number, x = 10): NonNullable<HierarchyNode['bounds']> => ({
  x,
  y,
  width: 50,
  height: 20
})

describe('the settings rigs', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it("reads a switch in Android's form and in an iPhone's", async () => {
    for (const [on, off] of [
      [{ checked: true }, { checked: false }],
      [{ text: '1' }, { text: '0' }]
    ]) {
      const device = stillPhone([
        { text: 'First', bounds: at(200) },
        { type: 'Switch', ...off, bounds: at(200, 320) },
        { text: 'Second', bounds: at(260) },
        { type: 'Switch', ...on, bounds: at(260, 320) }
      ])
      // Each by the switch on the label's own row:
      expect(await readSwitch(device, 'First')).toBe(false)
      expect(await readSwitch(device, 'Second')).toBe(true)
    }
  })

  it('never takes a switch it cannot read as off', async () => {
    const device = stillPhone([
      { text: 'Bare', bounds: at(200) },
      { text: 'Odd', bounds: at(260) },
      { type: 'Switch', text: 'maybe', bounds: at(260, 320) }
    ])
    await expect(readSwitch(device, 'Bare')).rejects.toThrow(
      'The row "Bare" has no switch to read'
    )
    await expect(readSwitch(device, 'Odd')).rejects.toThrow(
      'The switch of "Odd" says neither that it is on nor that it is off'
    )
    for (const row of ['Bare', 'Odd']) {
      await expect(readSwitch(device, row)).rejects.toBeInstanceOf(HarnessError)
    }
  })

  /**
   * A short Android screen: the row lies across the screen's foot, where the
   * phone lists the row, whose label is its text, and not its switch, until
   * a scroll brings it clear.
   */
  function cutRowPhone(): { device: FakeDevice; swipes: () => number } {
    const device = stillPhone([{ text: 'Contacts Access', bounds: at(760) }])
    const clear = stillPhone([
      { text: 'Contacts Access', bounds: at(400) },
      { type: 'Switch', checked: true, bounds: at(400, 320) }
    ])
    let swipes = 0
    const swipe = device.swipe.bind(device)
    device.swipe = async (...args) => {
      swipes += 1
      return await swipe(...args)
    }
    const read = device.hierarchy.bind(device)
    device.hierarchy = async () =>
      swipes > 0 ? await clear.hierarchy() : await read()
    return { device, swipes: () => swipes }
  }

  it('scrolls a row cut by the foot clear before it reads its switch', async () => {
    const { device, swipes } = cutRowPhone()
    expect(await settle(readSwitch(device, 'Contacts Access'))).toBe(true)
    expect(swipes()).toBeGreaterThan(0)
  })

  it('scrolls a row cut by the foot clear before it sets its switch', async () => {
    const { device, swipes } = cutRowPhone()
    expect(await settle(setSwitch(device, 'Contacts Access', true))).toBe(true)
    expect(swipes()).toBeGreaterThan(0)
    expect(device.steps().filter(step => step.startsWith('tapOn'))).toEqual([])
  })

  it('does not tap a switch that is right, and waits out one that spins', async () => {
    const { device, local } = await settingsScene()
    const taps = (): number =>
      device.steps().filter(step => step.startsWith('tapOn')).length
    const before = taps()
    const spam = 'Hide spam transactions'
    expect(await settle(setSwitch(device, spam, true))).toBe(true)
    expect(taps()).toBe(before)
    expect(await settle(setSwitch(device, spam, false))).toBe(true)
    expect(taps()).toBe(before + 1)
    expect(local.spam).toBe(false)
    // Without a state, it turns the switch over and says what it was:
    expect(await settle(setSwitch(device, spam))).toBe(false)
    expect(local.spam).toBe(true)
  })

  it('fails the app when a tapped switch never changes', async () => {
    const { device } = await settingsScene([], { ignores: 'spam' })
    const step = settle(setSwitch(device, 'Hide spam transactions', false))
    await expect(step).rejects.toBeInstanceOf(CheckpointFailure)
  })

  it.each(['android', 'ios'] as const)(
    'scrolls to a row and taps it clear of the header and the foot, on %s',
    async platform => {
      const { device, scene } = await settingsScene([], { platform })
      await settle(openSettingsRow(device, 'Promotion Settings'))
      expect(scene()).toBe('Promotion Settings')
      for (const { params } of device.log.filter(
        ({ command }) => command === 'tapOn'
      )) {
        const { point } = params as { point?: string }
        if (point == null) continue
        const y = Number(point.split(',')[1])
        expect(y).toBeGreaterThan(90)
        expect(y).toBeLessThan(680)
      }
      await settle(openSettingsRow(device, 'Add promotion code'))
      await expect(
        device.assertVisible({ id: 'textInputModal.textInput' })
      ).resolves.toBeDefined()
    }
  )

  it('scrolls up to a row it has passed', async () => {
    const { device, scene } = await settingsScene()
    await settle(readSwitch(device, 'Disable Animations', { clear: true }))
    await settle(
      openSettingsRow(device, 'Privacy Settings', { direction: 'UP' })
    )
    expect(scene()).toBe('Privacy Settings')
  })

  it('names a row that never shows, the app’s failure unless the build has it', async () => {
    const { device } = await settingsScene([], {
      readMs: SLOW_READ_MS
    })
    const missing = settle(readSwitch(device, 'Dogecoin'))
    await expect(missing).rejects.toBeInstanceOf(CheckpointFailure)
    const fromBuild = settle(
      openSettingsRow(device, 'Dogecoin', { fromBuild: 'PIN Re-login' })
    )
    await expect(fromBuild).rejects.toBeInstanceOf(HarnessError)
    await expect(fromBuild).rejects.toThrow('No row "Dogecoin" on the scene')
  })

  it('blames the app for a scene that never opened, whatever the build has', async () => {
    const phone = { readMs: SLOW_READ_MS }
    const privacy = { fromBuild: 'Nym Mixnet' }
    const ways: Array<[FakeSettingsOptions, string]> = [
      [{ crashesOn: 'Privacy Settings' }, 'No settings scene opened'],
      // The tap left the phone on Settings, which has a header too:
      [
        { deadRow: 'Privacy Settings' },
        'The scene with "Nym Mixnet" did not open within 120 s'
      ]
    ]
    for (const [options, message] of ways) {
      const { device } = await settingsScene(['Privacy Settings'], {
        ...phone,
        ...options
      })
      const step = settle(openSettingsRow(device, 'Polygon', privacy))
      await expect(step).rejects.toBeInstanceOf(CheckpointFailure)
      await expect(step).rejects.toThrow(message)
    }
  })

  it.each([undefined, 'PIN Re-login'])(
    'looks once more when a read that started in time outlasts the wait (from the build: %s)',
    async fromBuild => {
      const spam = 'Hide spam transactions'
      const device = stillPhone([
        { text: 'PIN Re-login', bounds: at(150) },
        { text: spam, bounds: at(200) },
        { type: 'Switch', checked: true, bounds: at(200, 320) }
      ])
      const read = device.hierarchy.bind(device)
      let reads = 0
      device.hierarchy = async () => {
        const tree = await read()
        reads += 1
        if (reads > 1) return tree
        // The first read stalls past the wait, and shows the scene before
        // the row was drawn:
        jest.setSystemTime(Date.now() + 130000)
        const children = tree.children?.filter(
          ({ text, type }) => text !== spam && type !== 'Switch'
        )
        return { ...tree, children }
      }
      expect(await settle(readSwitch(device, spam, { fromBuild }))).toBe(true)
      expect(reads).toBe(2)
    }
  )

  it('waits for a scene whose header is not there yet', async () => {
    const { device, scene } = await settingsScene(['Asset Settings'], {
      opensAfter: 2
    })
    await settle(openSettingsRow(device, 'Ethereum'))
    expect(scene()).toBe('ETH')
  })

  it('turns round at the list’s end for a row its first read missed', async () => {
    const { device, scene } = await settingsScene([], {
      drawsLate: 'Exchange Settings'
    })
    await settle(openSettingsRow(device, 'Exchange Settings'))
    expect(scene()).toBe('Exchange Settings')
  })

  it('scrolls a row out from under the header before it taps it', async () => {
    const { device, scene } = await settingsScene([], { platform: 'ios' })
    // It comes to rest with its middle under the chevron, on the screen:
    await device.swipe({ start: '200, 400', end: '200, 335', duration: 600 })
    const taps = device.steps().length
    await settle(openSettingsRow(device, 'Account: e2e fresh'))
    const steps = device.steps().slice(taps)
    expect(steps.filter(step => step.startsWith('swipe'))).not.toEqual([])
    const tap = steps.find(step => step.startsWith('tapOn')) ?? ''
    const y = Number(tap.split(', ')[1])
    expect(y).toBeGreaterThan(90)
    expect(scene()).toBe('Settings')
  })

  it("takes a row, and never the closed side menu's item of the same name", async () => {
    const { device, scene } = await settingsScene([], { platform: 'ios' })
    await settle(openSettingsRow(device, 'Notifications'))
    expect(scene()).toBe('Notifications')
  })

  it('waits for a value the app is slow to save, and answers the last one', async () => {
    const { ctx, device, synced } = await settingsScene([], { saveMs: 20000 })
    const wait = async (code: string): Promise<string | undefined> =>
      await settle(
        waitForValue(device, 'Default Currency', value => value === code)
      )
    await settle(chooseDefaultFiat(ctx, 'EUR', 'Euro'))
    expect(synced.currency).toBe('USD')
    expect(await wait('EUR')).toBe('EUR')
    expect(await wait('GBP')).toBe('EUR')
    // A row that spins shows no value:
    const bare = stillPhone([{ text: 'Auto Log Off After', bounds: at(300) }])
    expect(
      await settle(waitForValue(bare, 'Auto Log Off After', () => true))
    ).toBeUndefined()
  })

  it('needs the size of the screen', async () => {
    const device = makeFakeDevice({ screen: ['Polygon'] })
    await expect(readSwitch(device, 'Polygon')).rejects.toThrow(
      'did not say how large its screen is'
    )
  })

  it("reads the value on a row, past an iPhone's scroll bars and closed menu", async () => {
    const device = stillPhone([
      { text: 'Default Currency', bounds: at(200) },
      { text: 'USD', bounds: at(200, 300) },
      { text: 'USD', bounds: at(202, 302) },
      {
        text: 'Vertical scroll bar, 2 pages',
        bounds: { x: 380, y: 0, width: 20, height: 420 }
      },
      { text: 'Markets', bounds: at(200, 450) },
      { text: 'Auto Log Off After', bounds: at(300) }
    ])
    expect(await readValue(device, 'Default Currency')).toBe('USD')
    await expect(readValue(device, 'Auto Log Off After')).rejects.toThrow(
      'The row "Auto Log Off After" shows 0 values, not one'
    )
    // Nor does it choose between two:
    const two = stillPhone([
      { text: 'Default Currency', bounds: at(200) },
      { text: 'USD', bounds: at(200, 250) },
      { text: 'EUR', bounds: at(200, 320) }
    ])
    await expect(readValue(two, 'Default Currency')).rejects.toThrow(
      new HarnessError('The row "Default Currency" shows 2 values, not one')
    )
  })

  it.each([
    // An iPhone lists every row, so one read answers for them all:
    ['ios', 1],
    ['android', 2]
  ] as Array<['ios' | 'android', number]>)(
    'reads several rows with as few reads as %s allows',
    async (platform, most) => {
      const { device } = await settingsScene([], { platform })
      const reads = (): number =>
        device.steps().filter(step => step === 'hierarchy').length
      const before = reads()
      const last: SceneRead = {}
      const found = await settle(
        (async () => [
          await readValue(device, 'Auto Log Off After', { last }),
          await readValue(device, 'Default Currency', { last }),
          await readSwitch(device, 'Contacts Access', { last }),
          await readSwitch(device, 'Hide spam transactions', { last })
        ])()
      )
      expect(found).toEqual(['1 Hour(s)', 'USD', false, true])
      expect(reads() - before).toBeLessThanOrEqual(most)
    }
  )

  it('shares one read between steps on a scene, and drops it at a tap or a scroll', async () => {
    const { device, scene } = await settingsScene([], {
      platform: 'ios'
    })
    const last: SceneRead = {}
    const reads = async (step: () => Promise<unknown>): Promise<number> => {
      const start = device.steps().length
      await settle(step())
      const steps = device.steps().slice(start)
      return steps.filter(step => step === 'hierarchy').length
    }
    const spam = 'Hide spam transactions'
    expect(
      await reads(async () => await setSwitch(device, spam, false, { last }))
    ).toBeGreaterThan(1)
    // The read that showed the switch off is not one from before its tap:
    expect(
      await reads(async () => {
        expect(await readSwitch(device, spam, { last })).toBe(false)
      })
    ).toBe(0)
    // A row to scroll to is read again where it then is:
    const foot = { clear: true, last }
    expect(
      await reads(
        async () => await readSwitch(device, 'Disable Animations', foot)
      )
    ).toBe(1)
    expect(
      await reads(async () => {
        await openSettingsRow(device, 'Asset Settings', { last })
      })
    ).toBe(0)
    expect(scene()).toBe('Asset Settings')
    expect(last.tree).toBeUndefined()
  })

  it('says whether a scene shows a text, once the list over it has closed', async () => {
    const list = [
      { text: 'Pick best price', bounds: at(300) },
      { text: 'Prefer Decentralized', bounds: at(360) }
    ]
    const shows = async (
      children: HierarchyNode[],
      gone?: string
    ): Promise<[boolean, boolean]> => {
      const last: SceneRead = {}
      const device = stillPhone(children)
      const read = device.hierarchy.bind(device)
      device.hierarchy = async () => {
        jest.setSystemTime(Date.now() + 10000)
        return await read()
      }
      const options = { gone, last }
      const shown = await settle(
        showsText(device, 'Prefer Decentralized', options)
      )
      return [shown, last.tree != null]
    }
    expect(await shows(list.slice(1), 'Pick best price')).toEqual([true, true])
    expect(await shows(list)).toEqual([true, true])
    // While the list is open, when it took another, and for a row off screen:
    expect(await shows(list, 'Pick best price')).toEqual([false, false])
    expect(await shows([], 'Pick best price')).toEqual([false, false])
    const off = [{ text: 'Prefer Decentralized', bounds: at(900) }]
    expect(await shows(off)).toEqual([false, false])
  })

  it('scrolls a row clear before it reads it, when a checkpoint is to show it', async () => {
    const { device } = await settingsScene([], { platform: 'ios' })
    const swipes = (): number =>
      device.steps().filter(step => step.startsWith('swipe')).length
    const label = 'Disable Animations'
    await settle(readSwitch(device, label))
    expect(swipes()).toBe(0)
    await settle(readSwitch(device, label, { clear: true }))
    expect(swipes()).toBeGreaterThan(0)
    // It is on the screen now, for anyone to see:
    await expect(device.assertVisible({ text: label })).resolves.toBeDefined()
  })

  it('does not wait on a row that opens something of the phone’s own', async () => {
    const { device } = await settingsScene()
    await settle(tapSettingsRow(device, 'Contacts Access'))
    expect(device.steps().slice(-1)[0]).toMatch(/^tapOn \d+, \d+$/)
  })

  it('drags the number wheel between the title and Save that the phone gives', async () => {
    const wheel = async (titleY: number, saveY: number): Promise<unknown> => {
      const device = makeFakeDevice({
        screen: ['Set Auto Logoff time'],
        bounds: { x: 0, y: 0, width: 400, height: 800 },
        boundsOf: { 'Set Auto Logoff time': at(titleY) },
        elements: [{ text: 'Save', bounds: at(saveY) }] as never
      })
      await dragWheel(device)
      return device.log.find(({ command }) => command === 'swipe')?.params
    }
    expect(await wheel(380, 720)).toEqual({
      start: '100, 600',
      end: '100, 520',
      duration: 1000
    })
    expect(await wheel(80, 420)).toEqual({
      start: '100, 300',
      end: '100, 220',
      duration: 1000
    })
  })

  it('does not drag a wheel it cannot place', async () => {
    const bare = makeFakeDevice({
      screen: ['Set Auto Logoff time', 'Save'],
      bounds: { x: 0, y: 0, width: 400, height: 800 }
    })
    await expect(dragWheel(bare)).rejects.toBeInstanceOf(HarnessError)
    // Nor one that never opens:
    const { device } = await settingsScene()
    const closed = settle(dragWheel(device))
    await expect(closed).rejects.toBeInstanceOf(CheckpointFailure)
    await expect(closed).rejects.toThrow('"Save" did not show within')
    for (const { steps } of [bare, device]) {
      expect(steps().some(step => step.startsWith('swipe'))).toBe(false)
    }
  })

  it("chooses a denomination on the asset's own page", async () => {
    const { ctx, synced, scene } = await settingsScene(['Asset Settings'])
    await settle(chooseDenomination(ctx, 'Ethereum', 'mETH'))
    expect(synced).toMatchObject({ bitcoin: '₿', ethereum: 'mΞ' })
    expect(scene()).toBe('Asset Settings')
  })

  it('chooses the currency by its name', async () => {
    const { ctx, synced, scene } = await settingsScene()
    await settle(chooseDefaultFiat(ctx, 'EUR', 'Euro'))
    await jest.advanceTimersByTimeAsync(2000)
    expect(synced.currency).toBe('EUR')
    expect(scene()).toBe('Settings')
  })

  it.each(['android', 'ios'] as const)(
    "reads the symbol on the named wallet's row alone, on %s",
    async platform => {
      const phone = await settingsScene([], { platform })
      const { ctx, device, synced } = phone
      await goBack(ctx)
      await openAssets(ctx)
      const read = async (): Promise<string[]> =>
        await settle(
          readWalletSymbols(device, [
            { name: 'Kept Bitcoin', code: 'BTC' },
            { name: 'Kept Ethereum', code: 'ETH' }
          ])
        )
      expect(await read()).toEqual(['₿', 'Ξ'])
      synced.bitcoin = 's'
      expect(await read()).toEqual(['s', 'Ξ'])
      synced.ethereum = 'mΞ'
      expect(await read()).toEqual(['s', 'mΞ'])
    }
  )

  it('does not guess at a row with no crypto amount', async () => {
    const id = 'walletListRow.Kept Bitcoin.BTC'
    const device = stillPhone([{ id, text: 'BTC, $10,000, Kept Bitcoin' }])
    await expect(
      readWalletSymbols(device, [{ name: 'Kept Bitcoin', code: 'BTC' }])
    ).rejects.toThrow(`The row ${id} shows 0 crypto amounts`)
    const two = stillPhone([{ id, text: 'BTC, ₿ 0, s 0, Kept Bitcoin' }])
    await expect(
      readWalletSymbols(two, [{ name: 'Kept Bitcoin', code: 'BTC' }])
    ).rejects.toThrow(`The row ${id} shows 2 crypto amounts`)
  })

  it('waits until every wallet is listed, so no symbol is another wallet’s', async () => {
    const row = (name: string, code: string, text: string): HierarchyNode => ({
      id: `walletListRow.${name}.${code}`,
      text
    })
    const bitcoin = row('Kept Bitcoin', 'BTC', 'BTC, s 0, Kept Bitcoin')
    const ethereum = row('Kept Ethereum', 'ETH', 'ETH, mΞ 0, Kept Ethereum')
    const device = makeFakeDevice()
    const reads = [[ethereum], [bitcoin, ethereum]]
    device.hierarchy = async () => ({ children: reads.shift() })
    expect(
      await settle(
        readWalletSymbols(device, [
          { name: 'Kept Bitcoin', code: 'BTC' },
          { name: 'Kept Ethereum', code: 'ETH' }
        ])
      )
    ).toEqual(['s', 'mΞ'])
  })
})

describe('logoutAndBack', () => {
  it('types the password alone, and dismisses the survey of a second sign-in', async () => {
    const { ctx, device, logs, scene } = await settingsScene()
    await goBack(ctx)
    const typed = device.inputs.length
    const start = device.steps().length
    await logoutAndBack(ctx, FRESH_ACCOUNT)
    expect(device.inputs.slice(typed)).toEqual([
      {
        field: 'passwordFormField.textInput',
        text: FRESH_ACCOUNT.password
      }
    ])
    const steps = device.steps().slice(start)
    const exit = steps.indexOf('tapOn Exit PIN')
    expect(exit).toBeGreaterThan(steps.indexOf('tapOn Logout'))
    expect(steps.slice(exit)).toEqual([
      'tapOn Exit PIN',
      'assertVisible passwordFormField.textInput',
      'tapOn passwordFormField.textInput',
      `inputText ${FRESH_ACCOUNT.password}`,
      'pressKey Enter',
      'tapOn Cancel',
      'tapOn Dismiss',
      'tapOn Not Now'
    ])
    expect(JSON.stringify(logs)).not.toContain(FRESH_ACCOUNT.password)
    // The survey is gone, so the app can be used:
    expect(scene()).toBe('Home')
    await openAssets(ctx)
    expect(scene()).toBe('Assets')
  })
})

describe('signInOnNewPhone', () => {
  const pauses: number[] = []
  const sleep = async (ms: number): Promise<void> => {
    pauses.push(ms)
  }
  beforeEach(() => {
    pauses.length = 0
  })
  const LINK = `openLink edge://e2e/stack?name=${FAKE_STACK_NAME}`
  const NOTICE = `Test stack set: ${FAKE_STACK_NAME}`

  it('clears the app, saves the stack, then launches with contacts unset and signs in', async () => {
    const { ctx, device, scene } = settingsPhone()
    await signInOnNewPhone(ctx, FRESH_ACCOUNT, undefined, sleep)
    const steps = device.steps()
    expect(steps.slice(0, 7)).toEqual([
      `clearState ${APP}`,
      LINK,
      // No app chooser showed, and the rig went on:
      'tapOn Just once',
      `assertVisible ${NOTICE}`,
      `killApp ${APP}`,
      `setPermissions ${APP}`,
      `launchApp ${APP}`
    ])
    expect(steps.slice(-3)).toEqual([
      'tapOn Cancel',
      'tapOn Dismiss',
      'tapOn Not Now'
    ])
    expect(
      device.log.find(({ command }) => command === 'launchApp')?.params
    ).toEqual({ appId: APP, permissions: { contacts: 'unset' } })
    expect(pauses).toEqual([])
    await openAssets(ctx)
    expect(scene()).toBe('Assets')
  })

  it('answers the Android chooser', async () => {
    const { ctx, scene } = settingsPhone({ chooser: true })
    await signInOnNewPhone(ctx, FRESH_ACCOUNT, undefined, sleep)
    expect(scene()).toBe('Home')
    expect(pauses).toEqual([])
  })

  it('opens the link again after a pause when no notice shows', async () => {
    const { ctx, device, logs, scene } = settingsPhone({ deadLinks: 2 })
    await signInOnNewPhone(ctx, FRESH_ACCOUNT, undefined, sleep)
    expect(device.steps().filter(step => step === LINK)).toHaveLength(3)
    expect(pauses).toEqual([OFF_STACK_RETRY_MS, OFF_STACK_RETRY_MS])
    expect(logs).toHaveLength(2)
    expect(scene()).toBe('Home')
  })

  it('gives up after its last try, and never launches off the stack', async () => {
    const { ctx, device } = settingsPhone({ deadLinks: OFF_STACK_TRIES })
    await expect(
      signInOnNewPhone(ctx, FRESH_ACCOUNT, undefined, sleep)
    ).rejects.toThrow(
      new HarnessError(
        `The stack could not be saved again after clearState, in 3 tries: ${NOTICE} is not visible (COMMAND_FAILED)`
      )
    )
    expect(device.steps().filter(step => step === LINK)).toHaveLength(
      OFF_STACK_TRIES
    )
    expect(device.steps()).not.toContain(`launchApp ${APP}`)
  })

  it('blames the harness, with its message, for a clear that fails', async () => {
    const { ctx, device } = settingsPhone()
    device.clearState = async () => {
      throw commandFailure('Installation failed')
    }
    await expect(
      signInOnNewPhone(ctx, FRESH_ACCOUNT, undefined, sleep)
    ).rejects.toThrow(
      new HarnessError(
        'clearState could not empty the app for a new phone: Installation failed (COMMAND_FAILED)'
      )
    )
    expect(device.steps()).not.toContain(LINK)
    expect(device.steps()).not.toContain(`launchApp ${APP}`)

    const fault = new Error('the phone went away')
    const lost = settingsPhone()
    lost.device.clearState = async () => {
      throw fault
    }
    await expect(
      signInOnNewPhone(lost.ctx, FRESH_ACCOUNT, undefined, sleep)
    ).rejects.toBe(fault)
  })

  it('stops at once when the app refuses the stack', async () => {
    const { ctx, device } = settingsPhone({ refusesLink: true })
    const step = signInOnNewPhone(ctx, FRESH_ACCOUNT, undefined, sleep)
    await expect(step).rejects.toBeInstanceOf(HarnessError)
    await expect(step).rejects.toThrow('it still holds a login')
    expect(device.steps().filter(step => step === LINK)).toHaveLength(1)
    expect(pauses).toEqual([])
  })

  it('opens the link again only for a step that failed on the screen', async () => {
    const fault = new Error('the phone went away')
    const lost = settingsPhone()
    lost.device.openLink = async () => {
      throw fault
    }
    await expect(
      signInOnNewPhone(lost.ctx, FRESH_ACCOUNT, undefined, sleep)
    ).rejects.toBe(fault)
    expect(pauses).toEqual([])

    // A screen that cannot be read says nothing of a refusal:
    const slow = settingsPhone({ deadLinks: 1 })
    slow.device.hierarchy = async () => {
      throw commandFailure('no source')
    }
    await signInOnNewPhone(slow.ctx, FRESH_ACCOUNT, undefined, sleep)
    expect(pauses).toEqual([OFF_STACK_RETRY_MS])
  })
})
