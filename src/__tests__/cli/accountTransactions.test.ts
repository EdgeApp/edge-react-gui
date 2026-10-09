import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyEngineCallbacks,
  type EdgeCurrencyPlugin,
  type EdgeTransaction,
  type EdgeTx,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld
} from 'edge-core-js'

import {
  queryAccountTransactions,
  summarizeAccountTransactions
} from '../../cli/engine/routes/accountTransactions'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'

jest.useRealTimers()

const TOKEN_ID = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'

let context: EdgeContext
let account: EdgeAccount
let bitcoinId: string
let ethereumId: string
const engines = new Map<string, EdgeCurrencyEngineCallbacks>()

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
  const world = await makeFakeEdgeWorld([], {})
  context = await world.makeEdgeContext({
    apiKey: '',
    appId: '',
    plugins: { bitcoin: true, ethereum: true }
  })
  account = await context.createAccount({ username: 'cli test', pin: '1234' })
  const bitcoin = await account.createCurrencyWallet('wallet:bitcoin')
  const ethereum = await account.createCurrencyWallet('wallet:ethereum')
  bitcoinId = bitcoin.id
  ethereumId = ethereum.id

  const report = (walletId: string, txs: EdgeTransaction[]): void => {
    engines
      .get(walletId)
      ?.onTransactions(txs.map(transaction => ({ isNew: false, transaction })))
  }
  report(bitcoinId, [
    makeTx(bitcoinId, 'btc1', 1, '5000', { currencyCode: 'BTC' }),
    makeTx(bitcoinId, 'btc2', 3, '-2000', {
      currencyCode: 'BTC',
      networkFee: '100'
    })
  ])
  report(ethereumId, [
    makeTx(ethereumId, 'eth1', 2, '700'),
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
    [{ direction: () => 'receive', pluginIds: () => 'bitcoin' }, ['btc1']],
    [{ startDate: () => '2026-01-03T00:00:00Z' }, ['swap', 'btc2']],
    [{ endDate: () => '2026-01-01T12:00:00Z' }, ['btc1']],
    [{ minAmount: () => '123456789012345678901234567889' }, ['swap']],
    [{ maxAmount: () => '700' }, ['eth1']],
    [{ minFee: () => '100' }, ['btc2']],
    [{ minBlockHeight: () => '103' }, ['swap', 'btc2']],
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

  it('refuses a boolean that is not one', () => {
    expect(() =>
      queryAccountTransactions.query?.({ hasMetadata: 'yes' })
    ).toThrow('Expected "true" or "false"')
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
})
