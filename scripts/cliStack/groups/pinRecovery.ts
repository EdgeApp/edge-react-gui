/** The PIN, and recovery by questions on another device. */
import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asObject,
  asString
} from 'cleaners'

import { EXIT } from '../../../src/cli/client/exitCodes'
import { asOk } from '../answers'
import type { CliAnswer } from '../checks'
import type { Group } from '../groups'

const asInfo = asObject({
  username: asString,
  pinLogin: asBoolean,
  recoveryLogin: asBoolean
})
const asPin = asObject({ pin: asEither(asString, asNull) })
const asQuestions = asObject({ questions: asArray(asString) })

/** The device keeps its copy of a deleted PIN until its next login sync. */
const DELETE_PIN_BUG = 'https://github.com/EdgeApp/edge-core-js/issues/771'

const QUESTIONS = ['Which street was first?', 'Which teacher was best?']

export const group: Group = {
  name: 'pinRecovery',
  engines: 2,
  proves: [
    'change-pin',
    'change-recovery',
    'check-pin',
    'delete-pin',
    'delete-recovery',
    'fetch-recovery-questions',
    'get-pin',
    'login-with-pin',
    'login-with-recovery'
  ],
  refuses: {},

  async run(ctx) {
    const {
      check,
      equal,
      succeeded,
      refused,
      poll,
      knownBug,
      accounts,
      secrets
    } = ctx
    const one = ctx.device('one')
    const account = await accounts.make(one)
    const username = account.username ?? ''

    /** A PIN that is none of these. */
    const otherPin = (...pins: string[]): string => {
      for (;;) {
        const pin = secrets.makePin()
        if (!pins.includes(pin)) return pin
      }
    }
    const pinSignIn = async (pin: string): Promise<CliAnswer> =>
      await one.run(['login-with-pin', `--username-or-login-id=${username}`], {
        env: { EDGE_CLI_PIN: pin }
      })
    const checkPin = async (pin: string): Promise<boolean> => {
      const { ok } = await one.read(['check-pin'], asOk, {
        env: { EDGE_CLI_PIN: pin }
      })
      return ok
    }
    const readPin = async (): Promise<string | null> =>
      (await one.read(['get-pin'], asPin)).pin

    // The PIN it was made with. No check shows one when it fails:
    const oldPin = account.pin
    const newPin = otherPin(oldPin)
    check('get-pin answers the PIN', (await readPin()) === oldPin)
    check('check-pin knows it', await checkPin(oldPin))
    check('check-pin knows another is wrong', !(await checkPin(newPin)))
    await one.ok(['logout'])
    refused(
      'A wrong PIN is refused',
      await pinSignIn(otherPin(oldPin, newPin)),
      'PASSWORD_ERROR',
      EXIT.AUTH
    )
    succeeded('The PIN signs in', await pinSignIn(oldPin))
    equal(
      'It is a PIN session of the account',
      await one.read(['account-info'], asInfo),
      { username, pinLogin: true, recoveryLogin: false }
    )

    // Changed:
    account.pin = newPin
    await one.ok(['change-pin'], { env: { EDGE_CLI_NEW_PIN: newPin } })
    check('get-pin answers the new PIN', (await readPin()) === newPin)
    await one.ok(['logout'])
    refused(
      'The old PIN is refused once changed',
      await pinSignIn(oldPin),
      'PASSWORD_ERROR',
      EXIT.AUTH
    )
    succeeded('The new PIN signs in', await pinSignIn(newPin))

    // Deleted:
    await one.ok(['delete-pin'])
    await knownBug(
      DELETE_PIN_BUG,
      'the CLI answered: the old one',
      async () => {
        // Twice, since a login sync may get in before the first look:
        for (const isLast of [false, true]) {
          const pin = await readPin()
          check(
            'Deleted, the PIN is gone from the device at once',
            pin == null,
            pin === newPin ? 'the old one' : 'another'
          )
          if (isLast) return
          await one.ok(['change-pin'], { env: { EDGE_CLI_NEW_PIN: newPin } })
          await one.ok(['delete-pin'])
        }
      }
    )
    await poll(
      'A login sync takes it from the device',
      async () => (await readPin()) == null,
      gone => (gone ? true : undefined)
    )
    await one.ok(['logout'])
    refused(
      'A deleted PIN is refused',
      await pinSignIn(newPin),
      'PIN_DISABLED',
      EXIT.AUTH
    )

    // Recovery, on a device that never saw the account:
    await accounts.signIn(one, account)
    const answers = QUESTIONS.map(() => secrets.makeAnswer())
    const { recoveryKey } = await one.read(
      [
        'change-recovery',
        ...QUESTIONS.map(question => `--question=${question}`),
        '--answer=@env'
      ],
      asObject({ recoveryKey: asString }),
      { env: { EDGE_CLI_NEW_RECOVERY_ANSWERS: JSON.stringify(answers) } }
    )
    const two = ctx.device('two')
    const askQuestions = async (): Promise<CliAnswer> =>
      await two.run(['fetch-recovery-questions', `--username=${username}`], {
        env: { EDGE_CLI_RECOVERY_KEY: recoveryKey }
      })
    const recover = async (given: string[]): Promise<CliAnswer> =>
      await two.run(
        ['login-with-recovery', `--username=${username}`, '--answer=@env'],
        {
          env: {
            EDGE_CLI_RECOVERY_KEY: recoveryKey,
            EDGE_CLI_RECOVERY_ANSWERS: JSON.stringify(given)
          }
        }
      )
    const asked = await askQuestions()
    succeeded('Another device can ask the questions', asked)
    equal('They are the ones set', asQuestions(asked.json).questions, QUESTIONS)
    refused(
      'One wrong answer is refused',
      await recover([answers[0], secrets.makeAnswer()]),
      'PASSWORD_ERROR',
      EXIT.AUTH
    )
    succeeded('The right answers sign in', await recover(answers))
    equal(
      'It is a recovery session of the account',
      await two.read(['account-info'], asInfo),
      { username, pinLogin: false, recoveryLogin: true }
    )
    await two.ok(['logout'])

    await one.ok(['delete-recovery'])
    refused(
      'The key is refused once recovery is deleted',
      await askQuestions(),
      'USERNAME_ERROR',
      EXIT.VALIDATION
    )
    refused(
      'So are the right answers',
      await recover(answers),
      'USERNAME_ERROR',
      EXIT.VALIDATION
    )
    await two.done()
  }
}
