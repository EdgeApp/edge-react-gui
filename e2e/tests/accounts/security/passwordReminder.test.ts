import { describe, expect, it } from '@jest/globals'

import { expectNoReminder } from '../../../rigs/passwordReminder'
import { contextOf } from '../../../test/fakeContext'
import { makeFakeDevice } from '../../../test/fakeDevice'
import { describeScenario, onFakeClock } from '../../../test/scenarioOnEdge'
import { settle } from '../../../test/settle'
import passwordReminder from './passwordReminder.e2e'

describeScenario(
  'the password reminder',
  passwordReminder.scenarios.afterPinLogins,
  [
    'first-pin-login',
    'reminded',
    'in-notification-center',
    'wrong-password',
    'password-changed',
    'reminded-again',
    'old-password',
    'right-password',
    'not-asked-again',
    'signed-in-anew'
  ],
  [
    ['remindsAtOnce', undefined],
    ['neverReminds', 'first-pin-login'],
    ['notInCenter', 'reminded'],
    ['remindsInRecent', 'reminded'],
    ['anyPasswordPasses', 'in-notification-center'],
    ['forgotDoesNothing', 'wrong-password'],
    ['oldPasswordPasses', 'reminded-again'],
    ['cardStays', 'old-password'],
    ['asksAgainAtOnce', 'right-password'],
    ['rightPasswordIgnored', 'right-password'],
    ['changeStaysOnPhone', 'not-asked-again']
  ]
)

describeScenario(
  "the reminder's count after a changed password",
  passwordReminder.scenarios.countStartsAgain,
  ['first-pin-login', 'reminded', 'password-changed', 'not-asked-at-once'],
  [['countKeepsOn', 'password-changed']]
)

describe('expectNoReminder', () => {
  onFakeClock()

  it('fails on a card that comes some seconds after the login', async () => {
    const device = makeFakeDevice({ screen: ['Assets'] })
    setTimeout(() => {
      device.screen.push('notifPassword')
    }, 9000)
    device.hierarchy = async () => ({
      children: device.screen.map(id => ({ id }))
    })
    const error = await settle(
      expectNoReminder(contextOf(device), 'phone').catch(
        (error: unknown) => error
      )
    )
    expect(String(error)).toContain('no reminder is due')
  })
})
