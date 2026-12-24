// A wallet that already holds transactions, for a scenario's
// `ctx.standingKeys(walletType)`:
//
//   - the keys are read from the testing Space's `standing-keys/` objects,
//     private, made once from the Maestro suite's tester accounts
//     (`testerConfig.json`); `index.json` lists them by wallet type. Only
//     the signed `getObject` reaches the bucket, and nothing is written;
//   - redact.ts remembers the key object, and every long value and line in
//     it, the moment it is read. The session then withholds its answers
//     (edgeCli.ts `withholdAnswers`): the wallet's transactions and sync logs
//     hold its addresses and the other side's, which nothing remembers;
//   - the scenario's own CLI session imports the key object as it is
//     (`create-wallet --keys=@env`, the JSON in `EDGE_CLI_WALLET_KEYS`, never
//     in an argument), so the wallet keeps its format and derivation and
//     finds its transactions; core makes the wallet's own storage keys. It
//     is never the lane's shared account, which later scenarios sign in to
//     without the refusal or the withheld answers below;
//   - the scenario gets the wallet's id, name and stored transaction count,
//     never the key. Nothing is sent from it: `ctx.cli` refuses every
//     spending command once it is called, and the lint refuses the spec a
//     rig or command that spends (core/lint.ts `lintStandingSpends`).

import {
  asArray,
  asBoolean,
  asEither,
  asJSON,
  asNumber,
  asObject,
  asString,
  asUnknown,
  type Cleaner
} from 'cleaners'

import { errorMessage } from '../../src/util/errorMessage'
import type { CliRunner } from '../core/cliCalls'
import { STANDING_WALLET, type StandingKeys } from '../core/context'
import { BlockedError, HarnessError } from '../core/result'
import { loginIdToBase64 } from '../core/worlds'
import { cliStep } from './edgeCli'
import { Blocked } from './errors'
import type { LaneAccount } from './freshAccount'
import { remember } from './redact'
import type { WorldStore } from './secretWorlds'

/** Where the standing keys are in the testing Space. */
export const STANDING_PREFIX = 'standing-keys/'

/** The list of standing keys by wallet type. */
export const STANDING_INDEX = `${STANDING_PREFIX}index.json`

/** The fewest and most transactions a standing wallet holds. */
export const STANDING_MIN_TRANSACTIONS = 2
export const STANDING_MAX_TRANSACTIONS = 99

/** Core's storage keys, which core makes afresh at import and which are never stored. */
const STORAGE_KEYS = ['dataKey', 'syncKey']

/** The plugin's key object, imported as it is. */
export type PluginKeys = Record<string, string | number | boolean>

const WALLET_TYPE = /^wallet:[a-z0-9-]+$/
const OBJECT_NAME = /^standing-keys\/[a-z0-9-]+\.json$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value != null && typeof value === 'object' && !Array.isArray(value)

/**
 * A cleaner's refusal, carrying the words to throw in place of the
 * cleaner's own, which can quote the value.
 */
class Refused extends TypeError {}

/** Runs a cleaner, and throws `why` in place of whatever it threw. */
const naming =
  <T>(cleaner: Cleaner<T>, why: string): Cleaner<T> =>
  raw => {
    try {
      return cleaner(raw)
    } catch (error) {
      throw error instanceof Refused ? error : new Refused(why)
    }
  }

/** Runs a cleaner built from `naming`, and throws only the words it named. */
const unwrapped =
  <T>(cleaner: Cleaner<T>): Cleaner<T> =>
  raw => {
    try {
      return cleaner(raw)
    } catch (error) {
      // `asObject` appends the field's path to the message; the words do not need it:
      throw error instanceof Refused
        ? new TypeError(error.message.replace(/ at \S+$/, ''))
        : error
    }
  }

/** A plain object, which `asObject` alone does not tell from an array. */
const asRecord: Cleaner<Record<string, unknown>> = raw => {
  if (Array.isArray(raw))
    throw new TypeError('Expected an object, got an array')
  return asObject(asUnknown)(raw)
}

/** A string that matches a pattern. */
const asMatching =
  (pattern: RegExp): Cleaner<string> =>
  raw => {
    const text = asString(raw)
    if (!pattern.test(text)) throw new TypeError(`Expected ${String(pattern)}`)
    return text
  }

/** A transaction count from 2 to 99. */
const asCount: Cleaner<number> = raw => {
  const count = asNumber(raw)
  if (
    !Number.isInteger(count) ||
    count < STANDING_MIN_TRANSACTIONS ||
    count > STANDING_MAX_TRANSACTIONS
  ) {
    throw new TypeError('Expected a count')
  }
  return count
}

const asKeyValue = asEither(asString, asNumber, asBoolean)

/** A non-empty key object of strings, numbers and booleans without core's storage keys. */
const asPluginKeys: Cleaner<PluginKeys> = raw => {
  const why = 'its keys are not a non-empty object'
  const keys = naming(asRecord, why)(raw)
  if (Object.keys(keys).length === 0) throw new Refused(why)
  const stored = STORAGE_KEYS.filter(name => name in keys)
  if (stored.length > 0) {
    throw new Refused(`its keys hold ${stored.join(' and ')}`)
  }
  for (const [name, value] of Object.entries(keys)) {
    naming(
      asKeyValue,
      `its keys' ${name} is not a string, number or boolean`
    )(value)
  }
  return keys as PluginKeys
}

const asStandingKeyFields = asObject({
  walletType: naming(
    asMatching(WALLET_TYPE),
    'its walletType is not a wallet type'
  ),
  keys: asPluginKeys,
  /** How many transactions the wallet held when it was stored. */
  transactions: naming(
    asCount,
    `its transactions is not a whole number from ${STANDING_MIN_TRANSACTIONS} to ${STANDING_MAX_TRANSACTIONS}`
  )
})

/** One standing key object, as the Space holds it. */
export type StandingKey = ReturnType<typeof asStandingKeyFields>

/**
 * Cleans a standing key object, or throws naming the field that is wrong and
 * never a value: a wallet type, a non-empty key object of strings, numbers
 * and booleans without core's storage keys, and a count from 2 to 99. The
 * script that stores the keys runs it on each object before it uploads it.
 */
export const asStandingKey: Cleaner<StandingKey> = unwrapped(raw =>
  asStandingKeyFields(naming(asRecord, 'it is not an object')(raw))
)

const asIndexEntry = asObject({
  /** The object's full name, under `STANDING_PREFIX`. */
  object: asMatching(OBJECT_NAME),
  walletType: asMatching(WALLET_TYPE)
  // The pre-step also writes each key's `transactions`, for people who read
  // the index; the count a scenario gets is the key object's own.
})

/** One entry of `index.json`. */
export type StandingIndexEntry = ReturnType<typeof asIndexEntry>

const asIndexFields: Cleaner<StandingIndexEntry[]> = raw => {
  const { keys } = naming(
    asObject({ keys: asArray(asUnknown) }),
    'it has no keys list'
  )(raw)
  return keys.map((entry, index) =>
    naming(
      asIndexEntry,
      `its entry ${index} is not an object name and a wallet type`
    )(entry)
  )
}

/** Cleans `index.json`, or throws naming what is wrong. */
export const asStandingIndex: Cleaner<StandingIndexEntry[]> =
  unwrapped(asIndexFields)

/** `asStandingIndex` of the index's text, which throws a `SyntaxError` when it is not JSON. */
const asStandingIndexText: Cleaner<StandingIndexEntry[]> = unwrapped(
  asJSON(asIndexFields)
)

/** The object's text, its key object's JSON, and each value and line in that, for redact.ts. */
function secretsOf(text: string, parsed: unknown): string[] {
  const out = [text]
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      out.push(value)
      out.push(...value.split('\n').map(line => line.trim()))
    } else if (Array.isArray(value)) {
      value.forEach(walk)
    } else if (isRecord(value)) {
      Object.values(value).forEach(walk)
    }
  }
  // The key object alone: the wallet type is no secret, and hiding it would
  // garble every line that names it.
  if (isRecord(parsed)) {
    walk(parsed.keys)
    if (isRecord(parsed.keys)) out.push(JSON.stringify(parsed.keys))
  }
  return out
}

/** A string that is not empty. */
const asFilled: Cleaner<string> = raw => {
  const text = asString(raw)
  if (text === '') throw new TypeError('Expected a non-empty string')
  return text
}

/** The wallets of a `wait-for-all-wallets` or `currency-wallets` answer. */
const asWalletIds = asArray(asObject({ walletId: asString }))

const asAccountInfoAnswer = asObject({ rootLoginId: asString })
const asCreateWalletAnswer = asObject({ walletId: asFilled })
const asWaitAnswer = asObject({ unloadedWallets: asWalletIds })
const asWalletsAnswer = asObject({ currencyWallets: asWalletIds })

export interface StandingKeysDeps {
  /** The scenario's CLI session. */
  cli: CliRunner & { withholdAnswers: () => void }
  /** The testing Space; reached on the first call, and kept. */
  store: () => Promise<WorldStore>
  /**
   * The lane's shared account, which outlives the scenario: a key is never
   * imported into it, where later scenarios would sign in to the wallet
   * without the spend refusal or the withheld answers.
   */
  laneAccount?: LaneAccount
}

/** One scenario's `ctx.standingKeys`. */
export function makeStandingKeys(deps: StandingKeysDeps): StandingKeys {
  const { cli } = deps
  let store: Promise<WorldStore> | undefined

  const failed = (why: string): HarnessError =>
    new HarnessError(`Standing keys: ${why}`)
  const blocked = (why: string): BlockedError =>
    new BlockedError(`Standing keys: ${why}`)

  /** An object's text, or undefined when it is missing. */
  const read = async (object: string): Promise<string | undefined> => {
    store ??= deps.store()
    try {
      const { s3, space } = await store
      const bytes = await s3.getObject(space.key, space.bucket, object)
      return bytes?.toString('utf8')
    } catch (error) {
      // A refusal, such as Mason's of the testing Space, stays a refusal.
      // The harness counts only core's `BlockedError` as blocked
      // (core/harness.ts), so the runner's `Blocked` (by class or name, as
      // errors.ts `statusOf` reads it) becomes one:
      if (error instanceof BlockedError) throw error
      if (
        error instanceof Blocked ||
        (error instanceof Error && error.name === 'Blocked')
      ) {
        throw blocked(errorMessage(error))
      }
      throw failed(errorMessage(error))
    }
  }

  /**
   * Runs one CLI command that must succeed, cleans its answer, and never
   * quotes it: an answer of another shape fails with `refused`.
   */
  const step = async <T>(
    args: string[],
    asAnswer: Cleaner<T>,
    refused: string,
    env: Record<string, string> = {}
  ): Promise<T> => {
    const answer = await cliStep(cli, args, env).catch((error: unknown) => {
      throw failed(errorMessage(error))
    })
    try {
      return asAnswer(answer)
    } catch {
      throw failed(refused)
    }
  }

  const pick = async (walletType: string): Promise<StandingIndexEntry> => {
    const text = await read(STANDING_INDEX)
    if (text == null) {
      throw blocked(
        `the testing Space has no ${STANDING_INDEX}: the standing keys were never stored`
      )
    }
    let entries: StandingIndexEntry[]
    try {
      entries = asStandingIndexText(text)
    } catch (error) {
      throw blocked(
        `${STANDING_INDEX} is not a standing key index: ${
          error instanceof TypeError ? error.message : 'it is not JSON'
        }`
      )
    }
    const entry = entries.find(entry => entry.walletType === walletType)
    if (entry == null) {
      throw blocked(`${STANDING_INDEX} lists no ${walletType} key`)
    }
    return entry
  }

  const load = async (
    walletType: string,
    object: string
  ): Promise<StandingKey> => {
    const text = await read(object)
    if (text == null) throw blocked(`the testing Space has no ${object}`)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      remember(text)
      throw blocked(`${object} is not JSON`)
    }
    // Before anything else is done with it, a malformed one included:
    remember(secretsOf(text, parsed))
    let key: StandingKey
    try {
      key = asStandingKey(parsed)
    } catch (error) {
      throw blocked(
        `${object} is not a standing key: ${
          error instanceof TypeError ? error.message : 'it does not clean'
        }`
      )
    }
    if (key.walletType !== walletType) {
      throw blocked(`${object} is not a ${walletType} key`)
    }
    return key
  }

  /** Refuses an import into the lane's shared account. */
  const notShared = async (): Promise<void> => {
    const shared = deps.laneAccount?.account?.loginId
    if (shared == null) return
    const { rootLoginId } = await step(
      ['account-info'],
      asAccountInfoAnswer,
      'account-info answered no rootLoginId'
    )
    let loginId: string
    try {
      loginId = loginIdToBase64(rootLoginId)
    } catch {
      throw failed('account-info answered a rootLoginId that is not a login id')
    }
    if (loginId === shared) {
      throw failed(
        "the CLI is signed in to the lane's shared account, which later scenarios use; import the key into an account of the scenario's own"
      )
    }
  }

  return async walletType => {
    await notShared()
    const { object } = await pick(walletType)
    const key = await load(walletType, object)
    // Its transactions and sync logs hold addresses nothing remembers:
    cli.withholdAnswers()
    const { walletId } = await step(
      ['create-wallet', `--type=${walletType}`, '--keys=@env'],
      asCreateWalletAnswer,
      'create-wallet answered no walletId',
      { EDGE_CLI_WALLET_KEYS: JSON.stringify(key.keys) }
    )
    // Core answers once the key is attached, before the wallet loads, and
    // `rename-wallet` finds only a loaded one:
    const { unloadedWallets } = await step(
      ['wait-for-all-wallets'],
      asWaitAnswer,
      'wait-for-all-wallets answered no list of unloaded wallets'
    )
    const { currencyWallets } = await step(
      ['currency-wallets'],
      asWalletsAnswer,
      'currency-wallets answered no list of wallets'
    )
    const has = (list: Array<{ walletId: string }>): boolean =>
      list.some(wallet => wallet.walletId === walletId)
    if (has(unloadedWallets) || !has(currencyWallets)) {
      throw failed('the imported wallet did not load')
    }
    await step(
      ['rename-wallet', `--wallet-id=${walletId}`, `--name=${STANDING_WALLET}`],
      asUnknown,
      ''
    )
    return {
      walletId,
      name: STANDING_WALLET,
      transactions: key.transactions
    }
  }
}
