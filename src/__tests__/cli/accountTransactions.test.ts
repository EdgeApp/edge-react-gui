import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyEngineCallbacks,
  type EdgeCurrencyPlugin,
  type EdgeFakeWorld,
  type EdgeTransaction,
  type EdgeTx,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld
} from 'edge-core-js'

import { queryToObject } from '../../cli/engine/route'
import {
  getTransactionSettings,
  queryAccountTransactions,
  setDefaultIsoFiat,
  summarizeAccountTransactions
} from '../../cli/engine/routes/accountTransactions'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'

jest.useRealTimers()
// Creating an account and logging in again hash passwords for real, which can
// pass the default five seconds while other suites share the machine:
jest.setTimeout(60000)

const CONTEXT_OPTIONS = {
  apiKey: '',
  appId: '',
  plugins: { bitcoin: true, ethereum: true }
}
const LOGIN = { username: 'cli test', password: 'correct horse battery' }

const TOKEN_ID = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'

let world: EdgeFakeWorld
let context: EdgeContext
let account: EdgeAccount
let bitcoinId: string
let ethereumId: string
const engines = new Map<string, EdgeCurrencyEngineCallbacks>()
/** This account's own, since a second login replaces it in the map. */
let bitcoinEngine: EdgeCurrencyEngineCallbacks | undefined

/** The GUI's fake plugin, keeping the callbacks so a test can report. */
const makeReportingPlugin = (
  ...args: Parameters<typeof makeFakePlugin>
): EdgeCurrencyPlugin => {
  const plugin = makeFakePlugin(...args)
  return {
    ...plugin,
    async makeCurrencyEngine(walletInfo, opts) {
      engines.set(walletInfo.id, opts.callbacks)
      return await plugin.makeCurrencyEngine(walletInfo, opts)
    }
  }
}

const makeTx = (
  walletId: string,
  txid: string,
  day: number,
  nativeAmount: string,
  overrides: Partial<EdgeTransaction> = {}
): EdgeTransaction => ({
  blockHeight: 100 + day,
  currencyCode: 'ETH',
  date: Date.UTC(2026, 0, day) / 1000,
  isSend: nativeAmount.startsWith('-'),
  memos: [],
  nativeAmount,
  networkFee: '0',
  networkFees: [],
  ourReceiveAddresses: [],
  signedTx: '',
  tokenId: null,
  txid,
  walletId,
  ...overrides
})

/** Runs a route the way the server does: the flags arrive as text. */
const query = async (
  flags: Record<string, string> = {}
): Promise<{ transactions: EdgeTx[]; cursor?: string }> =>
  (await queryAccountTransactions.handler(
    makeCtx(queryAccountTransactions.query, flags)
  )) as { transactions: EdgeTx[]; cursor?: string }

const summarize = async (flags: Record<string, string> = {}): Promise<any> =>
  await summarizeAccountTransactions.handler(
    makeCtx(summarizeAccountTransactions.query, flags)
  )

const makeCtx = (
  asQuery: ((raw: unknown) => unknown) | undefined,
  flags: Record<string, string>
): any => ({
  params: { sessionId: 'session' },
  body: {},
  query: { valid: asQuery?.(flags) },
  state: { sessions: { get: () => ({ account }) } }
})

const txids = async (flags?: Record<string, string>): Promise<string[]> =>
  (await query(flags)).transactions.map(tx => tx.txid)

beforeAll(async () => {
  addEdgeCorePlugins({
    bitcoin: makeReportingPlugin(btcCurrencyInfo),
    ethereum: makeReportingPlugin(ethCurrencyInfo)
  })
  lockEdgeCorePlugins()
  world = await makeFakeEdgeWorld([], {})
  context = await world.makeEdgeContext(CONTEXT_OPTIONS)
  account = await context.createAccount({ ...LOGIN, pin: '1234' })
  const bitcoin = await account.createCurrencyWallet('wallet:bitcoin')
  const ethereum = await account.createCurrencyWallet('wallet:ethereum')
  bitcoinId = bitcoin.id
  ethereumId = ethereum.id
  bitcoinEngine = engines.get(bitcoinId)

  const report = (walletId: string, txs: EdgeTransaction[]): void => {
    engines
      .get(walletId)
      ?.onTransactions(txs.map(transaction => ({ isNew: false, transaction })))
  }
  report(bitcoinId, [
    makeTx(bitcoinId, 'btc1', 1, '5000', {
      blockHeight: 102,
      currencyCode: 'BTC'
    }),
    makeTx(bitcoinId, 'btc2', 3, '-2000', {
      currencyCode: 'BTC',
      networkFee: '100'
    })
  ])
  report(ethereumId, [
    // Mined before btc1, so block height does not sort as the date does:
    makeTx(ethereumId, 'eth1', 2, '700', { blockHeight: 101 }),
    // One transaction that moved two assets, reported once for each:
    makeTx(ethereumId, 'swap', 4, '-900', { networkFee: '50' }),
    makeTx(ethereumId, 'swap', 4, '123456789012345678901234567890', {
      currencyCode: 'USDC',
      tokenId: TOKEN_ID
    })
  ])

  for (let i = 0; i < 100 && (await summarize()).count < 4; ++i) {
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  await bitcoin.saveTxMetadata({
    txid: 'btc1',
    tokenId: null,
    metadata: { name: 'Groceries' }
  })
})

// An open context keeps the jest process alive after the last test:
afterAll(async () => {
  await context.close()
})

describe('query-transactions', () => {
  it('spans wallets, newest first, one result per transaction', async () => {
    const page = await query()
    expect(page.transactions.map(tx => tx.txid)).toStrictEqual([
      'swap',
      'btc2',
      'eth1',
      'btc1'
    ])
    expect(page.cursor).toBeUndefined()
    expect([...page.transactions[0].nativeAmounts]).toStrictEqual(
      expect.arrayContaining([
        [null, '-900'],
        [TOKEN_ID, '123456789012345678901234567890']
      ])
    )
  })

  it.each([
    [{ walletIds: () => bitcoinId }, ['btc2', 'btc1']],
    [{ pluginIds: () => 'ethereum' }, ['swap', 'eth1']],
    [{ pluginIds: () => 'bitcoin,ethereum', limit: () => '1' }, ['swap']],
    [{ tokenIds: () => TOKEN_ID }, ['swap']],
    [{ txids: () => 'btc1,eth1' }, ['eth1', 'btc1']],
    [{ txids: () => ' btc1, eth1 ,,' }, ['eth1', 'btc1']],
    [{ direction: () => 'receive', pluginIds: () => 'bitcoin' }, ['btc1']],
    [{ startDate: () => '2026-01-03T00:00:00Z' }, ['swap', 'btc2']],
    [{ endDate: () => '2026-01-01T12:00:00Z' }, ['btc1']],
    [{ minAmount: () => '123456789012345678901234567889' }, ['swap']],
    [{ maxAmount: () => '700' }, ['eth1']],
    [{ minFee: () => '100' }, ['btc2']],
    [{ minFee: () => '1', maxFee: () => '50' }, ['swap']],
    [{ minBlockHeight: () => '103' }, ['swap', 'btc2']],
    [{ maxBlockHeight: () => '102' }, ['eth1', 'btc1']],
    [{ offset: () => '2' }, ['eth1', 'btc1']],
    // A chain's own asset, which the swap also moved and no token row is:
    [{ tokenIds: () => 'null', walletIds: () => ethereumId }, ['swap', 'eth1']],
    [{ walletIds: () => bitcoinId.slice(0, 12) }, ['btc2', 'btc1']],
    [{ searchString: () => 'grocer' }, ['btc1']],
    [{ hasMetadata: () => 'true' }, ['btc1']],
    [{ hasMetadata: () => 'false' }, ['swap', 'btc2', 'eth1']],
    [{ sortDirection: () => 'asc' }, ['btc1', 'eth1', 'btc2', 'swap']]
  ])('applies filter %#', async (flags, expected) => {
    // Functions, because the wallet ids exist only once `beforeAll` has run:
    const text = Object.fromEntries(
      Object.entries(flags).map(([key, value]) => [key, value()])
    )
    expect(await txids(text)).toStrictEqual(expected)
  })

  it('pages with the cursor, each transaction once', async () => {
    const seen: string[][] = []
    let after: string | undefined
    do {
      const page = await query({
        limit: '1',
        ...(after == null ? {} : { after })
      })
      seen.push(page.transactions.map(tx => tx.txid))
      after = page.cursor
    } while (after != null && seen.length < 10)
    expect(seen.filter(page => page.length > 0)).toStrictEqual([
      ['swap'],
      ['btc2'],
      ['eth1'],
      ['btc1']
    ])
  })

  it('reads a repeated key as a list', async () => {
    const readUrl = async (search: string): Promise<string[]> => {
      const page = (await queryAccountTransactions.handler({
        ...makeCtx(undefined, {}),
        query: {
          valid: queryAccountTransactions.query?.(
            queryToObject(new URLSearchParams(search))
          )
        }
      })) as { transactions: EdgeTx[] }
      return page.transactions.map(tx => tx.txid)
    }
    expect(await readUrl('txids=btc1&txids=eth1')).toStrictEqual([
      'eth1',
      'btc1'
    ])
    expect(await readUrl('txids=btc1&txids=eth1,swap')).toStrictEqual([
      'swap',
      'eth1',
      'btc1'
    ])
    // A field with one value has no reading for two:
    await expect(readUrl('searchString=a&searchString=b')).rejects.toThrow(
      'Expected a string'
    )
  })

  it('refuses a boolean that is not one', () => {
    expect(() =>
      queryAccountTransactions.query?.({ hasMetadata: 'yes' })
    ).toThrow('Expected "true" or "false"')
  })

  it.each(['1.5', '0x10', '', '1e3', '-1000'])(
    'refuses the amount "%s"',
    amount => {
      expect(() =>
        queryAccountTransactions.query?.({ maxAmount: amount })
      ).toThrow('is not an integer string')
    }
  )

  it.each([
    [{ limit: '0' }, 'Expected a whole positive number'],
    [{ limit: '-5' }, 'Expected a whole positive number'],
    [{ offset: '-1' }, 'Expected zero or a whole positive number'],
    [{ minBlockHeight: '-1' }, 'Expected zero or a whole positive number'],
    [{ maxBlockHeight: '-1' }, 'Expected zero or a whole positive number'],
    [{ walletIds: '' }, 'Expected at least one value']
  ])('refuses %j', (flags, message) => {
    expect(() => queryAccountTransactions.query?.(flags)).toThrow(message)
  })

  it('reports a wallet it cannot find', async () => {
    const missing = { walletIds: `${bitcoinId},nosuchwallet` }
    await expect(query(missing)).rejects.toMatchObject({
      code: 'WALLET_NOT_FOUND'
    })
    await expect(summarize(missing)).rejects.toMatchObject({
      code: 'WALLET_NOT_FOUND'
    })
  })

  it('refuses a plugin the account does not have', async () => {
    for (const pluginIds of ['etherum', 'bitcoin,etherum', 'constructor']) {
      const unknown = {
        code: 'BAD_REQUEST',
        message: expect.stringContaining('Unknown plugin')
      }
      await expect(query({ pluginIds })).rejects.toMatchObject(unknown)
      await expect(summarize({ pluginIds })).rejects.toMatchObject(unknown)
    }
  })

  it.each([
    [{ sort: 'nativeAmount' }],
    [{ sort: 'nativeAmount', pluginIds: 'bitcoin' }],
    [{ sort: 'networkFee', startDate: '2026-01-01' }],
    [{ sort: 'blockHeight', direction: 'send' }]
  ])('refuses the sort no index answers in %j', async flags => {
    await expect(query(flags)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('Narrow the query with a wallet')
    })
  })

  it.each(['nativeAmount', 'networkFee', 'blockHeight'])(
    'sorts by %s with each narrowing the help names',
    async sort => {
      const narrowings: Array<Record<string, string>> = [
        { walletIds: ethereumId },
        { tokenIds: TOKEN_ID },
        { searchString: 'swap' },
        { startDate: '2026-01-04', endDate: '2026-01-05' }
      ]
      for (const narrowing of narrowings) {
        expect(await txids({ sort, ...narrowing })).toContain('swap')
      }
    }
  )

  it.each([
    ['networkFee', '2026-01-02', ['btc2', 'swap', 'eth1']],
    ['blockHeight', '2026-01-01', ['swap', 'btc2', 'btc1', 'eth1']]
  ])('orders by %s, not by date', async (sort, startDate, expected) => {
    const flags = { sort, startDate, endDate: '2026-01-05' }
    expect(await txids(flags)).toStrictEqual(expected)
    expect(await txids({ ...flags, sortDirection: 'asc' })).toStrictEqual(
      [...expected].reverse()
    )
  })

  it.each([
    [{ minFiatAmount: '1' }],
    [{ maxFiatAmount: '0' }],
    [{ sort: 'fiatAmount', startDate: '2026-01-01', endDate: '2026-01-05' }]
  ])('refuses %j until a currency is chosen', async flags => {
    const refusal = {
      code: 'BAD_REQUEST',
      message: expect.stringContaining('set-default-fiat')
    }
    await expect(query(flags)).rejects.toMatchObject(refusal)
    // A summary has no sort to refuse:
    if (!('sort' in flags)) {
      await expect(summarize(flags)).rejects.toMatchObject(refusal)
    }
  })

  it('reports a cursor the caller got wrong', async () => {
    const { cursor = '' } = await query({ limit: '1' })
    expect(cursor).not.toBe('')
    await expect(query({ after: 'garbage' })).rejects.toMatchObject({
      code: 'BAD_REQUEST'
    })
    await expect(
      query({ after: cursor, sortDirection: 'asc' })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })

  it('leaves a fault that is not about the query alone', async () => {
    const fault = new Error('disk I/O error')
    const ctx = makeCtx(queryAccountTransactions.query, {})
    ctx.state.sessions.get = () => ({
      account: {
        transactions: {
          queryTxs: async () => {
            throw fault
          }
        }
      }
    })
    await expect(queryAccountTransactions.handler(ctx)).rejects.toBe(fault)
  })

  it('sorts by an amount once a wallet narrows it', async () => {
    expect(
      await txids({ sort: 'nativeAmount', walletIds: bitcoinId })
    ).toStrictEqual(['btc1', 'btc2'])
  })
})

describe('summarize-transactions', () => {
  it('counts transactions, not assets', async () => {
    const summary = await summarize()
    expect(summary).toStrictEqual({
      count: 4,
      earliestDate: new Date('2026-01-01T00:00:00Z'),
      latestDate: new Date('2026-01-04T00:00:00Z')
    })
  })

  it('takes the same filters', async () => {
    const summary = await summarize({
      walletIds: ethereumId,
      includeOrphans: 'false'
    })
    expect(summary.count).toBe(2)
  })

  it('counts a transaction known only by its notes when asked', async () => {
    // Another device saw the transaction and noted it. The note syncs, while
    // this device's engine has yet to report the transaction itself.
    const otherContext = await world.makeEdgeContext(CONTEXT_OPTIONS)
    const other = await otherContext.loginWithPassword(
      LOGIN.username,
      LOGIN.password
    )
    const otherWallet = await other.waitForCurrencyWallet(bitcoinId)
    engines.get(bitcoinId)?.onTransactions([
      {
        isNew: false,
        transaction: makeTx(bitcoinId, 'elsewhere', 6, '40', {
          currencyCode: 'BTC'
        })
      }
    ])
    await otherWallet.saveTxMetadata({
      txid: 'elsewhere',
      tokenId: null,
      metadata: { name: 'Seen on another device' }
    })
    await otherWallet.sync()
    const wallet = await account.waitForCurrencyWallet(bitcoinId)
    await wallet.sync()

    expect((await summarize()).count).toBe(4)
    expect((await summarize({ includeOrphans: 'true' })).count).toBe(5)
    await otherContext.close()
  })
})

describe('fiat values', () => {
  // Every asset gets a typed value, so no rate has to be looked up. A typed
  // value keeps its sign, and a rated send is negative, as `btc2` is here:
  const values: Array<[() => string, string, string | null, number]> = [
    [() => bitcoinId, 'btc1', null, 4.5],
    [() => bitcoinId, 'btc2', null, -20],
    [() => ethereumId, 'eth1', null, 100],
    [() => ethereumId, 'swap', null, 60],
    [() => ethereumId, 'swap', TOKEN_ID, 60]
  ]
  const allDates = { startDate: '2026-01-01', endDate: '2026-01-05' }

  beforeAll(async () => {
    const ctx = makeCtx(undefined, {})
    ctx.body = { defaultIsoFiat: 'iso:USD' }
    await setDefaultIsoFiat.handler(ctx)
    for (const [walletId, txid, tokenId, value] of values) {
      const wallet = await account.waitForCurrencyWallet(walletId())
      await wallet.saveTxMetadata({
        txid,
        tokenId,
        metadata: { exchangeAmount: { 'iso:USD': value } }
      })
    }
  })

  it.each([
    [{ minFiatAmount: '20' }, ['swap', 'btc2', 'eth1']],
    [{ maxFiatAmount: '20' }, ['btc2', 'btc1']],
    [{ minFiatAmount: '4.75', maxFiatAmount: '60.00' }, ['swap', 'btc2']],
    [
      { minFiatAmount: '4', direction: 'receive', pluginIds: 'bitcoin' },
      ['btc1']
    ]
  ])('compares the size of the value in %j', async (flags, expected) => {
    expect(await txids(flags)).toStrictEqual(expected)
    expect((await summarize(flags)).count).toBe(expected.length)
  })

  it('sorts by the signed value', async () => {
    const flags = { sort: 'fiatAmount', ...allDates }
    const expected = ['eth1', 'swap', 'btc1', 'btc2']
    expect(await txids(flags)).toStrictEqual(expected)
    expect(await txids({ ...flags, sortDirection: 'asc' })).toStrictEqual(
      [...expected].reverse()
    )
  })

  it('needs both dates, or another narrowing, to sort', async () => {
    const { startDate } = allDates
    const narrowings: Array<Record<string, string>> = [{}, { startDate }]
    for (const narrowing of narrowings) {
      await expect(
        query({ sort: 'fiatAmount', ...narrowing })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    }
  })

  it('leaves out a transaction with no value yet', async () => {
    // The fake world has no rates, so a reported transaction stays unvalued:
    bitcoinEngine?.onTransactions([
      {
        isNew: false,
        transaction: makeTx(bitcoinId, 'unvalued', 5, '3000', {
          currencyCode: 'BTC'
        })
      }
    ])
    for (let i = 0; i < 100 && (await summarize()).count < 5; ++i) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    const dates = { startDate: '2026-01-01', endDate: '2026-01-06' }
    expect(await txids(dates)).toContain('unvalued')
    expect((await summarize(dates)).count).toBe(5)

    const valued = ['swap', 'btc2', 'eth1', 'btc1']
    const bounds: Array<Record<string, string>> = [
      { minFiatAmount: '0' },
      { maxFiatAmount: '1000' }
    ]
    for (const bound of bounds) {
      expect(await txids({ ...dates, ...bound })).toStrictEqual(valued)
      expect((await summarize({ ...dates, ...bound })).count).toBe(4)
    }
    expect(await txids({ ...dates, sort: 'fiatAmount' })).toStrictEqual([
      'eth1',
      'swap',
      'btc1',
      'btc2'
    ])
  })

  it.each(['-0.5', 'ten', '', '1e3'])('refuses the bound "%s"', bound => {
    for (const route of [
      queryAccountTransactions,
      summarizeAccountTransactions
    ]) {
      expect(() => route.query?.({ minFiatAmount: bound })).toThrow(
        'Expected zero or a positive decimal number'
      )
      expect(() => route.query?.({ maxFiatAmount: bound })).toThrow(
        'Expected zero or a positive decimal number'
      )
    }
  })
})

describe('transaction settings', () => {
  it.each(['EURO', '', 'iso:', 'UDS', 'iso:UDS'])(
    'refuses the code "%s"',
    async code => {
      const ctx = makeCtx(undefined, {})
      const before = await getTransactionSettings.handler(ctx)
      ctx.body = { defaultIsoFiat: code }
      await expect(setDefaultIsoFiat.handler(ctx)).rejects.toMatchObject({
        code: 'BAD_REQUEST'
      })
      expect(await getTransactionSettings.handler(ctx)).toStrictEqual(before)
    }
  )

  it('rejects when the database is not open', async () => {
    // What core answers in that state: no currency, and a lookup that throws.
    const closed = new Error('Account database is not open')
    const ctx = makeCtx(undefined, {})
    ctx.state.sessions.get = () => ({
      account: {
        transactions: {
          localSettings: { defaultIsoFiat: undefined },
          getTx: async () => {
            throw closed
          }
        }
      }
    })
    await expect(getTransactionSettings.handler(ctx)).rejects.toBe(closed)
  })

  it('adds the prefix core needs', async () => {
    const ctx = makeCtx(undefined, {})
    ctx.body = { defaultIsoFiat: 'gbp' }
    await setDefaultIsoFiat.handler(ctx)
    expect(await getTransactionSettings.handler(ctx)).toMatchObject({
      defaultIsoFiat: 'iso:GBP'
    })
  })

  it('changes the fiat currency, and reads it back', async () => {
    const ctx = makeCtx(undefined, {})
    ctx.body = { defaultIsoFiat: 'iso:EUR' }
    expect(await setDefaultIsoFiat.handler(ctx)).toStrictEqual({ ok: true })
    expect(await getTransactionSettings.handler(ctx)).toMatchObject({
      defaultIsoFiat: 'iso:EUR'
    })
  })
})
