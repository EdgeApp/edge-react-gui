import type { TapOnParams } from '@edge.app/mason-types/testing'
import { describe, expect, it } from '@jest/globals'

import { CARD_SWIPE, dismissCard } from '../rigs/cards'
import {
  confirmPassword,
  pickUsername,
  PIN_SCENE_TEXT,
  setPassword,
  typeNewPin
} from '../rigs/credentials'
import { typeSignIn } from '../rigs/login'
import { dismissSurvey } from '../rigs/modals'
import {
  BIOMETRIC_TEXTS,
  exitPin,
  forgetUser,
  openPasswordUsers,
  openPinUsers,
  otherPin,
  outlastSceneSave,
  relaunchToPin,
  requireNoBiometrics,
  SCENE_SAVE_MS,
  signInAs,
  typePin
} from '../rigs/savedAccounts'
import {
  closeSideMenu,
  forgetFromMenu,
  logout,
  openAccountList
} from '../rigs/sideMenu'
import {
  type FakeDevice,
  type FakeDeviceOptions,
  makeFakeDevice
} from '../test/fakeDevice'
import { DEVELOP_APP_ID } from './appName'
import type { EdgeE2eContext } from './context'
import type { HierarchyNode } from './device'
import { BlockedError, HarnessError } from './result'

const APP = DEVELOP_APP_ID
const USERNAME = 'usernameFormField.textInput'
const PASSWORD = 'passwordFormField.textInput'
const PASSWORD_CLEAR = 'passwordFormField.clearIcon'

const contextOf = (device: FakeDevice): EdgeE2eContext =>
  ({ device: () => device, app: () => APP } as unknown as EdgeE2eContext)

/**
 * A fake device whose screen changes with each tap that lands: `moves` is
 * asked after it, by the tap's text, id or point.
 */
function makePhone(
  opts: FakeDeviceOptions,
  moves: Record<string, (device: FakeDevice) => void> = {}
): FakeDevice {
  const device = makeFakeDevice(opts)
  const tapOn = device.tapOn.bind(device) as (
    params: TapOnParams
  ) => ReturnType<FakeDevice['tapOn']>
  device.tapOn = async (params: unknown) => {
    const selector = params as TapOnParams
    const result = await tapOn(selector)
    moves[String(selector.text ?? selector.id ?? selector.point)]?.(device)
    return result
  }
  return device
}

const show =
  (...texts: string[]) =>
  (device: FakeDevice): void => {
    device.screen.push(...texts)
  }
const hide =
  (...texts: string[]) =>
  (device: FakeDevice): void => {
    const left = device.screen.filter(text => !texts.includes(text))
    device.screen.splice(0, device.screen.length, ...left)
  }

const question = (username: string): string =>
  `forget the account ${username} from this device`

const taps = (device: FakeDevice): string[] =>
  device.steps().filter(step => step.startsWith('tapOn'))

const box = (
  x: number,
  y: number,
  width: number,
  height: number
): NonNullable<HierarchyNode['bounds']> => ({ x, y, width, height })

describe('typePin', () => {
  it("taps the PIN's keys in order, each by its whole label", async () => {
    const device = makeFakeDevice({ screen: ['^3$', '^6$', '^9$', '^0$'] })
    await typePin(contextOf(device), '3690', 'phone')
    expect(device.steps()).toEqual([
      'tapOn ^3$',
      'tapOn ^6$',
      'tapOn ^9$',
      'tapOn ^0$'
    ])
  })

  it('never matches a username that holds a digit of the PIN', async () => {
    const device = makeFakeDevice({ screen: ['^3$'] })
    await typePin(contextOf(device), '3333')
    expect(device.log).toHaveLength(4)
    for (const { params } of device.log) {
      const key = new RegExp(String((params as TapOnParams).text))
      expect(key.test('3')).toBe(true)
      expect(key.test('e2e-user-3')).toBe(false)
    }
  })
})

describe('otherPin', () => {
  it('differs in every digit, and wraps at 9', () => {
    expect(otherPin('3690')).toBe('4701')
    expect(otherPin('9999')).toBe('0000')
  })
})

describe('relaunchToPin', () => {
  it('kills and launches the app, never clearing it, up to the PIN screen', async () => {
    const device = makeFakeDevice({ screen: ['Exit PIN', 'ann'] })
    await relaunchToPin(contextOf(device), 'ann', 'phone')
    expect(device.steps()).toEqual([
      `killApp ${APP}`,
      `launchApp ${APP}`,
      'assertVisible Exit PIN',
      'assertVisible ann'
    ])
  })
})

describe('outlastSceneSave', () => {
  it('looks at the scene until its deadline, and no longer', async () => {
    const device = makeFakeDevice({ screen: ['Pin Bitcoin'] })
    let clock = 1000
    const now = (): number => {
      const at = clock
      clock += 2000
      return at
    }
    await outlastSceneSave(
      contextOf(device),
      { text: 'Pin Bitcoin' },
      'phone',
      now
    )
    // Looks end at 3, 5 and 7 s, the last one past the deadline at 6 s:
    expect(SCENE_SAVE_MS).toBe(5000)
    expect(device.steps()).toEqual([
      'assertVisible Pin Bitcoin',
      'assertVisible Pin Bitcoin',
      'assertVisible Pin Bitcoin'
    ])
  })

  it('fails when the scene goes away', async () => {
    const device = makeFakeDevice({ screen: ['Pin Bitcoin'] })
    let clock = 0
    const now = (): number => {
      if (clock > 0) hide('Pin Bitcoin')(device)
      return clock++
    }
    await expect(
      outlastSceneSave(
        contextOf(device),
        { text: 'Pin Bitcoin' },
        undefined,
        now
      )
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
  })
})

describe('requireNoBiometrics', () => {
  it('passes a PIN screen that offers none', async () => {
    const device = makeFakeDevice({ screen: ['Exit PIN', 'ann'] })
    await requireNoBiometrics(contextOf(device), 'phone')
    expect(device.steps()).toEqual(['waitForAnimationToEnd', 'hierarchy'])
  })

  it.each(BIOMETRIC_TEXTS)('blocks a phone that shows "%s"', async offer => {
    const device = makeFakeDevice({ screen: ['Exit PIN', `ann, ${offer}`] })
    await expect(requireNoBiometrics(contextOf(device))).rejects.toThrow(
      new BlockedError(
        `The phone has an enrolled face or fingerprint: its PIN login shows "${offer}"`
      )
    )
  })
})

describe('exitPin', () => {
  it('opens the password scene', async () => {
    const device = makePhone(
      { screen: ['Exit PIN'] },
      { 'Exit PIN': show(USERNAME) }
    )
    await exitPin(contextOf(device), 'phone')
    expect(device.steps()).toEqual([
      'tapOn Exit PIN',
      `assertVisible ${USERNAME}`
    ])
  })
})

describe('signInAs', () => {
  const ann = { username: 'ann', password: 'ann-password' }
  const typed = [
    { field: USERNAME, text: 'ann' },
    { field: PASSWORD, text: 'ann-password' }
  ]
  const typing = [
    `tapOn ${USERNAME}`,
    'inputText ann',
    `tapOn ${PASSWORD}`,
    'inputText ann-password',
    'pressKey Enter'
  ]

  it('empties both fields, each in its own way, before it types', async () => {
    const device = makeFakeDevice({
      screen: [USERNAME, PASSWORD, PASSWORD_CLEAR]
    })
    await signInAs(contextOf(device), ann, 'phone')
    expect(device.steps()).toEqual([
      // Focus leaves the username, so that the next tap there selects it:
      `tapOn ${PASSWORD}`,
      `tapOn ${PASSWORD_CLEAR}`,
      `tapOn ${USERNAME}`,
      'pressKey Backspace',
      ...typing
    ])
    expect(device.inputs).toEqual(typed)
  })

  it('types nothing when the password cannot be emptied', async () => {
    const device = makeFakeDevice({ screen: [USERNAME, PASSWORD] })
    await expect(signInAs(contextOf(device), ann)).rejects.toMatchObject({
      code: 'COMMAND_FAILED'
    })
    expect(device.inputs).toEqual([])
  })

  it('types as signInWithPassword does', async () => {
    const device = makeFakeDevice({ screen: [USERNAME, PASSWORD] })
    await typeSignIn(contextOf(device), ann)
    expect(device.steps()).toEqual(typing)
  })
})

describe('openPinUsers', () => {
  it('taps the button by its id', async () => {
    const device = makePhone(
      { elements: [{ id: 'usernameDropdownButton' }], screen: ['ann'] },
      { usernameDropdownButton: show('bob') }
    )
    await openPinUsers(contextOf(device), 'ann', 'bob', 'phone')
    expect(taps(device)).toEqual(['tapOn usernameDropdownButton'])
    expect(device.steps()).toContain('assertVisible bob')
  })

  it("taps the active username's centre when the id is hidden", async () => {
    const device = makePhone(
      { screen: ['ann'], boundsOf: { ann: box(100, 200, 81, 40) } },
      { '141, 220': show('bob') }
    )
    await openPinUsers(contextOf(device), 'ann', 'bob')
    expect(taps(device)).toEqual(['tapOn 141, 220'])
  })

  it('never guesses where the username is', async () => {
    const device = makeFakeDevice({ screen: ['ann'] })
    await expect(openPinUsers(contextOf(device), 'ann', 'bob')).rejects.toThrow(
      HarnessError
    )
    expect(taps(device)).toEqual([])
  })
})

describe('openPasswordUsers', () => {
  it('taps the chevron by its id', async () => {
    const device = makePhone(
      { elements: [{ id: 'userDropdownIcon' }], screen: [USERNAME] },
      { userDropdownIcon: show('bob') }
    )
    await openPasswordUsers(contextOf(device), 'bob', 'phone')
    expect(taps(device)).toEqual(['tapOn userDropdownIcon'])
    // The field may hold the same name, so the list's is the one below it:
    expect(
      device.log.find(({ command }) => command === 'assertVisible')?.params
    ).toMatchObject({ text: 'bob', below: { id: USERNAME } })
  })

  it("taps the field's right end, where the chevron lies, when the id is hidden", async () => {
    const device = makePhone(
      { screen: [USERNAME], boundsOf: { [USERNAME]: box(20, 300, 350, 40) } },
      { '350, 320': show('bob') }
    )
    await openPasswordUsers(contextOf(device), 'bob')
    expect(taps(device)).toEqual(['tapOn 350, 320'])
  })

  it('never guesses where the field is', async () => {
    const device = makeFakeDevice({ screen: [USERNAME] })
    await expect(openPasswordUsers(contextOf(device), 'bob')).rejects.toThrow(
      HarnessError
    )
    expect(taps(device)).toEqual([])
  })
})

describe('forgetUser', () => {
  const asking = {
    'bob.deleteIcon': show(question('bob')),
    '^Cancel$': hide(question('bob')),
    '^Forget$': hide(question('bob'))
  }

  it.each(['cancel', 'forget'] as const)(
    'answers %s once the question names the account',
    async answer => {
      const device = makePhone(
        {
          elements: [{ id: 'bob.deleteIcon' }],
          screen: ['^Cancel$', '^Forget$']
        },
        asking
      )
      await forgetUser(contextOf(device), 'bob', answer, 'phone')
      expect(device.steps()).toEqual([
        'hierarchy',
        'tapOn bob.deleteIcon',
        `assertVisible ${question('bob')}`,
        answer === 'forget' ? 'tapOn ^Forget$' : 'tapOn ^Cancel$',
        `assertNotVisible ${question('bob')}`,
        'waitForAnimationToEnd'
      ])
    }
  )

  it('fails before any answer when the question names another account', async () => {
    const device = makePhone(
      {
        elements: [{ id: 'bob.deleteIcon' }],
        screen: ['^Cancel$', '^Forget$']
      },
      { 'bob.deleteIcon': show(question('ann')) }
    )
    await expect(
      forgetUser(contextOf(device), 'bob', 'forget')
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
    expect(taps(device)).toEqual(['tapOn bob.deleteIcon'])
  })

  describe('with the button ids hidden', () => {
    /** The username field, prefilled with `bob`, over a list of two rows. */
    const field: HierarchyNode = {
      id: USERNAME,
      text: 'bob',
      bounds: box(20, 300, 350, 40)
    }
    const row = (
      username: string,
      y: number,
      textBounds: HierarchyNode['bounds'] = box(32, y + 10, 60, 20)
    ): HierarchyNode => ({
      bounds: box(20, y, 350, 40),
      children: [{ text: username, bounds: textBounds }]
    })

    it("taps right of the name in the account's own row, never in the field", async () => {
      const device = makePhone(
        {
          screen: ['^Cancel$'],
          elements: [
            field,
            {
              bounds: box(20, 350, 350, 80),
              children: [row('ann', 350), row('bob', 390)]
            }
          ]
        },
        // Halfway between the text's right edge, 92, and the row's, 370:
        {
          '231, 410': show(question('bob')),
          '^Cancel$': hide(question('bob'))
        }
      )
      await forgetUser(contextOf(device), 'bob', 'cancel', 'phone')
      expect(taps(device)).toEqual(['tapOn 231, 410', 'tapOn ^Cancel$'])
    })

    it('finds the row on the PIN screen, which has no username field', async () => {
      const device = makePhone(
        { screen: ['^Cancel$'], elements: [row('bob', 100)] },
        {
          '231, 120': show(question('bob')),
          '^Cancel$': hide(question('bob'))
        }
      )
      await forgetUser(contextOf(device), 'bob', 'cancel')
      expect(taps(device)).toEqual(['tapOn 231, 120', 'tapOn ^Cancel$'])
    })

    it.each<[string, HierarchyNode[]]>([
      ['the name is only in the field', [field]],
      ['the field has no bounds', [{ id: USERNAME }, row('bob', 390)]],
      [
        'the name has no bounds',
        [{ bounds: box(20, 390, 350, 40), children: [{ text: 'bob' }] }]
      ],
      [
        'the row has no bounds',
        [{ children: [{ text: 'bob', bounds: box(32, 400, 60, 20) }] }]
      ],
      [
        'the only ancestor past the name holds another account',
        [
          {
            bounds: box(20, 350, 350, 80),
            children: [
              { text: 'ann', bounds: box(32, 360, 60, 20) },
              { text: 'bob', bounds: box(32, 400, 60, 20) }
            ]
          }
        ]
      ]
    ])('never guesses when %s', async (_, elements) => {
      const device = makeFakeDevice({ elements })
      await expect(
        forgetUser(contextOf(device), 'bob', 'cancel')
      ).rejects.toThrow(HarnessError)
      expect(taps(device)).toEqual([])
    })
  })
})

describe('the side menu', () => {
  const MENU = ['sideMenuButton', 'Close drawer', 'Logout', 'downArrow']

  it('opens before it logs out', async () => {
    const device = makeFakeDevice({ screen: MENU })
    await logout(contextOf(device), 'phone')
    expect(device.steps()).toEqual([
      'tapOn sideMenuButton',
      'assertVisible Close drawer',
      'tapOn Logout'
    ])
  })

  it('opens before its account list does', async () => {
    const device = makeFakeDevice({ screen: MENU })
    await openAccountList(contextOf(device), 'phone')
    expect(device.steps()).toEqual([
      'tapOn sideMenuButton',
      'assertVisible Close drawer',
      'tapOn downArrow',
      'waitForAnimationToEnd'
    ])
  })

  it('closes by the strip of the scene the menu leaves uncovered', async () => {
    const device = makePhone(
      {
        screen: ['Close drawer'],
        boundsOf: { 'Close drawer': box(0, 0, 390, 850) }
      },
      { '39, 425': hide('Close drawer') }
    )
    await closeSideMenu(contextOf(device), 'phone')
    expect(device.steps()).toEqual([
      'hierarchy',
      'tapOn 39, 425',
      'assertNotVisible Close drawer',
      'waitForAnimationToEnd'
    ])
  })

  it('never guesses where to tap to close it', async () => {
    const device = makeFakeDevice({ screen: ['Close drawer'] })
    await expect(closeSideMenu(contextOf(device))).rejects.toThrow(HarnessError)
    expect(taps(device)).toEqual([])
  })

  it.each(['cancel', 'forget'] as const)(
    "asks about the first account's button and answers %s",
    async answer => {
      const device = makePhone(
        { screen: ['sideMenuClose', '^Cancel$', '^Forget$'] },
        {
          sideMenuClose: show(question('bob')),
          '^Cancel$': hide(question('bob')),
          '^Forget$': hide(question('bob'))
        }
      )
      await forgetFromMenu(contextOf(device), 'bob', answer, 'phone')
      expect(device.log[0].params).toMatchObject({
        id: 'sideMenuClose',
        index: '0'
      })
      expect(taps(device)).toEqual([
        'tapOn sideMenuClose',
        answer === 'forget' ? 'tapOn ^Forget$' : 'tapOn ^Cancel$'
      ])
    }
  )

  it('fails before any answer when the first button is another account', async () => {
    const device = makePhone(
      { screen: ['sideMenuClose', '^Cancel$', '^Forget$'] },
      { sideMenuClose: show(question('ann')) }
    )
    await expect(
      forgetFromMenu(contextOf(device), 'bob', 'forget')
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
    expect(taps(device)).toEqual(['tapOn sideMenuClose'])
  })
})

describe('dismissSurvey', () => {
  it("taps the survey's own Dismiss, and passes when there is none", async () => {
    const device = makeFakeDevice()
    await dismissSurvey(contextOf(device), 'phone')
    expect(device.log).toEqual([
      {
        command: 'tapOn',
        params: expect.objectContaining({
          text: 'Dismiss',
          below: { text: 'How Did You Discover Edge?' },
          optional: true
        })
      }
    ])
  })
})

describe('confirmPassword', () => {
  it("types into the modal's field and submits with Enter", async () => {
    const device = makeFakeDevice({
      screen: ['Confirm Password', 'textInputModal.textInput']
    })
    await confirmPassword(contextOf(device), 'ann-password', 'phone')
    expect(device.steps()).toEqual([
      'assertVisible Confirm Password',
      'tapOn textInputModal.textInput',
      'inputText ann-password',
      'pressKey Enter'
    ])
    expect(device.inputs).toEqual([
      { field: 'textInputModal.textInput', text: 'ann-password' }
    ])
  })
})

describe('typeNewPin', () => {
  it.each(['Done', 'Next'] as const)(
    'sends the PIN as text, a digit at a time, then taps %s',
    async button => {
      const device = makeFakeDevice({ screen: [PIN_SCENE_TEXT, `^${button}$`] })
      await typeNewPin(contextOf(device), '3690', button, 'phone')
      expect(device.steps()).toEqual([
        `assertVisible ${PIN_SCENE_TEXT}`,
        'waitForAnimationToEnd',
        'inputText 3',
        'inputText 6',
        'inputText 9',
        'inputText 0',
        // The keyboard is gone, and no longer covers the button:
        'assertNotVisible ^1$',
        'waitForAnimationToEnd',
        `tapOn ^${button}$`
      ])
    }
  )

  it('taps no button while the keyboard still covers it', async () => {
    const device = makeFakeDevice({ screen: [PIN_SCENE_TEXT, '^Done$', '^1$'] })
    await expect(
      typeNewPin(contextOf(device), '3690', 'Done')
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
    expect(taps(device)).toEqual([])
  })
})

describe('setPassword', () => {
  it('fills the first field, moves to the second with Enter, and submits', async () => {
    const device = makeFakeDevice({ screen: ['undefined.textInput'] })
    await setPassword(contextOf(device), 'new-password', 'phone')
    expect(device.log[0].params).toMatchObject({
      id: 'undefined.textInput',
      index: '0'
    })
    expect(device.steps()).toEqual([
      'tapOn undefined.textInput',
      'inputText new-password',
      'pressKey Enter',
      'waitForAnimationToEnd',
      'inputText new-password',
      'pressKey Enter'
    ])
  })
})

describe('pickUsername', () => {
  const FIELD = ['undefined.clearIcon', 'undefined.textInput', '^Next$']

  it('empties the field, types, and goes on once the name is free', async () => {
    const device = makeFakeDevice({ screen: [...FIELD, 'Username available'] })
    await pickUsername(contextOf(device), 'bob', 'phone')
    expect(device.steps()).toEqual([
      'tapOn undefined.clearIcon',
      'tapOn undefined.textInput',
      'inputText bob',
      'assertVisible Username available',
      'tapOn ^Next$'
    ])
    expect(device.inputs).toEqual([
      { field: 'undefined.textInput', text: 'bob' }
    ])
  })

  it('never goes on with a name that is taken', async () => {
    const device = makeFakeDevice({
      screen: [...FIELD, 'Username already exists']
    })
    await expect(pickUsername(contextOf(device), 'bob')).rejects.toMatchObject({
      code: 'COMMAND_FAILED'
    })
    expect(taps(device)).not.toContain('tapOn ^Next$')
  })
})

describe('dismissCard', () => {
  it("swipes left inside the card's own bounds, past where it goes", async () => {
    const card = box(10, 700, 360, 80)
    const device = makeFakeDevice({
      screen: ['notifIp2Fa'],
      boundsOf: { notifIp2Fa: card }
    })
    const swipe = device.swipe.bind(device) as (
      params: unknown
    ) => ReturnType<FakeDevice['swipe']>
    device.swipe = async (params: unknown) => {
      hide('notifIp2Fa')(device)
      return await swipe(params)
    }
    await dismissCard(contextOf(device), 'notifIp2Fa', 'phone')
    expect(device.log.map(({ command }) => command)).toEqual([
      'hierarchy',
      'swipe',
      'assertNotVisible'
    ])
    // 85% and 15% of the card's width, along its middle:
    expect(device.log[1].params).toMatchObject({
      startX: 316,
      startY: 740,
      endX: 64,
      endY: 740
    })
    expect(CARD_SWIPE[0] - CARD_SWIPE[1]).toBeGreaterThan(25)
  })

  it('does nothing with no card', async () => {
    const device = makeFakeDevice({ screen: ['Buy Crypto'] })
    await dismissCard(contextOf(device), 'notifIp2Fa')
    expect(device.steps()).toEqual(['hierarchy'])
  })

  it('never guesses where the card is', async () => {
    const device = makeFakeDevice({ elements: [{ id: 'notifIp2Fa' }] })
    await expect(dismissCard(contextOf(device), 'notifIp2Fa')).rejects.toThrow(
      HarnessError
    )
    expect(device.steps()).toEqual(['hierarchy'])
  })
})
