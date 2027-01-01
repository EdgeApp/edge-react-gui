import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID } from '../../../core/appName'
import type { ElementSelector, HierarchyNode } from '../../../core/device'
import { HarnessError } from '../../../core/result'
import { WELCOME_TEXT } from '../../../rigs/launch'
import { SIGN_IN_TEXT } from '../../../rigs/login'
import { AUTO_LOGOUT_ROW } from '../../../rigs/settings'
import {
  commandFailure,
  type FakeDevice,
  makeFakeDevice
} from '../../../test/fakeDevice'
import { assertWith, runOnScenes } from '../../../test/fakeScenes'
import spec from './timer.e2e'

const UNITS = ['Second(s)', 'Minute(s)', 'Hour(s)', 'Day(s)']
const SECONDS = [1, 60, 3600, 86400]
const USERNAME = 'e2e fresh'
const PIN = '1234'

interface Faults {
  /** The app logs out after any stay away, this many ms after it is back. */
  logsOutEarly?: number
  /** The app never logs out. */
  staysSignedIn?: boolean
  /** The time is back at its default after the logout. */
  forgets?: boolean
  /** How far a finger goes for one row of the wheel; 60 by default. */
  rowHeight?: number
  /** The row shows no time at all. */
  showsNoTime?: boolean
  /** The number's wheel turns along with the unit's. */
  numberMoves?: boolean
  /** How long the phone takes to say which app is in front. */
  slowLookMs?: number
  /** How long the app takes to save a time, when its row shows it; it takes no tap before then. */
  saveMs?: number
}

/** A phone with the app's Settings, its unit wheel and its auto-logout. */
function makePhone(faults: Faults): FakeDevice {
  const { rowHeight = 60 } = faults
  const device = makeFakeDevice()
  let scene: 'Welcome' | 'Home' | 'Drawer' | 'Settings' | 'PIN' = 'Welcome'
  let modal = false
  let unit = 2
  let wheel = 2
  let typed = ''
  let saving = false
  let count = 1
  let leftAt: number | undefined

  const at = (y: number, x: number = 20): HierarchyNode['bounds'] => ({
    x,
    y,
    width: 120,
    height: 20
  })
  const text = (label: string, y: number, x?: number): HierarchyNode => ({
    text: label,
    bounds: at(y, x)
  })
  const id = (name: string, y: number): HierarchyNode => ({
    id: name,
    bounds: at(y)
  })
  const nodes = (): HierarchyNode[] => {
    if (leftAt != null) return []
    if (modal) return [text('Set Auto Logoff time', 300), text('Save', 740)]
    switch (scene) {
      case 'Welcome':
        return [
          text(WELCOME_TEXT, 100),
          text(SIGN_IN_TEXT, 700),
          id('usernameFormField.textInput', 200),
          id('passwordFormField.textInput', 300)
        ]
      case 'Home':
        return [id('sideMenuButton', 40)]
      case 'Drawer':
        return [text('Close drawer', 100), text('Settings', 300)]
      case 'Settings':
        return [
          id('chevronBack', 40),
          text(AUTO_LOGOUT_ROW, 300),
          text(
            faults.showsNoTime === true ? 'Disable' : `${count} ${UNITS[unit]}`,
            300,
            260
          )
        ]
      case 'PIN':
        return [
          text('Exit PIN', 600),
          text(USERNAME, 100),
          ...Array.from(PIN, (digit, i) => text(digit, 400 + i * 20))
        ]
    }
  }
  const find = ({ text, id }: ElementSelector): HierarchyNode | undefined =>
    nodes().find(node =>
      id != null
        ? node.id === id
        : text != null &&
          node.text != null &&
          (/^\^.*\$$/.test(text)
            ? new RegExp(text).test(node.text)
            : node.text.includes(text))
    )
  const press = (label: string): void => {
    if (label === 'passwordFormField.textInput') return
    if (label === 'sideMenuButton') scene = 'Drawer'
    if (label === 'Settings') scene = 'Settings'
    if (label === AUTO_LOGOUT_ROW && !saving) {
      modal = true
      wheel = unit
    }
    if (label === 'Save') {
      modal = false
      const save = (): void => {
        saving = false
        unit = wheel
        if (faults.numberMoves === true) count = 2
      }
      if (faults.saveMs == null) save()
      else {
        saving = true
        setTimeout(save, faults.saveMs)
      }
    }
    if (scene === 'PIN' && /^\d$/.test(label)) {
      typed += label
      if (typed === PIN) scene = 'Home'
    }
  }

  const tapOn = device.tapOn.bind(device)
  device.tapOn = async (...args) => {
    const params = args[0] as ElementSelector & { point?: string }
    if (params.point != null) {
      const y = Number(params.point.split(',')[1])
      const node = nodes().find(({ bounds }) => {
        const top = bounds?.y ?? -1
        return top <= y && y <= top + 20
      })
      press(node?.text ?? node?.id ?? '')
      return await tapOn(...args)
    }
    const node = find(params)
    if (node == null) {
      if (params.optional === true) return await tapOn({ point: '0, 0' })
      throw commandFailure(`no ${params.text ?? params.id ?? ''}`)
    }
    press(node.text ?? node.id ?? '')
    return await tapOn({ point: '0, 0' })
  }
  assertWith(device, find)
  const pressKey = device.pressKey.bind(device)
  device.pressKey = async (...args) => {
    const { key } = args[0] as { key?: string }
    if (key === 'Home') leftAt = Date.now()
    if (key === 'Enter' && scene === 'Welcome') scene = 'Home'
    return await pressKey(...args)
  }
  const launchApp = device.launchApp.bind(device)
  device.launchApp = async (...args) => {
    if (leftAt != null) {
      const away = (Date.now() - leftAt) / 1000
      leftAt = undefined
      if (away > SECONDS[unit] && faults.staysSignedIn !== true) {
        scene = 'PIN'
        if (faults.forgets === true) unit = 2
      } else if (faults.logsOutEarly != null) {
        setTimeout(() => {
          scene = 'PIN'
        }, faults.logsOutEarly)
      }
    }
    return await launchApp(...args)
  }
  const swipe = device.swipe.bind(device)
  device.swipe = async (...args) => {
    const { start, end } = args[0] as { start: string; end: string }
    const [x, from] = start.split(',').map(Number)
    const moved = from - Number(end.split(',')[1])
    if (modal && x > 200) {
      const rows = Math.trunc(moved / rowHeight)
      wheel = Math.min(3, Math.max(0, wheel + rows))
    }
    return await swipe(...args)
  }
  device.screenSize = async () => ({ width: 400, height: 1000 })
  device.hierarchy = async () => {
    await new Promise(resolve => setTimeout(resolve, 200))
    return { children: nodes() }
  }
  device.foregroundApp = async () => {
    await new Promise(resolve => setTimeout(resolve, faults.slowLookMs ?? 0))
    return leftAt == null ? DEVELOP_APP_ID : 'the home screen'
  }
  return device
}

/** Runs the scenario, and answers what ended it and the checkpoints it reached. */
const run = async (faults: Faults = {}): ReturnType<typeof runOnScenes> =>
  await runOnScenes(spec.scenarios.afterItsTimeNotBefore, makePhone(faults), {
    freshAccount: async () => ({
      username: USERNAME,
      password: 'password',
      pin: PIN
    })
  })

describe('the auto-logout spec', () => {
  it.each([20, 60, 90])(
    'passes when the app logs out after its time and not before, with wheel rows %i high',
    async rowHeight => {
      const { error, reached } = await run({ rowHeight })
      expect(error).toBeUndefined()
      expect(reached).toEqual([
        'one-minute-chosen',
        'still-signed-in',
        'logged-out'
      ])
    }
  )

  it('waits for a turn that is slow to be saved before the next', async () => {
    const { error, reached } = await run({ saveMs: 12000 })
    expect(error).toBeUndefined()
    expect(reached.slice(-1)).toEqual(['logged-out'])
  })

  it.each<[string, Faults, string, string]>([
    [
      'logs out too early',
      { logsOutEarly: 0 },
      'one-minute-chosen',
      'The app logged out after 25 s away, before its time'
    ],
    [
      'logs out too early, and shows it only 3 s later',
      { logsOutEarly: 3000 },
      'one-minute-chosen',
      'The app logged out after 25 s away, before its time'
    ],
    ['never logs out', { staysSignedIn: true }, 'logged-out', 'no Exit PIN'],
    [
      'forgets the time',
      { forgets: true },
      'logged-out',
      'shows "1 Hour(s)" after the logout'
    ],
    [
      'has a wheel that never turns',
      { rowHeight: 100000 },
      '',
      'shows "1 Hour(s)" after 8 turns'
    ],
    [
      'shows no time to change',
      { showsNoTime: true },
      '',
      'after 0 turns of its wheel'
    ],
    [
      'turns the number with the unit',
      { numberMoves: true },
      '',
      'shows "2 Minute(s)" after its unit was changed'
    ]
  ])('fails when the app %s', async (_, faults, last, message) => {
    const { error, reached } = await run(faults)
    expect(reached.slice(-1)[0] ?? '').toBe(last)
    expect(String(error)).toContain(message)
  })

  it('blames the setup when the short stay outlasts the limit', async () => {
    const { error, reached } = await run({ slowLookMs: 60000 })
    expect(reached).toEqual(['one-minute-chosen'])
    expect(error).toBeInstanceOf(HarnessError)
    expect(String(error)).toContain('past the limit')
  })
})
