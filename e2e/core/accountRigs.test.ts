import type { TapOnParams } from '@edge.app/mason-types/testing'
import { describe, expect, it } from '@jest/globals'

import {
  PASSWORD_CLEAR,
  PASSWORD_INPUT,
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
  relaunchToPin,
  requireNoBiometrics,
  SCENE_SAVE_MS,
  signInAs,
  typePin
} from '../rigs/savedAccounts'
import { forgetFromMenu, logout, openAccountList } from '../rigs/sideMenu'
import { contextOf } from '../test/fakeContext'
import { type FakeDevice, hide, makeFakeDevice, show } from '../test/fakeDevice'
import { DEVELOP_APP_ID } from './appName'
import type { HierarchyNode } from './device'
import { BlockedError, HarnessError } from './result'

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
