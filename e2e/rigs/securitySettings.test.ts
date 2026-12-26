import { describe, expect, it } from '@jest/globals'

import { CheckpointFailure } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { makeFakeClock } from '../test/fakeClock'
import { afterTap, type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import {
  EXIT_PIN,
  LOCK_POLL_MS,
  LOCK_ROW_PATTERN,
  logOutToPin,
  MENU_BACK_LIMIT,
  openLockedSettingsRow,
  otherPin,
  SETTINGS_LOCKED,
  SETTINGS_UNLOCKED,
  typeHiddenPin,
  typeLoginPin
} from './securitySettings'

const ROW = 'Set Up Password Recovery'
const PASSWORD = 'NotARealPassword123'

/**
 * A scene with the menu button, whose drawer opens Settings showing
 * `lockRow` and the row.
 */
function drawerToSettings(lockRow: string, more: string[] = []): FakeDevice {
  const device = makeFakeDevice({
    screen: ['Close drawer', '^Settings$', 'Assets'],
    elements: [{ id: 'sideMenuButton' }, ...more.map(id => ({ id }))],
    labelsDoNotFocus: true
  })
  afterTap(device, ({ text }, screen) => {
    if (text === '^Settings$') screen.push(lockRow, ROW)
  })
  return device
}

describe('openLockedSettingsRow', () => {
  it('opens Settings from the drawer, the row, then types the password into the modal input only', async () => {
    const device = drawerToSettings(SETTINGS_LOCKED, [
      'textInputModal.textInput'
    ])
    await openLockedSettingsRow(
      makeDeviceContext(device),
      ROW,
      PASSWORD,
      'phone'
    )
    expect(device.steps()).toEqual([
      'hierarchy',
      'tapOn sideMenuButton',
      'assertVisible Close drawer',
      'scrollUntilVisible ^Settings$',
      'tapOn ^Settings$',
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
    const device = drawerToSettings(SETTINGS_UNLOCKED)
    await openLockedSettingsRow(
      makeDeviceContext(device),
      ROW,
      PASSWORD,
      'phone'
    )
    const steps = device.steps()
    expect(steps[steps.length - 1]).toBe(`tapOn ${ROW}`)
    expect(device.inputs).toEqual([])
  })

  it('stays on Settings when it is already up, without the drawer', async () => {
    const device = makeFakeDevice({ screen: [SETTINGS_UNLOCKED, ROW] })
    await openLockedSettingsRow(
      makeDeviceContext(device),
      ROW,
      PASSWORD,
      'phone'
    )
    expect(device.steps()).toEqual([
      'hierarchy',
      'hierarchy',
      `scrollUntilVisible ${ROW}`,
      `tapOn ${ROW}`
    ])
  })

  it('spells a lock row pattern that matches either lock row, not its neighbours', () => {
    const lockRow = new RegExp(LOCK_ROW_PATTERN)
    expect(lockRow.test(SETTINGS_LOCKED)).toBe(true)
    expect(lockRow.test(SETTINGS_UNLOCKED)).toBe(true)
    expect(lockRow.test(ROW)).toBe(false)
    expect(lockRow.test('Change Password')).toBe(false)
  })

  it('scrolls a Settings left scrolled down up to its lock row', async () => {
    const device = makeFakeDevice({
      screen: [ROW],
      elements: [{ id: 'textInputModal.textInput' }]
    })
    const scrollUntilVisible = device.scrollUntilVisible
    device.scrollUntilVisible = async (...args) => {
      if ((args[0] as { direction?: string }).direction === 'UP')
        device.screen.push(LOCK_ROW_PATTERN, SETTINGS_LOCKED)
      return await scrollUntilVisible(...args)
    }
    await openLockedSettingsRow(
      makeDeviceContext(device),
      ROW,
      PASSWORD,
      'phone'
    )
    const steps = device.steps()
    expect(steps.slice(0, 4)).toEqual([
      'hierarchy',
      `scrollUntilVisible ${LOCK_ROW_PATTERN}`,
      'hierarchy',
      `scrollUntilVisible ${ROW}`
    ])
    expect(steps).not.toContain('tapOn sideMenuButton')
    expect(device.inputs).toEqual([
      { field: 'textInputModal.textInput', text: PASSWORD }
    ])
  })

  it('looks again until the lock row shows, and fails naming the screen', async () => {
    const device = makeFakeDevice({
      screen: ['Close drawer', '^Settings$'],
      elements: [{ id: 'sideMenuButton' }]
    })
    const { clock, sleeps } = makeFakeClock()
    const failing = openLockedSettingsRow(
      makeDeviceContext(device),
      ROW,
      PASSWORD,
      'phone',
      clock
    )
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        'Settings shows no lock row within 15 s, showing: Close drawer | ^Settings$'
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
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
    await logOutToPin(makeDeviceContext(device, 'ios'), 'e2e-user', 'phone')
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
      'scrollUntilVisible ^Logout$',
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
    await logOutToPin(makeDeviceContext(device), 'e2e-user', 'phone')
    expect(device.steps().filter(step => step === 'back')).toEqual([])
  })

  it(`fails after ${MENU_BACK_LIMIT} backs, naming the screen`, async () => {
    const device = makeFakeDevice({ screen: ['Duress Mode'] })
    const failing = logOutToPin(makeDeviceContext(device), 'e2e-user', 'phone')
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        `no menu button after going back ${MENU_BACK_LIMIT} times, showing: Duress Mode`
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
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
      logOutToPin(makeDeviceContext(device), 'e2e-user', 'phone')
    ).rejects.toThrow(`${EXIT_PIN} is not visible`)
  })
})

describe('typeLoginPin', () => {
  it('taps each digit by its whole label, in order', async () => {
    const device = makeFakeDevice({
      screen: ['^0$', '^1$', '^3$', '^7$']
    })
    await typeLoginPin(makeDeviceContext(device), '7031', 'phone')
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
    await typeHiddenPin(makeDeviceContext(device), '4096', 'Done', 'phone')
    expect(device.steps()).toEqual([
      'inputText 4',
      'inputText 0',
      'inputText 9',
      'inputText 6',
      'tapOn ^Done$'
    ])
  })
})

describe('otherPin', () => {
  it('answers a PIN of the same length that differs in every digit', () => {
    expect(otherPin('0189')).toBe('1290')
    for (const pin of ['0000', '1234', '9999', '5050']) {
      const other = otherPin(pin)
      expect(other).toMatch(/^\d{4}$/)
      for (let index = 0; index < pin.length; ++index)
        expect(other[index]).not.toBe(pin[index])
    }
  })
})
