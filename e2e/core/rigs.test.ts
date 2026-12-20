import { MasonError } from '@edge.app/mason'
import { describe, expect, it, jest } from '@jest/globals'
import { asBoolean, asObject } from 'cleaners'

import { cleanUp } from '../rigs/cleanUp'
import {
  COMPONENT_LAUNCH_MS,
  launchComponent,
  SECTION_DRAGS,
  showEverySection,
  waitForFieldText
} from '../rigs/component'
import { cliOk, cliRequirePlugins, cliWalletNames } from '../rigs/edgeCli'
import {
  launchOffStack,
  OFF_STACK_RETRY_MS,
  OFF_STACK_TRIES,
  WELCOME_TEXT
} from '../rigs/launch'
import { openPasswordSignIn, SIGN_IN_TEXT } from '../rigs/login'
import { dismissModals } from '../rigs/modals'
import { SCROLLS_TO_END } from '../rigs/navigation'
import {
  openNotification,
  openNotificationsShowing
} from '../rigs/notifications'
import { appName, launchCameraUnasked } from '../rigs/permissions'
import { type SentAlert, withBitcoinAlert } from '../rigs/priceAlert'
import { WALLET_PRICES } from '../rigs/prices'
import { openSettings, SETTINGS_SCROLL_MS } from '../rigs/sideMenu'
import {
  endQuoteSearch,
  EXCHANGE_ERROR,
  QUOTE_SEARCH_MS,
  QUOTE_SEARCH_TITLE
} from '../rigs/swap'
import { type FakeDevice, makeFakeDevice, stepResult } from '../test/fakeDevice'
import {
  type FakePushStack,
  type FakePushStackOptions,
  makeFakePushStack,
  PUSH_ACCOUNT
} from '../test/fakePushStack'
import { DEVELOP_APP_ID, PRODUCTION_APP_ID } from './appName'
import { callCli, type CliOptions, type CliRunner } from './cliCalls'
import { componentLinkOf, componentTitleOf } from './componentLink'
import type { EdgeE2eContext } from './context'
import type { HierarchyNode } from './device'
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

describe('launchCameraUnasked', () => {
  it.each(['ios', 'android'])(
    'launches with the camera unasked, and never clears the app, on %s',
    async platform => {
      const device = makeFakeDevice({ screen: [WELCOME_TEXT] })
      const ctx = { ...contextOf(device), platform: () => platform }
      await launchCameraUnasked(ctx as unknown as EdgeE2eContext, 'phone')
      const unset = { appId: APP, permissions: { camera: 'unset' } }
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
    await expect(
      launchCameraUnasked(contextOf(device), 'phone')
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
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
})
