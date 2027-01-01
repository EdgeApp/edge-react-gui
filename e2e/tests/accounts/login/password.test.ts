import { describeScenario } from '../../../test/scenarioOnEdge'
import passwordLogin from './password.e2e'

describeScenario(
  'the password login',
  passwordLogin.scenarios.refusals,
  [
    'small-letters',
    'no-password',
    'unknown-username',
    'wrong-password',
    'right-password'
  ],
  [
    ['capitalsStay', undefined],
    ['blankPasswordPasses', 'small-letters'],
    ['refusalSaysNothing', 'small-letters'],
    ['unknownNameToldApart', 'no-password'],
    ['wrongPasswordPasses', 'unknown-username']
  ]
)
