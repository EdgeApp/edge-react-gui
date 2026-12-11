import { describe, expect, it } from '@jest/globals'

import {
  launchOffStack,
  OFF_STACK_RETRY_MS,
  OFF_STACK_TRIES,
  WELCOME_TEXT
} from '../rigs/launch'
import { openPasswordSignIn } from '../rigs/login'
import { openSettings, SETTINGS_SCROLL_MS } from '../rigs/sideMenu'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import type { EdgeE2eContext } from './context'
import { DeviceError } from './device'

const APP = 'app.edge.develop'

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
        throw new DeviceError('COMMAND_FAILED', 'Installation In progress')
      }
      return {}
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
      `launch after clearState: try 1 of ${OFF_STACK_TRIES} failed (Installation In progress); launching again in ${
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

describe('openSettings', () => {
  it('opens Settings only, with no row', async () => {
    const device = makeFakeDevice({ screen: ['Settings'] })
    await openSettings(contextOf(device), 'phone')
    expect(device.steps()).toEqual(['tapOn Settings', 'waitForAnimationToEnd'])
  })

  it("scrolls to a row below the fold with Settings' own wait, and taps it", async () => {
    const device = makeFakeDevice({ screen: ['Settings', 'Export Logs'] })
    await openSettings(contextOf(device), 'phone', 'Export Logs')
    expect(device.steps()).toEqual([
      'tapOn Settings',
      'waitForAnimationToEnd',
      'scrollUntilVisible Export Logs',
      'tapOn Export Logs'
    ])
    const scroll = device.log.find(
      ({ command }) => command === 'scrollUntilVisible'
    )
    expect(scroll?.params).toEqual({
      element: { text: 'Export Logs' },
      direction: 'DOWN',
      timeout: SETTINGS_SCROLL_MS
    })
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
