import type { TapOnParams } from '@edge.app/mason-types/testing'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import { CARD_SWIPE, dismissCard } from '../rigs/cards'
import {
  confirmPassword,
  pickUsername,
  PIN_SCENE_TEXT,
  setPassword,
  typeNewPin
} from '../rigs/credentials'
import {
  MAX_SCROLLS,
  scrollClearOfTabs,
  TAB_BAR_ABOVE_LABEL
} from '../rigs/home'
import {
  PASSWORD_CLEAR,
  PASSWORD_INPUT,
  reachPasswordSignIn,
  SIGN_IN_TEXT,
  signInWithPassword,
  typeSignIn,
  USERNAME_INPUT
} from '../rigs/login'
import { dismissSurvey } from '../rigs/modals'
import {
  BIOMETRIC_TEXTS,
  exitPin,
  forgetUser,
  openPasswordUsers,
  openPinUsers,
  otherPin,
  outlastSceneSave,
  relaunchByPin,
  relaunchPastSurvey,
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
import { contextOf } from '../test/fakeContext'
import { type FakeDevice, hide, makeFakeDevice, show } from '../test/fakeDevice'
import { settle } from '../test/settle'
import { DEVELOP_APP_ID } from './appName'
import type { HierarchyNode } from './device'
import { BlockedError, CheckpointFailure, HarnessError } from './result'

const APP = DEVELOP_APP_ID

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

describe('relaunchByPin and relaunchPastSurvey', () => {
  const steps = [
    `killApp ${APP}`,
    `launchApp ${APP}`,
    'assertVisible Exit PIN',
    'assertVisible ann',
    'waitForAnimationToEnd',
    'hierarchy',
    'tapOn ^3$',
    'tapOn ^6$'
  ]
  const ann = { username: 'ann', pin: '36' }
  const atPin = (...more: string[]): FakeDevice =>
    makeFakeDevice({ screen: ['Exit PIN', 'ann', '^3$', '^6$', ...more] })

  it('start the app anew, look for biometrics and type the PIN', async () => {
    const device = atPin()
    await relaunchByPin(contextOf(device), ann, 'phone')
    expect(device.steps()).toEqual(steps)
  })

  it('dismiss the survey last, at the second login', async () => {
    const device = atPin('Dismiss')
    await relaunchPastSurvey(contextOf(device), ann, 'phone')
    expect(device.steps()).toEqual([...steps, 'tapOn Dismiss'])
  })

  it('type no PIN on a phone with an enrolled face', async () => {
    const device = atPin('Use Face ID')
    await expect(
      relaunchPastSurvey(contextOf(device), ann)
    ).rejects.toBeInstanceOf(BlockedError)
    expect(taps(device)).toEqual([])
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
      if (clock > 0) hide('Pin Bitcoin')(device.screen)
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
    const blocked = requireNoBiometrics(contextOf(device))
    // A blocked run, not a failed one or a harness error:
    await expect(blocked).rejects.toBeInstanceOf(BlockedError)
    await expect(blocked).rejects.toThrow(
      `The phone has an enrolled face or fingerprint: its PIN login shows "${offer}"`
    )
  })
})

describe('exitPin', () => {
  it('opens the password scene', async () => {
    const device = makeFakeDevice({
      screen: ['Exit PIN'],
      tapMoves: { 'Exit PIN': show(USERNAME_INPUT) }
    })
    await exitPin(contextOf(device), 'phone')
    expect(device.steps()).toEqual([
      'tapOn Exit PIN',
      `assertVisible ${USERNAME_INPUT}`
    ])
  })
})

describe('signInAs', () => {
  const ann = { username: 'ann', password: 'ann-password' }
  const typed = [
    { field: USERNAME_INPUT, text: 'ann' },
    { field: PASSWORD_INPUT, text: 'ann-password' }
  ]
  const typing = [
    `tapOn ${USERNAME_INPUT}`,
    'inputText ann',
    `tapOn ${PASSWORD_INPUT}`,
    'inputText ann-password',
    'pressKey Enter'
  ]

  it('empties both fields, each in its own way, before it types', async () => {
    const device = makeFakeDevice({
      screen: [USERNAME_INPUT, PASSWORD_INPUT, PASSWORD_CLEAR]
    })
    await signInAs(contextOf(device), ann, 'phone')
    expect(device.steps()).toEqual([
      // Focus leaves the username, so that the next tap there selects it:
      `tapOn ${PASSWORD_INPUT}`,
      `tapOn ${PASSWORD_CLEAR}`,
      `tapOn ${USERNAME_INPUT}`,
      'pressKey Backspace',
      ...typing
    ])
    expect(device.inputs).toEqual(typed)
  })

  it('types nothing when the password cannot be emptied', async () => {
    const device = makeFakeDevice({ screen: [USERNAME_INPUT, PASSWORD_INPUT] })
    await expect(signInAs(contextOf(device), ann)).rejects.toMatchObject({
      code: 'COMMAND_FAILED'
    })
    expect(device.inputs).toEqual([])
  })

  it('types as signInWithPassword does', async () => {
    const typer = makeFakeDevice({ screen: [USERNAME_INPUT, PASSWORD_INPUT] })
    await typeSignIn(contextOf(typer), ann)
    expect(typer.steps()).toEqual(typing)

    const signer = makeFakeDevice({
      screen: [SIGN_IN_TEXT, USERNAME_INPUT, PASSWORD_INPUT]
    })
    await signInWithPassword(contextOf(signer), ann)
    expect(signer.steps()).toEqual([`tapOn ${SIGN_IN_TEXT}`, ...typing])
  })
})

describe('openPinUsers', () => {
  it('taps the button by its id', async () => {
    const device = makeFakeDevice({
      elements: [{ id: 'usernameDropdownButton' }],
      screen: ['ann'],
      tapMoves: { usernameDropdownButton: show('bob') }
    })
    await openPinUsers(contextOf(device), 'ann', 'bob', 'phone')
    expect(taps(device)).toEqual(['tapOn usernameDropdownButton'])
    expect(device.steps()).toContain('assertVisible bob')
  })

  it("taps the active username's centre when the id is hidden", async () => {
    const device = makeFakeDevice({
      screen: ['ann'],
      boundsOf: { ann: box(100, 200, 81, 40) },
      tapMoves: { '141, 220': show('bob') }
    })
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

  it('never guesses when neither the button nor the username is there', async () => {
    const device = makeFakeDevice({ screen: ['Exit PIN'] })
    const opening = openPinUsers(contextOf(device), 'ann', 'bob')
    await expect(opening).rejects.toBeInstanceOf(HarnessError)
    await expect(opening).rejects.toThrow(
      'The hierarchy has no element showing exactly "ann"'
    )
    expect(taps(device)).toEqual([])
  })
})

describe('openPasswordUsers', () => {
  it('taps the chevron by its id', async () => {
    const device = makeFakeDevice({
      elements: [{ id: 'userDropdownIcon' }],
      screen: [USERNAME_INPUT],
      tapMoves: { userDropdownIcon: show('bob') }
    })
    await openPasswordUsers(contextOf(device), 'bob', 'phone')
    expect(taps(device)).toEqual(['tapOn userDropdownIcon'])
    // The field may hold the same name, so the list's is the one below it:
    expect(
      device.log.find(({ command }) => command === 'assertVisible')?.params
    ).toMatchObject({ text: 'bob', below: { id: USERNAME_INPUT } })
  })

  it("taps the field's right end, where the chevron lies, when the id is hidden", async () => {
    const device = makeFakeDevice({
      screen: [USERNAME_INPUT],
      boundsOf: { [USERNAME_INPUT]: box(20, 300, 350, 40) },
      tapMoves: { '350, 320': show('bob') }
    })
    await openPasswordUsers(contextOf(device), 'bob')
    expect(taps(device)).toEqual(['tapOn 350, 320'])
  })

  it('never guesses where the field is', async () => {
    const device = makeFakeDevice({ screen: [USERNAME_INPUT] })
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
      const device = makeFakeDevice({
        elements: [{ id: 'bob.deleteIcon' }],
        screen: ['^Cancel$', '^Forget$'],
        tapMoves: asking
      })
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
    const device = makeFakeDevice({
      elements: [{ id: 'bob.deleteIcon' }],
      screen: ['^Cancel$', '^Forget$'],
      tapMoves: { 'bob.deleteIcon': show(question('ann')) }
    })
    await expect(
      forgetUser(contextOf(device), 'bob', 'forget')
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
    expect(taps(device)).toEqual(['tapOn bob.deleteIcon'])
  })

  describe('with the button ids hidden', () => {
    /** The username field, prefilled with `bob`, over a list of two rows. */
    const field: HierarchyNode = {
      id: USERNAME_INPUT,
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
      const device = makeFakeDevice({
        screen: ['^Cancel$'],
        elements: [
          field,
          {
            bounds: box(20, 350, 350, 80),
            children: [row('ann', 350), row('bob', 390)]
          }
        ],
        // Halfway between the text's right edge, 92, and the row's, 370:
        tapMoves: {
          '231, 410': show(question('bob')),
          '^Cancel$': hide(question('bob'))
        }
      })
      await forgetUser(contextOf(device), 'bob', 'cancel', 'phone')
      expect(taps(device)).toEqual(['tapOn 231, 410', 'tapOn ^Cancel$'])
    })

    it('never takes the name in the field, even as a node with no id', async () => {
      const device = makeFakeDevice({
        screen: ['^Cancel$'],
        elements: [
          // The field's text as its own node, inside the field's bounds:
          {
            id: USERNAME_INPUT,
            bounds: box(20, 300, 350, 40),
            children: [{ text: 'bob', bounds: box(32, 310, 60, 20) }]
          },
          row('bob', 390)
        ],
        tapMoves: {
          '231, 410': show(question('bob')),
          '^Cancel$': hide(question('bob'))
        }
      })
      await forgetUser(contextOf(device), 'bob', 'cancel')
      expect(taps(device)).toEqual(['tapOn 231, 410', 'tapOn ^Cancel$'])
    })

    it("takes a row that also holds its delete button's glyph", async () => {
      // The close icon's font glyph, alone and joined to a label:
      const glyphRow = (glyph: string): HierarchyNode => ({
        bounds: box(20, 390, 350, 40),
        children: [
          { text: 'bob', bounds: box(32, 400, 60, 20) },
          { text: glyph, bounds: box(330, 400, 20, 20) }
        ]
      })
      for (const glyph of ['\ue60b', '\ue60b, bob']) {
        const device = makeFakeDevice({
          screen: ['^Cancel$'],
          elements: [glyphRow(glyph)],
          tapMoves: {
            '231, 410': show(question('bob')),
            '^Cancel$': hide(question('bob'))
          }
        })
        await forgetUser(contextOf(device), 'bob', 'cancel')
        expect(taps(device)).toEqual(['tapOn 231, 410', 'tapOn ^Cancel$'])
      }
    })

    it('finds the row on the PIN screen, which has no username field', async () => {
      const device = makeFakeDevice({
        screen: ['^Cancel$'],
        elements: [row('bob', 100)],
        tapMoves: {
          '231, 120': show(question('bob')),
          '^Cancel$': hide(question('bob'))
        }
      })
      await forgetUser(contextOf(device), 'bob', 'cancel')
      expect(taps(device)).toEqual(['tapOn 231, 120', 'tapOn ^Cancel$'])
    })

    it.each<[string, HierarchyNode[]]>([
      ['the name is only in the field', [field]],
      ['the field has no bounds', [{ id: USERNAME_INPUT }, row('bob', 390)]],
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
      ],
      [
        'a glyph in the only ancestor past the name labels another account',
        [
          {
            bounds: box(20, 350, 350, 80),
            children: [
              { text: '\ue60b, ann', bounds: box(32, 360, 60, 20) },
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
    const device = makeFakeDevice({
      screen: ['Close drawer'],
      boundsOf: { 'Close drawer': box(0, 0, 390, 850) },
      tapMoves: { '39, 425': hide('Close drawer') }
    })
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

  it('never guesses when "Close drawer" is not there', async () => {
    const device = makeFakeDevice({ screen: ['Logout'] })
    const closing = closeSideMenu(contextOf(device))
    await expect(closing).rejects.toBeInstanceOf(HarnessError)
    await expect(closing).rejects.toThrow('The hierarchy has no "Close drawer"')
    expect(taps(device)).toEqual([])
  })

  it.each(['cancel', 'forget'] as const)(
    "asks about the first account's button and answers %s",
    async answer => {
      const device = makeFakeDevice({
        screen: ['sideMenuClose', '^Cancel$', '^Forget$'],
        tapMoves: {
          sideMenuClose: show(question('bob')),
          '^Cancel$': hide(question('bob')),
          '^Forget$': hide(question('bob'))
        }
      })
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
    const device = makeFakeDevice({
      screen: ['sideMenuClose', '^Cancel$', '^Forget$'],
      tapMoves: { sideMenuClose: show(question('ann')) }
    })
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
      'hierarchy',
      'tapOn undefined.textInput',
      'inputText bob',
      'hierarchy',
      'assertVisible Username available',
      'hierarchy',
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
      hide('notifIp2Fa')(device.screen)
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

describe('scrollClearOfTabs', () => {
  /** The Home tab's label, 20 high, so the bar begins 60 above it at 740. */
  const TAB = box(20, 800, 60, 20)

  /** A Home whose list moves up by `step` with each scroll. */
  function makeHome(
    texts: Record<string, NonNullable<HierarchyNode['bounds']>>,
    step = 100
  ): FakeDevice {
    const boundsOf: typeof texts = { Home: TAB, ...texts }
    const device = makeFakeDevice({ screen: Object.keys(boundsOf), boundsOf })
    const scroll = device.scroll.bind(device) as (
      params: unknown
    ) => ReturnType<FakeDevice['scroll']>
    device.scroll = async (params: unknown) => {
      for (const text of Object.keys(texts)) {
        const { y, ...rest } = boundsOf[text]
        boundsOf[text] = { ...rest, y: y - step }
      }
      return await scroll(params)
    }
    return device
  }

  const scrolls = (device: FakeDevice): number =>
    device.steps().filter(step => step.startsWith('scroll')).length

  it('scrolls none when the text is already clear of the bar', async () => {
    const device = makeHome({ 'Spend Crypto': box(20, 600, 100, 20) })
    await scrollClearOfTabs(device, 'Spend Crypto')
    expect(device.steps()).toEqual(['hierarchy'])
  })

  it('scrolls while the bar covers the text, though the label lies lower', async () => {
    // Ends at 750: above the label at 800, but under the bar from 740:
    expect(TAB_BAR_ABOVE_LABEL * TAB.height).toBe(60)
    const device = makeHome({ 'Spend Crypto': box(20, 730, 100, 20) })
    await scrollClearOfTabs(device, 'Spend Crypto')
    expect(scrolls(device)).toBe(1)
  })

  it('scrolls a text far below the bar up until it is clear', async () => {
    const device = makeHome({ 'See All': box(20, 1100, 100, 20) })
    await scrollClearOfTabs(device, 'See All')
    expect(scrolls(device)).toBe(4)
  })

  it('scrolls a text that is not in the hierarchy yet into view', async () => {
    // An Android dump leaves an off-screen node out, so "See All" joins the
    // hierarchy after the first scroll, at 800, still under the bar:
    const device = makeHome({ 'See All': box(20, 900, 100, 20) })
    hide('See All')(device.screen)
    const scroll = device.scroll.bind(device) as (
      params: unknown
    ) => ReturnType<FakeDevice['scroll']>
    device.scroll = async (params: unknown) => {
      const result = await scroll(params)
      if (!device.screen.includes('See All')) show('See All')(device.screen)
      return result
    }
    await scrollClearOfTabs(device, 'See All')
    expect(scrolls(device)).toBe(2)
  })

  it('fails as the app when the text never shows', async () => {
    const device = makeFakeDevice({ screen: ['Home'], boundsOf: { Home: TAB } })
    const scrolling = scrollClearOfTabs(device, 'See All')
    await expect(scrolling).rejects.toBeInstanceOf(CheckpointFailure)
    await expect(scrolling).rejects.toThrow(
      `Home shows no "See All" after ${MAX_SCROLLS} scrolls`
    )
    expect(scrolls(device)).toBe(MAX_SCROLLS)
  })

  it('fails as the app when the text stays under the bar', async () => {
    const device = makeHome({ 'See All': box(20, 790, 100, 20) }, 0)
    const scrolling = scrollClearOfTabs(device, 'See All')
    await expect(scrolling).rejects.toBeInstanceOf(CheckpointFailure)
    await expect(scrolling).rejects.toThrow(
      `Home's "See All" stays under the tab bar after ${MAX_SCROLLS} scrolls`
    )
  })

  it('fails as the harness when the text shows with no bounds', async () => {
    const device = makeFakeDevice({
      elements: [{ text: 'Home', bounds: TAB }, { text: 'See All' }]
    })
    const scrolling = scrollClearOfTabs(device, 'See All')
    await expect(scrolling).rejects.toBeInstanceOf(HarnessError)
    await expect(scrolling).rejects.toThrow(
      'The hierarchy gives no bounds for Home\'s "See All"'
    )
    expect(scrolls(device)).toBe(0)
  })

  it('fails as the harness when the Home tab is not in the hierarchy', async () => {
    const device = makeFakeDevice({
      screen: ['See All'],
      boundsOf: { 'See All': box(20, 100, 100, 20) }
    })
    const scrolling = scrollClearOfTabs(device, 'See All')
    await expect(scrolling).rejects.toBeInstanceOf(HarnessError)
    await expect(scrolling).rejects.toThrow('Home tab')
    expect(scrolls(device)).toBe(0)
  })
})

describe('reachPasswordSignIn', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  /** Makes each look at the screen take 10 s, and counts the looks. */
  const ticking = (device: FakeDevice): { looks: number } => {
    const count = { looks: 0 }
    const hierarchy = device.hierarchy.bind(device)
    device.hierarchy = async () => {
      count.looks += 1
      const screen = await hierarchy()
      jest.setSystemTime(Date.now() + 10000)
      return screen
    }
    return count
  }

  /** The username field, as the hierarchy gives it, by its id. */
  const field = { [USERNAME_INPUT]: box(20, 300, 350, 40) }

  it('stops on the password sign-in scene', async () => {
    const device = makeFakeDevice({ screen: [USERNAME_INPUT], boundsOf: field })
    ticking(device)
    await settle(reachPasswordSignIn(contextOf(device), 60000, 'phone'))
    expect(device.steps()).toEqual(['hierarchy'])
  })

  it('opens the password sign-in from the landing', async () => {
    const device = makeFakeDevice({ screen: [SIGN_IN_TEXT] })
    ticking(device)
    await settle(reachPasswordSignIn(contextOf(device), 60000, 'phone'))
    expect(device.steps()).toEqual(['hierarchy', `tapOn ${SIGN_IN_TEXT}`])
  })

  it('looks again until a login screen comes', async () => {
    const device = makeFakeDevice({ screen: ['Deleting'], boundsOf: field })
    const count = ticking(device)
    const hierarchy = device.hierarchy.bind(device)
    device.hierarchy = async () => {
      if (count.looks === 2) device.screen.push(USERNAME_INPUT)
      return await hierarchy()
    }
    await settle(reachPasswordSignIn(contextOf(device), 60000, 'phone'))
    expect(count.looks).toBe(3)
  })

  it('fails as the app once its time is out', async () => {
    const device = makeFakeDevice({ screen: ['Deleting'] })
    const count = ticking(device)
    const reaching = settle(
      reachPasswordSignIn(contextOf(device), 60000, 'phone')
    )
    await expect(reaching).rejects.toBeInstanceOf(CheckpointFailure)
    await expect(reaching).rejects.toThrow(
      'The app did not go back to its login screens within 60 s; it shows "Deleting"'
    )
    // The looks start at 0 to 60 s, and the one at 60 s is the last:
    expect(count.looks).toBe(7)
  })
})
