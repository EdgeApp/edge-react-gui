/** The accounts a group makes, and their deletion at its end. */
import { asArray, asMaybe, asObject, asString } from 'cleaners'

import { CheckpointFailure } from '../../e2e/core/result'
import { cliErrorCode } from '../../e2e/rigs/edgeCli'
import { asAvailable, asLocalUsers, asLoginKey } from './answers'
import {
  type CliAnswer,
  describeAnswer,
  describeError,
  refusalDetails,
  SYNC_MS
} from './checks'
import { type Device, mustSucceed } from './device'
import type { Secrets } from './secrets'

/** Between two looks at whether the server knows an account's address. */
const ADDRESS_POLL_MS = 2000

/** What this module needs of a device. */
export type AccountDevice = Pick<
  Device,
  'name' | 'run' | 'ok' | 'read' | 'stopEngine' | 'done'
>

export interface Account {
  /** Its name in messages: the one it was given, or would have been. */
  readonly label: string
  /** Made without a username. */
  readonly light: boolean
  /** Where it was made, and where it is deleted. */
  readonly device: AccountDevice
  /** Set it when the group gives a light account a name. */
  username?: string
  /** The newest first: `Accounts.nextPassword` adds one. */
  passwords: string[]
  /** Set it when the group changes it. */
  pin: string
  /** Set it while 2FA is on. */
  otpKey?: string
  /** Known once `create-account` answers: its `rootLoginId`. */
  loginId?: string
  /**
   * Read for an account without a username. A group may set it for another,
   * and the clean-up then has one more way in.
   */
  loginKey?: string
  /** Set by `Accounts.gone` and by the clean-up. */
  deleted: boolean
}

const asSessionAnswer = asObject({ rootLoginId: asString })
const asKeyIds = asObject({ allKeys: asArray(asObject({ id: asString })) })

export class Accounts {
  readonly all: Account[] = []
  private readonly secrets: Secrets
  private readonly makeName: () => string
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number

  constructor(opts: {
    secrets: Secrets
    makeName: () => string
    sleep: (ms: number) => Promise<void>
    now?: () => number
  }) {
    this.secrets = opts.secrets
    this.makeName = opts.makeName
    this.sleep = opts.sleep
    this.now = opts.now ?? Date.now
  }

  /** A username no account has, and no other call answers. */
  freeName(): string {
    return this.makeName()
  }

  /**
   * Makes an account, whose session the device then has. With `light` it has
   * no username, and so signs in by its PIN and its login key alone.
   */
  async make(
    device: AccountDevice,
    opts: { light?: boolean } = {}
  ): Promise<Account> {
    const { light = false } = opts
    const name = this.makeName()
    const account: Account = {
      label: light ? `${name} (no username)` : name,
      light,
      device,
      username: light ? undefined : name,
      passwords: [this.secrets.makePassword()],
      pin: this.secrets.makePin(),
      deleted: false
    }
    // Before the call, so one half made is still cleaned up:
    this.all.push(account)

    const { rootLoginId } = await device.read(
      [
        'create-account',
        ...(account.username == null ? [] : [`--username=${account.username}`])
      ],
      asSessionAnswer,
      {
        env: {
          // The command wants one even without a username, when it is unused:
          EDGE_CLI_NEW_PASSWORD: account.passwords[0],
          EDGE_CLI_NEW_PIN: account.pin
        }
      }
    )
    account.loginId = rootLoginId
    if (account.username == null) {
      const { loginKey } = await device.read(['get-login-key'], asLoginKey)
      account.loginKey = loginKey
    }
    return account
  }

  /**
   * Signs in by password, with the 2FA key when the account has one. A
   * device's first sign-in reads the account from the servers; a later one
   * is offline, with a sync behind it.
   */
  async signIn(device: AccountDevice, account: Account): Promise<CliAnswer> {
    return mustSucceed(
      await this.passwordSignIn(device, account, account.passwords[0])
    )
  }

  /**
   * One password sign-in, and its answer. The login server lets a device in
   * from an address the account has used, but can take some seconds to count
   * the address that made the account, and says so meanwhile. That refusal
   * alone is waited out, for up to `SYNC_MS`:
   * https://github.com/EdgeApp/edge-login-server/issues/212
   */
  private async passwordSignIn(
    device: AccountDevice,
    account: Account,
    password: string
  ): Promise<CliAnswer> {
    const env: Record<string, string> = { EDGE_CLI_PASSWORD: password }
    if (account.otpKey != null) env.EDGE_CLI_OTP_KEY = account.otpKey
    const deadline = this.now() + SYNC_MS
    for (;;) {
      const answer = await device.run(
        ['login-with-password', `--username=${account.username ?? ''}`],
        { env }
      )
      if (!isUnknownAddress(answer) || this.now() >= deadline) return answer
      await this.sleep(ADDRESS_POLL_MS)
    }
  }

  /**
   * A password for the group to change to. The old ones are kept, so the
   * clean-up gets in whichever way the change went.
   */
  nextPassword(account: Account): string {
    const password = this.secrets.makePassword()
    account.passwords.unshift(password)
    return password
  }

  /**
   * Reads every key of the account the device is signed in to, so that they
   * are hidden and searched for. The clean-up does it for each account it
   * deletes; a group that deletes one itself calls this before.
   */
  async readKeys(device: AccountDevice): Promise<void> {
    const { allKeys } = await device.read(['all-keys'], asKeyIds)
    for (const { id } of allKeys) {
      await device.ok(['get-raw-private-key', `--wallet-id=${id}`])
    }
  }

  /** Call it when the group itself deleted the account. */
  gone(account: Account): void {
    account.deleted = true
  }

  /**
   * Deletes every account left and stops every device, those with a live
   * engine first, so each engine the clean-up starts has a place. Answers
   * what went wrong.
   */
  async cleanUp(devices: AccountDevice[], live: string[]): Promise<string[]> {
    const problems: string[] = []
    const attempt = async (
      what: string,
      fn: () => Promise<void>
    ): Promise<void> => {
      await fn().catch((error: unknown) => {
        problems.push(`${what}: ${describeError(error)}`)
      })
    }

    const isLive = (device: AccountDevice): boolean =>
      live.includes(device.name)
    const liveFirst = [
      ...devices.filter(isLive),
      ...devices.filter(device => !isLive(device))
    ]
    for (const device of liveFirst) {
      const left = this.all.filter(
        account => account.device === device && !account.deleted
      )
      for (const account of left) {
        await attempt(`${account.label} was not deleted`, async () => {
          await this.delete(account, async () => {
            await attempt(
              `${account.label}: its keys were not read`,
              async () => {
                await this.readKeys(device)
              }
            )
          })
        })
      }
      await attempt(`${device.name} was not stopped`, async () => {
        await device.done()
      })
    }
    return problems
  }

  /** `signedIn` is called in a session of the account, before it goes. */
  private async delete(
    account: Account,
    signedIn: () => Promise<void>
  ): Promise<void> {
    const { device, light, loginId, loginKey } = account
    // Its creation never answered, so the engine may still be at it. A stop
    // waits for that, and the servers then know:
    if (loginId == null) await device.stopEngine({ drain: true })

    const refusals = new Set<string>()
    const worked = (answer: CliAnswer): boolean => {
      if (answer.code === 0) return true
      refusals.add(`${answer.command} answered ${describeAnswer(answer)}`)
      return false
    }
    const succeeds = async (
      args: string[],
      env: Record<string, string> = {}
    ): Promise<boolean> => worked(await device.run(args, { env }))
    const deleteSession = async (): Promise<boolean> => {
      await signedIn()
      account.deleted = await succeeds(['delete-remote-account', '--yes'])
      return account.deleted
    }

    if (loginId != null && (await this.hasSession(account))) {
      if (await deleteSession()) return
    }

    const signIns: Array<() => Promise<boolean>> = []

    if (account.username != null) {
      // A failed look leaves the ways in that need no name:
      const answer = await device
        .read(
          ['username-available', `--username=${account.username}`],
          asAvailable
        )
        .catch((error: unknown): undefined => {
          refusals.add(describeError(error))
          return undefined
        })
      // Once an address has too many vouchers, a password sign-in to a login
      // that does not exist asks for a CAPTCHA. That would read as an account
      // not deleted when it was never made, so the name decides:
      if (answer?.available === false) {
        for (const password of account.passwords) {
          signIns.push(async () =>
            worked(await this.passwordSignIn(device, account, password))
          )
        }
      } else if (answer?.available === true && !light) {
        // Never made, or deleted by a call whose answer was lost. One made
        // without a name may still be there without it:
        account.deleted = true
        return
      }
    }
    if (loginId != null && loginKey != null) {
      signIns.push(
        async () =>
          await succeeds(
            [
              'login-with-key',
              `--username-or-login-id=${loginId}`,
              '--use-login-id'
            ],
            { EDGE_CLI_LOGIN_KEY: loginKey }
          )
      )
    }
    if (light) {
      const ids =
        loginId == null ? await this.unknownLightLogins(device) : [loginId]
      if (ids.length === 0) {
        account.deleted = true
        return
      }
      for (const id of ids) {
        signIns.push(
          async () =>
            await succeeds(
              [
                'login-with-pin',
                `--username-or-login-id=${id}`,
                '--use-login-id'
              ],
              { EDGE_CLI_PIN: account.pin }
            )
        )
      }
    }

    for (const attempt of signIns) {
      if ((await attempt()) && (await deleteSession())) return
    }
    throw new CheckpointFailure(
      refusals.size === 0 ? 'no way to sign in' : [...refusals].join('; ')
    )
  }

  /** Whether the device's saved session is this account's. */
  private async hasSession(account: Account): Promise<boolean> {
    const { json } = await account.device.run(['account-info'])
    return asMaybe(asSessionAnswer)(json)?.rootLoginId === account.loginId
  }

  /** Logins on the device without a username that no account here claims. */
  private async unknownLightLogins(device: AccountDevice): Promise<string[]> {
    const { localUsers } = await device.read(['local-users'], asLocalUsers)
    return localUsers
      .filter(
        user =>
          user.username == null &&
          !this.all.some(account => account.loginId === user.loginId)
      )
      .map(user => user.loginId)
  }
}

/** Refused with 2FA's code, but because the address is new to the account. */
const isUnknownAddress = (answer: CliAnswer): boolean =>
  cliErrorCode(answer) === 'OTP_REQUIRED' &&
  refusalDetails(answer).reason === 'ip'
