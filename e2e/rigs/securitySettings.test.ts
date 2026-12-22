import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import { CheckpointFailure } from '../core/result'
import { makeFakeClock } from '../test/fakeClock'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import {
  EXIT_PIN,
  LOCK_POLL_MS,
  logOutToPin,
  MENU_BACK_LIMIT,
  openLockedSettingsRow,
  SETTINGS_LOCKED,
  SETTINGS_UNLOCKED,
  typeHiddenPin,
  typeLoginPin
} from './securitySettings'

const contextOf = (
  device: FakeDevice,
  platform: 'android' | 'ios' = 'android'
): EdgeE2eContext =>
  ({
    device: () => device,
    platform: () => platform,
    app: () => DEVELOP_APP_ID
  } as unknown as EdgeE2eContext)

const ROW = 'Set Up Password Recovery'
const PASSWORD = 'NotARealPassword123'

describe('openLockedSettingsRow', () => {
  it('opens the row, then types the password into the modal input only', async () => {
    const device = makeFakeDevice({
      screen: ['Close drawer', 'Settings', SETTINGS_LOCKED, ROW],
      elements: [{ id: 'sideMenuButton' }, { id: 'textInputModal.textInput' }],
      labelsDoNotFocus: true
    })
    await openLockedSettingsRow(contextOf(device), ROW, PASSWORD, 'phone')
    expect(device.steps()).toEqual([
      'tapOn sideMenuButton',
      'assertVisible Close drawer',
      'tapOn Settings',
      'waitForAnimationToEnd',
      'hierarchy',
      `scrollUntilVisible ${ROW}`,
      `tapOn ${ROW}`,
      'tapOn textInputModal.textInput',
      `inputText ${PASSWORD}`,
      'pressKey Enter',
      'waitForAnimationToEnd'
    ])
    expect(device.inputs).toEqual([
      { field: 'textInputModal.textInput', text: PASSWORD }
    ])
  })

  it('skips the modal when Settings is unlocked', async () => {
    const device = makeFakeDevice({
      screen: ['Close drawer', 'Settings', SETTINGS_UNLOCKED, ROW],
      elements: [{ id: 'sideMenuButton' }]
    })
    await openLockedSettingsRow(contextOf(device), ROW, PASSWORD, 'phone')
    const steps = device.steps()
    expect(steps[steps.length - 1]).toBe(`tapOn ${ROW}`)
    expect(device.inputs).toEqual([])
  })

  it('looks again until the lock row shows, and fails naming the screen', async () => {
    const device = makeFakeDevice({
      screen: ['Close drawer', 'Settings'],
      elements: [{ id: 'sideMenuButton' }]
    })
    const { clock, sleeps } = makeFakeClock()
    await expect(
      openLockedSettingsRow(contextOf(device), ROW, PASSWORD, 'phone', clock)
    ).rejects.toThrow(
      new CheckpointFailure(
        'Settings shows no lock row within 15 s, showing: Close drawer | Settings'
      )
    )
    expect(sleeps.every(ms => ms === LOCK_POLL_MS)).toBe(true)
    expect(device.inputs).toEqual([])
  })
})

describe('logOutToPin', () => {
  it('goes back until the menu button shows, then logs out to the PIN screen', async () => {
    const device = makeFakeDevice({
      screen: ['Close drawer', '^Logout$', EXIT_PIN, 'e2e-user'],
      elements: [{ id: 'chevronBack' }]
    })
    let looks = 0
    const hierarchy = device.hierarchy
    device.hierarchy = async () => {
      const screen = await hierarchy()
      // The menu button shows once the phone has gone back twice:
      return ++looks > 2
        ? {
            ...screen,
            children: [...(screen.children ?? []), { id: 'sideMenuButton' }]
          }
        : screen
    }
    device.screen.push('sideMenuButton')
    await logOutToPin(contextOf(device, 'ios'), 'e2e-user', 'phone')
    expect(device.steps()).toEqual([
      'hierarchy',
      'tapOn chevronBack',
      'waitForAnimationToEnd',
      'hierarchy',
      'tapOn chevronBack',
      'waitForAnimationToEnd',
      'hierarchy',
      'tapOn sideMenuButton',
      'assertVisible Close drawer',
      'tapOn ^Logout$',
      `assertVisible ${EXIT_PIN}`,
      'assertVisible e2e-user'
    ])
  })

  it('does not go back from a scene with the menu button', async () => {
    const device = makeFakeDevice({
      screen: ['Close drawer', '^Logout$', EXIT_PIN, 'e2e-user'],
      elements: [{ id: 'sideMenuButton' }]
    })
    await logOutToPin(contextOf(device), 'e2e-user', 'phone')
    expect(device.steps().filter(step => step === 'back')).toEqual([])
  })

  it(`fails after ${MENU_BACK_LIMIT} backs, naming the screen`, async () => {
    const device = makeFakeDevice({ screen: ['Duress Mode'] })
    await expect(
      logOutToPin(contextOf(device), 'e2e-user', 'phone')
    ).rejects.toThrow(
      new CheckpointFailure(
        `no menu button after going back ${MENU_BACK_LIMIT} times, showing: Duress Mode`
      )
    )
    expect(device.steps().filter(step => step === 'back')).toHaveLength(
      MENU_BACK_LIMIT
    )
  })

  it('fails when the PIN screen never shows', async () => {
    const device = makeFakeDevice({
      screen: ['Close drawer', '^Logout$'],
      elements: [{ id: 'sideMenuButton' }]
    })
    await expect(
      logOutToPin(contextOf(device), 'e2e-user', 'phone')
    ).rejects.toThrow(`${EXIT_PIN} is not visible`)
  })
})

describe('typeLoginPin', () => {
  it('taps each digit by its whole label, in order', async () => {
    const device = makeFakeDevice({
      screen: ['^0$', '^1$', '^3$', '^7$']
    })
    await typeLoginPin(contextOf(device), '7031', 'phone')
    expect(device.steps()).toEqual([
      'tapOn ^7$',
      'tapOn ^0$',
      'tapOn ^3$',
      'tapOn ^1$'
    ])
  })
})

describe('typeHiddenPin', () => {
  it('types one digit per call, taps nothing first, then taps the button', async () => {
    const device = makeFakeDevice({ screen: ['^Done$'] })
    await typeHiddenPin(contextOf(device), '4096', 'Done', 'phone')
    expect(device.steps()).toEqual([
      'inputText 4',
      'inputText 0',
      'inputText 9',
      'inputText 6',
      'tapOn ^Done$'
    ])
  })
})
