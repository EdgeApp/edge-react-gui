import { describe, expect, it } from '@jest/globals'

import {
  describeScenario,
  onFakeClock,
  runOnEdge
} from '../../../test/scenarioOnEdge'
import createRules from './rules.e2e'

describeScenario(
  'account creation',
  createRules.scenarios.eachStep,
  [
    'name-short',
    'name-short-stays',
    'name-not-ascii',
    'name-not-ascii-stays',
    'name-taken',
    'name-taken-stays',
    'back-to-sign-in',
    'back-to-welcome',
    'name-free',
    'password-short',
    'password-mismatch',
    'back-to-username',
    'password-only-letters',
    'back-to-password',
    'three-terms',
    'back-to-pin',
    'four-terms',
    'review-open',
    'review-closed',
    'default-wallets',
    'last-wallets',
    'logged-out',
    'signed-in-by-pin'
  ],
  [
    ['shortNamePasses', undefined],
    ['nonAsciiNamePasses', 'name-short-stays'],
    ['takenNamePasses', 'name-taken'],
    ['capitalsStay', 'back-to-welcome'],
    ['weakPasswordPasses', 'name-free'],
    ['mismatchPasses', 'password-short'],
    ['backLosesName', 'password-mismatch'],
    ['lettersRefused', 'back-to-username'],
    ['passwordKept', 'back-to-password'],
    ['threeTermsPass', 'back-to-password'],
    ['reviewStaysShut', 'four-terms'],
    ['reviewStaysOpen', 'review-open'],
    ['ipCardStays', 'default-wallets'],
    ['listStaysPut', 'default-wallets'],
    ['logoutToCreation', 'last-wallets'],
    ['letterInPin', 'logged-out'],
    ['pinKept', 'logged-out'],
    ['termsKept', 'back-to-pin'],
    ['noTermsLink', 'back-to-pin'],
    ['noBitcoinWallet', 'review-closed']
  ]
)

describe('the new password', () => {
  onFakeClock()

  it('no picture is taken of a password scene or the review', async () => {
    const { checkpoints, error } = await runOnEdge(
      createRules.scenarios.eachStep
    )
    expect(error).toBeUndefined()
    const pictured = checkpoints
      .filter(({ opts }) => opts.screenshot !== false)
      .map(({ id }) => id)
    expect(
      pictured.filter(id => /^(password|review)-|^back-to-password$/.test(id))
    ).toEqual([])
  })
})
