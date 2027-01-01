import { describe, expect, it } from '@jest/globals'

import {
  describeScenario,
  onFakeClock,
  runOnEdge
} from '../../../test/scenarioOnEdge'
import guest from './guest.e2e'

describeScenario(
  'a guest account',
  guest.scenarios.nameAndLimits,
  [
    'slide-one',
    'slide-two',
    'no-username-asked',
    'backup-card',
    'backup-modal',
    'backup-without-tabs',
    'back-on-home',
    'settings-account',
    'still-a-guest',
    'settings-options',
    'no-connection-for-guests',
    'card-after-login',
    'full-account',
    'guest-stays-saved'
  ],
  [
    ['skipAsksName', 'slide-two'],
    ['noCard', 'no-username-asked'],
    ['otherCardTitle', 'no-username-asked'],
    ['tabsFloat', 'backup-modal'],
    ['noUsername', 'back-on-home'],
    ['guestWithoutId', 'back-on-home'],
    ['otherNameInSettings', 'full-account'],
    ['guestHasSettings', 'back-on-home'],
    ['guestHasPinLogin', 'still-a-guest'],
    ['guestConnects', 'settings-options'],
    ['cardStaysAway', 'no-connection-for-guests'],
    ['guestForgotten', 'full-account'],
    ['losesFirstLetter', 'card-after-login']
  ]
)

describe('signInChecked', () => {
  onFakeClock()

  it('types a name again when the phone lost its first letter', async () => {
    const { error, logs } = await runOnEdge(guest.scenarios.nameAndLimits, [
      'losesFirstLetterOnce'
    ])
    expect(error).toBeUndefined()
    expect(logs.join()).toContain('username, try 1 of 3: the field holds')
  })
})
