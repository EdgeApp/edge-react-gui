import { asObject, asOptional, asString, asValue } from 'cleaners'
import type {
  EdgeAccount,
  EdgeAccountTxPage,
  EdgeAccountTxQuery
} from 'edge-core-js'

import { toIsoFiatCode } from '../../../util/fiatCode'
import {
  FIAT_CODES_SYMBOLS,
  removeIsoPrefix
} from '../../../util/fiatConstants'
import { hasOwn } from '../../../util/predicates'
import { doc } from '../doc'
import { WALLET_ERRORS } from '../errorGroups'
import { engineError, errorMessage } from '../errors'
import { findWalletId } from '../resolve'
import { route } from '../route'
import {
  asCoreValue,
  asIntegerString,
  asQueryBoolean,
  asQueryDate,
  asQueryNonNegativeInteger,
  asQueryNonNegativeNumber,
  asQueryPositiveInteger
} from '../schemas'
import { getAccount } from './helpers'

/**
 * A list filter: comma separated text, which the CLI sends, or a repeated
 * key, which an OpenAPI client sends for the array the docs declare.
 *
 * An empty list is refused: core reads it as a scope that matches nothing,
 * so an unset shell variable would report an account with no history.
 */
const asCommaList = (raw: unknown): string[] => {
  const texts = Array.isArray(raw) ? raw : [raw]
  const parts = texts
    .flatMap(text => {
      if (typeof text !== 'string') {
        throw new TypeError('Expected a comma list')
      }
      return text.split(',')
    })
    .map(part => part.trim())
    .filter(part => part !== '')
  if (parts.length === 0) throw new TypeError('Expected at least one value')
  return parts
}

/** `tokenId` filters accept the literal `null` for a chain's own asset. */
const asTokenIdList = (raw: unknown): Array<string | null> =>
  asCommaList(raw).map(part => (part === 'null' ? null : part))

/**
 * Core's refusals that are about the query rather than the database: a
 * cursor it did not issue for this sort, and a sort no index can answer.
 *
 * Core throws these as a plain `Error` or `TypeError`, so its wording is the
 * only thing that tells them from a fault. Reading its answer keeps the rule
 * for which queries have an index in one place, beside the indexes.
 */
const QUERY_REFUSALS: Array<{ core: RegExp; answer?: string }> = [
  { core: /Invalid transaction query cursor/ },
  { core: /This cursor belongs to a different sort/ },
  {
    core: /This transaction query cannot use an index/,
    answer:
      'No index answers this sort over the whole account. Narrow the query with a wallet, a token, a search, or both a start and an end date.'
  }
]

/** Runs a query, answering the caller's own mistakes with a `400`. */
async function runQuery(
  account: EdgeAccount,
  query: EdgeAccountTxQuery
): Promise<EdgeAccountTxPage> {
  try {
    return await account.transactions.queryTxs(query)
  } catch (error: unknown) {
    const message = errorMessage(error)
    const refusal = QUERY_REFUSALS.find(({ core }) => core.test(message))
    if (refusal == null) throw error
    throw engineError('BAD_REQUEST', refusal.answer ?? message, 400)
  }
}

/** What a route's `query` cleaners answer, by field. */
type Cleaned<T extends Record<string, (raw: unknown) => unknown>> = {
  [K in keyof T]: ReturnType<T[K]>
}

/** Both routes take the filters; only `query-transactions` sorts and pages. */
type ValidQuery = Cleaned<typeof FILTER_QUERY> &
  Partial<Cleaned<typeof PAGE_QUERY>>

/**
 * Refuses a plugin this account does not have. Core matches whole plugin ids,
 * so it would answer a typo with an empty page.
 */
function checkPluginId(account: EdgeAccount, pluginId: string): string {
  if (!hasOwn(account.currencyConfig, pluginId)) {
    throw engineError('BAD_REQUEST', `Unknown plugin: ${pluginId}`, 400)
  }
  return pluginId
}

/**
 * This device's settings, or core's error when the database is not open.
 *
 * Core answers no currency for a closed database as well, and has no property
 * that says which. Its cheapest call that rejects without the database is a
 * lookup by key.
 */
async function readLocalSettings(
  account: EdgeAccount
): Promise<EdgeAccount['transactions']['localSettings']> {
  const settings = account.transactions.localSettings
  if (settings.defaultIsoFiat == null) await account.transactions.getTx('', '')
  return settings
}

/**
 * Refuses a fiat bound or sort while no currency is chosen. Core stores no
 * fiat value until then, so it would answer with an empty page.
 */
async function checkFiatQuery(
  account: EdgeAccount,
  valid: ValidQuery
): Promise<void> {
  const { minFiatAmount, maxFiatAmount, sort } = valid
  if (minFiatAmount == null && maxFiatAmount == null && sort !== 'fiatAmount') {
    return
  }
  const { defaultIsoFiat } = await readLocalSettings(account)
  if (defaultIsoFiat != null) return
  throw engineError(
    'BAD_REQUEST',
    'No default fiat currency is set, so no transaction has a fiat value. Set one with `set-default-fiat --default-iso-fiat=iso:USD`.',
    400
  )
}

function buildQuery(
  account: EdgeAccount,
  valid: ValidQuery
): EdgeAccountTxQuery {
  const { sort: sortField, sortDirection } = valid

  return {
    // Resolved, because core matches whole ids and answers a prefix or a typo
    // with an empty page. Over every key, not just the loaded wallets: an
    // archived wallet still has its history in the database.
    walletIds: valid.walletIds?.map(id => findWalletId(account, id)),
    pluginIds: valid.pluginIds?.map(id => checkPluginId(account, id)),
    tokenIds: valid.tokenIds,
    txids: valid.txids,
    direction: valid.direction,
    afterDate: valid.startDate,
    beforeDate: valid.endDate,
    minNativeAmount: valid.minAmount,
    maxNativeAmount: valid.maxAmount,
    minNetworkFee: valid.minFee,
    maxNetworkFee: valid.maxFee,
    minFiatAmount: valid.minFiatAmount,
    maxFiatAmount: valid.maxFiatAmount,
    minBlockHeight: valid.minBlockHeight,
    maxBlockHeight: valid.maxBlockHeight,
    searchString: valid.searchString,
    hasMetadata: valid.hasMetadata,
    includeOrphans: valid.includeOrphans,
    sort:
      sortField == null && sortDirection == null
        ? undefined
        : { field: sortField ?? 'date', direction: sortDirection ?? 'desc' },
    limit: valid.limit,
    offset: valid.offset
  }
}

/**
 * Filters this API names differently from core's query, and why.
 * `buildQuery` maps each one onto core's name.
 */
const FILTER_CORE_EXTRA = {
  startDate:
    "Core's `afterDate`. Named as `get-transactions` names it for one " +
    'wallet, so a script moves between the two without renaming flags.',
  endDate: "Core's `beforeDate`, named as `get-transactions` names it.",
  minAmount: "Core's `minNativeAmount`, in the same native units.",
  maxAmount: "Core's `maxNativeAmount`, in the same native units.",
  minFee: "Core's `minNetworkFee`, in the same native units.",
  maxFee: "Core's `maxNetworkFee`, in the same native units."
}

/** The same, plus the sort direction, for `query-transactions`. */
const QUERY_CORE_EXTRA = {
  ...FILTER_CORE_EXTRA,
  sortDirection:
    'Core takes one `sort: { field, direction }`. The CLI sends `sort` and ' +
    '`sortDirection` as two flags, and `buildQuery` assembles the object.'
}

const FILTER_QUERY = {
  walletIds: asOptional(
    doc(
      asCommaList,
      'A full wallet id, or any unique prefix of one. Repeatable. Defaults to every wallet.'
    )
  ),
  pluginIds: asOptional(
    doc(
      asCommaList,
      'Repeatable, such as `--plugin-id=bitcoin --plugin-id=ethereum`.'
    )
  ),
  tokenIds: asOptional(
    doc(asTokenIdList, 'Repeatable. Use `null` for the chain asset.')
  ),
  txids: asOptional(doc(asCommaList, 'Repeatable.')),
  direction: asOptional(
    doc(asValue('send', 'receive'), 'Which way funds moved.')
  ),
  startDate: asOptional(doc(asQueryDate, 'ISO-8601, or epoch milliseconds.')),
  endDate: asOptional(doc(asQueryDate, 'ISO-8601, or epoch milliseconds.')),
  minAmount: asOptional(
    doc(
      asIntegerString,
      "The chain's smallest unit, as an integer string: 150000000, not 1.5. Compares the size of the amount, so it matches sends and receives alike; add `direction` for one of them."
    )
  ),
  maxAmount: asOptional(
    doc(asIntegerString, 'Upper bound, same units as minAmount.')
  ),
  minFee: asOptional(
    doc(asIntegerString, "This asset's network fee, same units as minAmount.")
  ),
  maxFee: asOptional(
    doc(asIntegerString, 'Upper bound, same units as minFee.')
  ),
  minFiatAmount: asOptional(
    doc(
      asQueryNonNegativeNumber,
      "What the asset was worth, as a decimal in the account's `defaultIsoFiat`: 12.50. Compares the size of the value, so it matches sends and receives alike; add `direction` for one of them. A transaction whose value is not known yet never matches. Refused until `set-default-fiat` has chosen a currency."
    )
  ),
  maxFiatAmount: asOptional(
    doc(asQueryNonNegativeNumber, 'Upper bound, same units as minFiatAmount.')
  ),
  minBlockHeight: asOptional(
    doc(
      asQueryNonNegativeInteger,
      'Inclusive. Zero matches unconfirmed transactions.'
    )
  ),
  maxBlockHeight: asOptional(doc(asQueryNonNegativeInteger, 'Inclusive.')),
  searchString: asOptional(
    doc(
      asString,
      'Free text over the name, notes and category the user wrote, plus txids, addresses, memos, swap and fiat provider details, and amounts. Matches anywhere inside a word. One or two characters search only the name, notes, category and amounts.'
    )
  ),
  hasMetadata: asOptional(
    doc(
      asQueryBoolean,
      'Only transactions that do, or do not, carry saved metadata.'
    )
  ),
  includeOrphans: asOptional(
    doc(
      asQueryBoolean,
      'Count transactions the user annotated on another device that this one has not seen. They widen the summary only: with no chain data yet, there is nothing to list.'
    )
  )
}

const PAGE_QUERY = {
  sort: asOptional(
    doc(
      asValue(
        'date',
        'nativeAmount',
        'networkFee',
        'fiatAmount',
        'blockHeight'
      ),
      'Defaults to date. Anything but date needs the query narrowed by a wallet, a token, a search, or both a start and an end date, since no index orders the whole account by it. `fiatAmount` leaves out transactions whose value is not known yet, and sorts by the signed value: negative for a send, unless the user typed the value, which is stored positive; it is refused until `set-default-fiat` has chosen a currency.'
    )
  ),
  sortDirection: asOptional(
    doc(asValue('asc', 'desc'), 'Defaults to desc, newest first.')
  ),
  limit: asOptional(
    doc(
      asQueryPositiveInteger,
      'How many to return, from 1. Defaults to 50, capped at 500.'
    )
  ),
  offset: asOptional(
    doc(asQueryNonNegativeInteger, 'Prefer `after` for deep paging.')
  ),
  after: asOptional(
    doc(
      asString,
      'Cursor from a previous page. Opaque: pass it back unmodified, and only with the sort that produced it.'
    )
  )
}

/**
 * Query transactions across every wallet in the account at once.
 *
 * Unlike `get-transactions`, this reads the account-wide transaction database
 * rather than one wallet's history, so a single call spans every plugin.
 *
 * @note One result per transaction, whatever it touched. A swap that moved
 *   two assets is one `EdgeTx` with two entries in `nativeAmounts`, not two
 *   results.
 * @note Amount and fee filters take the chain's smallest unit as an integer
 *   string, because a 256-bit amount does not fit a number and converting
 *   from a display figure needs a denomination this query does not have.
 * @note The limit counts transactions, not assets. With `includeOrphans` a
 *   page can still be shorter than `limit`, because an orphan takes a place
 *   in it without being listed. Use `cursor` to tell whether there is more,
 *   never the length of the array.
 * @returns `{ transactions, cursor }`. `cursor` is absent once the result set
 *   is exhausted; pass it back as `after` to read the next page.
 */
export const queryAccountTransactions = route({
  core: 'account.transactions.queryTxs',
  coreExtra: QUERY_CORE_EXTRA,
  method: 'GET',
  path: '/account/{sessionId}/transactions',
  cli: {
    command: 'query-transactions',
    flags: {
      walletId: { maps: 'walletIds', repeat: true },
      pluginId: { maps: 'pluginIds', repeat: true },
      tokenId: { maps: 'tokenIds', repeat: true },
      txid: { maps: 'txids', repeat: true }
    }
  },
  query: asObject({
    ...FILTER_QUERY,
    ...PAGE_QUERY
  }).withRest,
  returns: doc(asCoreValue, '`{ transactions, cursor }`'),
  errors: ['BAD_REQUEST', ...WALLET_ERRORS],

  async handler(ctx) {
    const account = getAccount(ctx)
    await checkFiatQuery(account, ctx.query.valid)
    const query = buildQuery(account, ctx.query.valid)

    const { after } = ctx.query.valid
    if (after != null && after !== '') query.after = after

    const page = await runQuery(account, query)
    return { transactions: page.transactions, cursor: page.cursor }
  }
})

/**
 * Count and summarize transactions across every wallet.
 *
 * Computed over the whole matching set rather than by paging through it, so
 * it does not take a `limit`. Takes the same filters as `query-transactions`.
 *
 * @note No amount total. Summing would mean arithmetic on amounts inside the
 *   database, which it does not do -- a caller wanting one reads the
 *   transactions and adds the exact `nativeAmounts` strings with `BigInt`.
 * @returns `{ count, earliestDate, latestDate }`.
 */
export const summarizeAccountTransactions = route({
  core: 'account.transactions.queryTxs',
  coreExtra: FILTER_CORE_EXTRA,
  method: 'GET',
  path: '/account/{sessionId}/transactions/summary',
  cli: {
    command: 'summarize-transactions',
    flags: {
      walletId: { maps: 'walletIds', repeat: true },
      pluginId: { maps: 'pluginIds', repeat: true },
      tokenId: { maps: 'tokenIds', repeat: true },
      txid: { maps: 'txids', repeat: true }
    }
  },
  query: asObject({ ...FILTER_QUERY }).withRest,
  returns: doc(asCoreValue, 'Counts and the date range of the matching set.'),
  errors: ['BAD_REQUEST', ...WALLET_ERRORS],

  async handler(ctx) {
    const account = getAccount(ctx)
    await checkFiatQuery(account, ctx.query.valid)

    // One call, not two: a summary and a page answer the same predicate, and
    // `details` is what lets the core compile it once.
    const page = await runQuery(account, {
      ...buildQuery(account, ctx.query.valid),
      details: 'summary'
    })
    return page.summary
  }
})

/**
 * Read this device's transaction settings.
 *
 * `defaultIsoFiat` is undefined until something sets it, which is a real
 * state rather than a missing default: an account with no currency chosen has
 * no correct amount to show. An account whose transaction database is not open
 * is an error, not an undefined currency.
 *
 * @returns `{ defaultIsoFiat }`.
 */
export const getTransactionSettings = route({
  core: 'account.transactions.localSettings',
  method: 'GET',
  path: '/account/{sessionId}/transactions/settings',
  cli: { command: 'get-transaction-settings' },
  returns: doc(asCoreValue, 'This device transaction settings.'),

  async handler(ctx) {
    return await readLocalSettings(getAccount(ctx))
  }
})

/**
 * Change the currency every stored fiat amount is in.
 *
 * A real change empties every stored fiat amount at once, instantly and
 * locally, and the backfill refills them in the background. Queries carry on
 * returning blanks in the meantime, which mean "not yet known" and never
 * zero.
 *
 * @note Setting it to its current value does nothing at all. A setter that is
 *   not a no-op would re-rate the whole account on every boot.
 * @note It takes the user's own figures with it. `exchangeAmount` is keyed by
 *   fiat code, so a figure typed in dollars is not a figure in euros.
 * @returns `{ ok: true }`.
 */
export const setDefaultIsoFiat = route({
  core: 'account.transactions.changeLocalSettings',
  method: 'POST',
  path: '/account/{sessionId}/transactions/settings',
  cli: { command: 'set-default-fiat' },
  body: asObject({
    defaultIsoFiat: doc(
      asString,
      'An ISO 4217 code, with or without the `iso:` prefix: `iso:EUR` and `EUR` both work. A code the app has no currency for is a `400`.'
    )
  }).withRest,
  returns: doc(asCoreValue, '`{ ok: true }`'),
  errors: ['BAD_REQUEST'],

  async handler(ctx) {
    // Checked before core sees it: core stores any text, and a changed one
    // empties every stored fiat amount, which a code with no rates would
    // never refill. The list is the one the app's currency picker offers.
    const defaultIsoFiat = toIsoFiatCode(ctx.body.defaultIsoFiat)
    if (
      defaultIsoFiat == null ||
      !hasOwn(FIAT_CODES_SYMBOLS, removeIsoPrefix(defaultIsoFiat))
    ) {
      throw engineError(
        'BAD_REQUEST',
        'defaultIsoFiat must be a supported ISO 4217 currency code, with or without the `iso:` prefix: `iso:EUR` or `EUR`.',
        400
      )
    }
    await getAccount(ctx).transactions.changeLocalSettings({ defaultIsoFiat })
    return { ok: true }
  }
})
