// Accounts nobody has used before, for a scenario's `ctx.freshAccount()` and
// `ctx.newCredentials()`:
//
//   - the credentials are random, and the password and PIN live in this
//     process's memory only. The password is remembered by redact.ts; the PIN
//     is too short for that, so no error, line or record made here holds
//     either. The username is an argument of the CLI's, which cli.log keeps;
//   - the account is made with the scenario's own CLI session, which is left
//     signed in to it, and the stack's control server then sets whether the
//     login server challenges a new device's password login.
//
// What keeps an `enforce` account challenged while its peer stays signed in
// is in e2e/README.md, Fresh accounts. The engine that made the PIN login
// holds the token that does it, so nothing here stops the engine.

import { randomBytes } from 'node:crypto'

import { errorMessage } from '../../src/util/errorMessage'
import { type CliRunner, parseCliJson } from '../core/cliCalls'
import type {
  AccountMaker,
  Credentials,
  FreshAccount,
  FreshAccountOptions
} from '../core/context'
import { HarnessError } from '../core/result'
import { loginIdToBase64 } from '../core/worlds'
import { cliErrorCode } from '../rigs/edgeCli'
import { remember } from './redact'
import type { ControlClient } from './stacks/restore'

const DIGITS = '0123456789'
const LOWER = 'abcdefghijklmnopqrstuvwxyz'

/**
 * How long a new account's creation and the logout after it may take
 * together. Core first syncs a login 30 to 60 s after it opens, and that sync
 * is a full login which a logout does not recall: it would add a success
 * after the access log was cleared. The account opens inside the engine, at a
 * time `create-account` does not say, so the clock starts before that call,
 * once the CLI's engine runs: its start can be slow, and opens no account.
 */
export const FIRST_SESSION_MS = 25_000

/** The fresh account the scenarios of a lane share, held by lanes.ts. */
export interface LaneAccount {
  account?: FreshAccount
}

export interface FreshAccountDeps {
  /** The scenario's CLI session, when its spec declares `cli: true`. */
  cli?: CliRunner
  control: Pick<ControlClient, 'ipValidation'>
  runId: string
  /** Given in a lane only. */
  laneAccount?: LaneAccount
  now?: () => number
}

/** Draws characters, none likelier than another: a byte past the last whole run of the alphabet is skipped. */
function draw(
  alphabet: string,
  length: number,
  random: (size: number) => Uint8Array
): string {
  const limit = 256 - (256 % alphabet.length)
  let out = ''
  while (out.length < length) {
    for (const byte of random(length - out.length)) {
      if (byte < limit) out += alphabet[byte % alphabet.length]
    }
  }
  return out
}

/** Random credentials, in letters and digits a phone's keyboard types as they are. */
export function newCredentials(
  runId: string,
  random: (size: number) => Uint8Array = randomBytes
): Credentials {
  const password = draw(LOWER.toUpperCase() + LOWER + DIGITS, 24, random)
  remember(password)
  return {
    username: `e2e-${runId}-${draw(LOWER + DIGITS, 8, random)}`,
    password,
    pin: draw(DIGITS, 4, random)
  }
}

/** The account functions of one scenario. */
export function makeFreshAccounts(deps: FreshAccountDeps): AccountMaker {
  const { cli, control, runId, laneAccount, now = Date.now } = deps

  const stepFailed = (command: string, why: string): HarnessError =>
    new HarnessError(`Fresh account: ${command} ${why}`)

  /** Runs one CLI step, and answers its JSON, or nothing when it printed none. */
  const step = async (
    args: string[],
    env: Record<string, string> = {}
  ): Promise<Record<string, unknown>> => {
    if (cli == null) {
      throw new HarnessError("A fresh account needs the spec's cli: true")
    }
    const failed = (why: string): HarnessError => stepFailed(args[0], why)
    const answer = await cli.run(args, env).catch((error: unknown) => {
      throw failed(`did not run: ${errorMessage(error)}`)
    })
    if (answer.killed === true) throw failed('was killed at its time limit')
    if (answer.code !== 0) {
      const code = cliErrorCode(answer)
      throw failed(
        `exited ${answer.code}${code == null ? '' : ` with ${code}`}`
      )
    }
    return (parseCliJson(answer.stdout) ?? {}) as Record<string, unknown>
  }

  /** Runs one CLI step that must answer a string field. */
  const stepField = async (
    field: string,
    args: string[],
    env?: Record<string, string>
  ): Promise<string> => {
    const value = (await step(args, env))[field]
    if (typeof value !== 'string') {
      throw stepFailed(args[0], `answered no ${field}`)
    }
    return value
  }

  let last: Promise<unknown> = Promise.resolve()
  /**
   * Runs one account's steps after those of every call before it, however
   * they ended: each step reads the session the CLI saved last, which would
   * otherwise be another account's.
   */
  const inTurn = async <T>(steps: () => Promise<T>): Promise<T> => {
    const turn = last.then(steps)
    last = turn.catch(() => {})
    return await turn
  }

  const make = async (
    ipValidation: 'bypass' | 'enforce'
  ): Promise<FreshAccount> => {
    const credentials = newCredentials(runId)
    const { username, password, pin } = credentials
    // Starts the engine when none runs, and answers once it is ready:
    if (ipValidation === 'enforce') await step(['engine-status'])
    const started = now()
    let sessionId = await stepField(
      'sessionId',
      ['create-account', `--username=${username}`],
      { EDGE_CLI_NEW_PASSWORD: password, EDGE_CLI_NEW_PIN: pin }
    )
    if (ipValidation === 'enforce') {
      // Only a login's reply carries the token that keeps later syncs out of
      // the access log, and an account's creation is not one. So the session
      // without a token ends before its first sync, and a PIN login, which
      // always asks the server, gets one:
      await step(['logout'])
      const tookMs = now() - started
      if (tookMs >= FIRST_SESSION_MS) {
        throw new HarnessError(
          `Fresh account: create-account and logout took ${Math.round(
            tookMs / 1000
          )} s together, and a sync due 30 to 60 s after the account opened may still sign in, so the next login might not be challenged: the stack is too slow`
        )
      }
      sessionId = await stepField(
        'sessionId',
        ['login-with-pin', `--username-or-login-id=${username}`],
        { EDGE_CLI_PIN: pin }
      )
    }
    const rootLoginId = await stepField('rootLoginId', ['account-info'])
    let loginId: string
    try {
      loginId = loginIdToBase64(rootLoginId)
    } catch {
      throw stepFailed(
        'account-info',
        'answered a rootLoginId that is not base58'
      )
    }
    await control
      .ipValidation(loginId, ipValidation)
      .catch((error: unknown) => {
        throw new HarnessError(
          `Fresh account: setting ${ipValidation} failed: ${errorMessage(
            error
          )}`
        )
      })
    return { ...credentials, loginId, sessionId }
  }

  return {
    newCredentials: () => newCredentials(runId),

    async freshAccount(options: FreshAccountOptions = {}) {
      const { ipValidation = 'bypass', shared = false } = options
      if (shared && ipValidation === 'enforce') {
        throw new HarnessError(
          "Fresh account: a shared account cannot have ipValidation 'enforce': the next scenario's sign-in would be challenged"
        )
      }
      return await inTurn(async () => {
        if (!shared || laneAccount == null) return await make(ipValidation)
        const { account } = laneAccount
        if (account == null) return (laneAccount.account = await make('bypass'))
        const sessionId = await stepField(
          'sessionId',
          ['login-with-password', `--username=${account.username}`],
          { EDGE_CLI_PASSWORD: account.password }
        )
        return { ...account, sessionId }
      })
    }
  }
}
