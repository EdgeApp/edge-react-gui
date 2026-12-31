/** An account's life: made, signed in to, renamed, and deleted. */
import { asArray, asBoolean, asObject, asOptional, asString } from 'cleaners'

import { EXIT } from '../../../src/cli/client/exitCodes'
import type { Account } from '../accounts'
import { asAvailable, asLocalUsers, asLoginKey, asOk } from '../answers'
import type { Device } from '../device'
import type { Group } from '../groups'

const asInfo = asObject({
  username: asOptional(asString),
  rootLoginId: asString,
  keyLogin: asBoolean,
  newAccount: asBoolean,
  passwordLogin: asBoolean
})
const asMessages = asArray(
  asObject({
    loginId: asString,
    username: asString,
    otpResetPending: asBoolean
  })
)
const asName = asObject({ username: asString })
const asRules = asObject({ passed: asBoolean, noUpperCase: asBoolean })

export const group: Group = {
  name: 'accounts',
  engines: 2,
  proves: [
    'account-info',
    'change-password',
    'change-username',
    'check-password',
    'check-password-rules',
    'create-account',
    'delete-remote-account',
    'fetch-login-messages',
    'fix-username',
    'forget-account',
    'get-login-key',
    'local-users',
    'login-with-key',
    'login-with-password',
    'logout'
  ],
  refuses: {
    'delete-password':
      'the login server has no route for it, https://github.com/EdgeApp/edge-core-js/issues/770'
  },

  async run(ctx) {
    const { check, equal, succeeded, refused, knownBug, accounts, secrets } =
      ctx
    const one = ctx.device('one')
    const available = async (
      username: string
    ): Promise<ReturnType<typeof asAvailable>> =>
      await one.read(
        ['username-available', `--username=${username}`],
        asAvailable
      )
    const signInElsewhere = async (
      label: string,
      device: Device,
      account: Account
    ): Promise<void> => {
      succeeded(label, await accounts.signIn(device, account))
    }

    // Made, and its session kept:
    const account = await accounts.make(one)
    const username = account.username ?? ''
    const made = await one.run(['account-info'])
    succeeded('The saved session serves the next command', made)
    const { rootLoginId, ...info } = asInfo(made.json)
    equal('It is the new account', info, {
      username,
      keyLogin: false,
      newAccount: true,
      passwordLogin: false
    })
    equal('A name in use is not free', await available(username), {
      username,
      available: false
    })
    await knownBug(
      'https://github.com/EdgeApp/edge-core-js/issues/766',
      'Duplicated userId',
      async () => {
        refused(
          'Nobody else can take the name',
          await one.run(['create-account', `--username=${username}`], {
            env: {
              EDGE_CLI_NEW_PASSWORD: secrets.makePassword(),
              EDGE_CLI_NEW_PIN: secrets.makePin()
            }
          }),
          'USERNAME_ERROR',
          EXIT.VALIDATION
        )
      }
    )
    equal(
      'A name is tidied the way the server knows it',
      await one.read(
        ['fix-username', `--username= ${username.toUpperCase()} `],
        asName
      ),
      { username }
    )

    // Its password:
    const checkPassword = async (password: string): Promise<boolean> => {
      const { ok } = await one.read(['check-password'], asOk, {
        env: { EDGE_CLI_PASSWORD: password }
      })
      return ok
    }
    const [password] = account.passwords
    check('Its password checks', await checkPassword(password))
    check(
      'Another does not',
      !(await checkPassword(secrets.makePassword())),
      'it does'
    )
    const rules = async (
      candidate: string
    ): Promise<ReturnType<typeof asRules>> =>
      await one.read(['check-password-rules'], asRules, {
        env: { EDGE_CLI_NEW_PASSWORD: candidate }
      })
    equal('A good password passes the rules', await rules(password), {
      passed: true,
      noUpperCase: false
    })
    equal(
      'The rules see what one lacks',
      (await rules(secrets.makePassword().toLowerCase())).noUpperCase,
      true
    )

    // What the device knows of it:
    equal(
      'The device lists the account',
      await one.read(['local-users'], asLocalUsers),
      { localUsers: [{ loginId: rootLoginId, username }] }
    )
    equal(
      'The login server has no message for it',
      await one.read(['fetch-login-messages'], asMessages),
      [{ loginId: rootLoginId, username, otpResetPending: false }]
    )

    // Signed out, and in again each way:
    const { loginKey } = await one.read(['get-login-key'], asLoginKey)
    account.loginKey = loginKey
    await one.ok(['logout'])
    refused(
      'Signed out, the next command has no session',
      await one.run(['account-info']),
      'USAGE',
      EXIT.USAGE
    )
    await one.ok(
      [
        'login-with-key',
        `--username-or-login-id=${rootLoginId}`,
        '--use-login-id'
      ],
      { env: { EDGE_CLI_LOGIN_KEY: loginKey } }
    )
    equal(
      'The login key signs in on a device that knows the account',
      await one.read(['account-info'], asInfo),
      { ...info, rootLoginId, keyLogin: true, newAccount: false }
    )
    await one.ok(['logout'])
    await accounts.signIn(one, account)
    equal('The password signs in', await one.read(['account-info'], asInfo), {
      ...info,
      rootLoginId,
      newAccount: false,
      passwordLogin: true
    })
    await one.ok(['engine-stop'])
    check('The engine stops', await one.engineGone())
    refused(
      'No session outlives its engine',
      await one.run(['account-info']),
      'USAGE',
      EXIT.USAGE
    )

    // A changed password, on a device that never saw the account:
    await accounts.signIn(one, account)
    const newPassword = accounts.nextPassword(account)
    await one.ok(['change-password'], {
      env: { EDGE_CLI_NEW_PASSWORD: newPassword }
    })
    const two = ctx.device('two')
    refused(
      'The old password is refused on another device',
      await two.run(['login-with-password', `--username=${username}`], {
        env: { EDGE_CLI_PASSWORD: password }
      }),
      'PASSWORD_ERROR',
      EXIT.AUTH
    )
    await signInElsewhere('The new one signs in there', two, account)
    equal(
      'To the same account',
      (await two.read(['account-info'], asInfo)).rootLoginId,
      rootLoginId
    )

    // Forgotten by one device, and by no other:
    await two.ok(['logout'])
    await two.ok(['forget-account', `--root-login-id=${rootLoginId}`])
    equal(
      'A device can forget the account',
      await two.read(['local-users'], asLocalUsers),
      { localUsers: [] }
    )
    equal('The server still has it', await available(username), {
      username,
      available: false
    })
    await two.done()

    // An account with a PIN alone is given a name and a password:
    const light = await accounts.make(one, { light: true })
    const lightInfo = await one.read(['account-info'], asInfo)
    equal('An account can have no name', lightInfo.username ?? null, null)
    const name = accounts.freeName()
    equal('The name it will take is free', await available(name), {
      username: name,
      available: true
    })
    light.username = name
    await one.ok(['change-username', `--username=${name}`], {
      env: { EDGE_CLI_PASSWORD: light.passwords[0] }
    })
    equal('Then the name is taken', await available(name), {
      username: name,
      available: false
    })
    const three = ctx.device('three')
    await signInElsewhere(
      'Its new name and password sign in on another device',
      three,
      light
    )
    const named = await three.read(['account-info'], asInfo)
    equal(
      'To the account that had none',
      [named.username, named.rootLoginId],
      [name, light.loginId]
    )

    // Deleted, which only the server can tell the other device. A PIN
    // sign-in always asks it:
    await three.ok(['logout'])
    const pinSignIn: [string[], { env: Record<string, string> }] = [
      ['login-with-pin', `--username-or-login-id=${name}`],
      { env: { EDGE_CLI_PIN: light.pin } }
    ]
    await three.ok(...pinSignIn)
    await three.ok(['logout'])
    await accounts.readKeys(one)
    await one.ok(['delete-remote-account', '--yes'])
    accounts.gone(light)
    refused(
      'A deleted account is gone for the device that knew it',
      await three.run(...pinSignIn),
      'USERNAME_ERROR',
      EXIT.VALIDATION
    )
    equal('Its name is free again', await available(name), {
      username: name,
      available: true
    })
    await three.done()

    // The login server has no way to delete a password:
    await accounts.signIn(one, account)
    refused(
      'A password cannot be deleted',
      await one.run(['delete-password']),
      'INTERNAL_ERROR',
      EXIT.GENERIC,
      'HTTP status 405'
    )
    const four = ctx.device('four')
    await signInElsewhere('It still signs in on another device', four, account)
    await four.done()
  }
}
