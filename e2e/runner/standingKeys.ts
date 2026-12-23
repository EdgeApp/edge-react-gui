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
//     finds its transactions; core makes the wallet's own storage keys;
//   - the scenario gets the wallet's id, name and stored transaction count,
//     never the key. Nothing is sent from it: `ctx.cli` refuses every
//     spending command once it is called, and the lint refuses the spec a
//     rig or command that spends (core/lint.ts `lintStandingSpends`).

import { errorMessage } from '../../src/util/errorMessage'
import type { CliRunner } from '../core/cliCalls'
import { STANDING_WALLET, type StandingKeys } from '../core/context'
import { BlockedError, HarnessError } from '../core/result'
import { cliStep } from './edgeCli'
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

/** One standing key object, as the Space holds it. */
export interface StandingKey {
  walletType: string
  keys: PluginKeys
  /** How many transactions the wallet held when it was stored. */
  transactions: number
}

/** One entry of `index.json`. */
export interface StandingIndexEntry {
  /** The object's full name, under `STANDING_PREFIX`. */
  object: string
  walletType: string
  transactions: number
}

const WALLET_TYPE = /^wallet:[a-z0-9-]+$/
const OBJECT_NAME = /^standing-keys\/[a-z0-9-]+\.json$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value != null && typeof value === 'object' && !Array.isArray(value)

const isCount = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= STANDING_MIN_TRANSACTIONS &&
  value <= STANDING_MAX_TRANSACTIONS

/**
 * Cleans a standing key object, or throws naming the field that is wrong and
 * never a value: a wallet type, a non-empty key object of strings, numbers
 * and booleans without core's storage keys, and a count from 2 to 99. The
 * script that stores the keys runs it on each object before it uploads it.
 */
export function asStandingKey(raw: unknown): StandingKey {
  if (!isRecord(raw)) throw new TypeError('it is not an object')
  const { walletType, keys, transactions } = raw
  if (typeof walletType !== 'string' || !WALLET_TYPE.test(walletType)) {
    throw new TypeError('its walletType is not a wallet type')
  }
  if (!isRecord(keys) || Object.keys(keys).length === 0) {
    throw new TypeError('its keys are not a non-empty object')
  }
  const stored = STORAGE_KEYS.filter(name => name in keys)
  if (stored.length > 0) {
    throw new TypeError(`its keys hold ${stored.join(' and ')}`)
  }
  for (const [name, value] of Object.entries(keys)) {
    if (!['string', 'number', 'boolean'].includes(typeof value)) {
      throw new TypeError(
        `its keys' ${name} is not a string, number or boolean`
      )
    }
  }
  if (!isCount(transactions)) {
    throw new TypeError(
      `its transactions is not a whole number from ${STANDING_MIN_TRANSACTIONS} to ${STANDING_MAX_TRANSACTIONS}`
    )
  }
  return {
    walletType,
    keys: keys as PluginKeys,
    transactions
  }
}

/** Cleans `index.json`, or throws naming what is wrong. */
export function asStandingIndex(raw: unknown): StandingIndexEntry[] {
  if (!isRecord(raw) || !Array.isArray(raw.keys)) {
    throw new TypeError('it has no keys list')
  }
  return raw.keys.map((entry: unknown, index) => {
    if (
      !isRecord(entry) ||
      typeof entry.object !== 'string' ||
      !OBJECT_NAME.test(entry.object) ||
      typeof entry.walletType !== 'string' ||
      !WALLET_TYPE.test(entry.walletType) ||
      !isCount(entry.transactions)
    ) {
      throw new TypeError(`its entry ${index} is not an object, type and count`)
    }
    return {
      object: entry.object,
      walletType: entry.walletType,
      transactions: entry.transactions
    }
  })
}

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

export interface StandingKeysDeps {
  /** The scenario's CLI session. */
  cli: CliRunner & { withholdAnswers: () => void }
  /** The testing Space; reached on the first call, and kept. */
  store: () => Promise<WorldStore>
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
      throw failed(errorMessage(error))
    }
  }

  /** Runs one CLI command that must succeed, and never quotes its answer. */
  const step = async (
    args: string[],
    env: Record<string, string> = {}
  ): Promise<Record<string, unknown>> =>
    await cliStep(cli, args, env).catch((error: unknown) => {
      throw failed(errorMessage(error))
    })

  const pick = async (walletType: string): Promise<StandingIndexEntry> => {
    const text = await read(STANDING_INDEX)
    if (text == null) {
      throw blocked(
        `the testing Space has no ${STANDING_INDEX}: the standing keys were never stored`
      )
    }
    let entries: StandingIndexEntry[]
    try {
      entries = asStandingIndex(JSON.parse(text))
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

  return async walletType => {
    const { object } = await pick(walletType)
    const key = await load(walletType, object)
    // Its transactions and sync logs hold addresses nothing remembers:
    cli.withholdAnswers()
    const made = await step(
      ['create-wallet', `--type=${walletType}`, '--keys=@env'],
      { EDGE_CLI_WALLET_KEYS: JSON.stringify(key.keys) }
    )
    const walletId = made.walletId
    if (typeof walletId !== 'string' || walletId === '') {
      throw failed('create-wallet answered no walletId')
    }
    // Core answers once the key is attached, before the wallet loads, and
    // `rename-wallet` finds only a loaded one:
    const waited = await step(['wait-for-all-wallets'])
    const listed = await step(['currency-wallets'])
    const has = (list: unknown): boolean =>
      Array.isArray(list) &&
      list.some(wallet => isRecord(wallet) && wallet.walletId === walletId)
    if (has(waited.unloadedWallets) || !has(listed.currencyWallets)) {
      throw failed('the imported wallet did not load')
    }
    await step([
      'rename-wallet',
      `--wallet-id=${walletId}`,
      `--name=${STANDING_WALLET}`
    ])
    return {
      walletId,
      name: STANDING_WALLET,
      transactions: key.transactions
    }
  }
}
