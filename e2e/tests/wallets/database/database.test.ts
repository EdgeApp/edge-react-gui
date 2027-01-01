import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import type * as Database from '../../../rigs/database'
import { FAKE_STANDING, runWalletSpec } from '../../../test/fakeWalletRun'
import type * as Mocks from '../../../test/walletSpecMocks'
import {
  specSteps as mockSteps,
  startEachAfresh
} from '../../../test/walletSpecMocks'
import cliAgrees from './cliAgrees.e2e'
import damaged from './damaged.e2e'
import history from './history.e2e'
import upgrade from './upgrade.e2e'

jest.mock('../../../rigs/database', () => {
  const actual = jest.requireActual<typeof Database>('../../../rigs/database')
  const step =
    (name: string, ...at: number[]) =>
    async (...args: unknown[]) => {
      mockSteps.push([name, ...at.map(i => String(args[i]))].join(' '))
    }
  const limitOf = (opts: { limitMs?: number } = {}): string =>
    opts.limitMs == null ? '' : ` in ${opts.limitMs / 1000} s`
  return {
    ...actual,
    signInShowingAll: step('sign in'),
    openHistory: async (...args: Parameters<typeof actual.openHistory>) => {
      mockSteps.push(`open history${limitOf(args[3])}`)
    },
    leaveHistory: step('leave history'),
    waitForRowCount: async (
      ...args: Parameters<typeof actual.waitForRowCount>
    ) => {
      mockSteps.push(`rows ${args[1]}${limitOf(args[3])}`)
    },
    noteNewest: step('note'),
    requireNote: step('note is there', 1),
    searchForNote: step('search', 1),
    relaunchAndSignIn: step('relaunch'),
    resyncWallet: step('resync'),
    signInByPin: step('PIN'),
    readBalance: async () => {
      mockSteps.push('read the balance')
      return '0.5'
    },
    requireBalance: step('balance', 3),
    visitDatabaseLink: step('database', 2, 3)
  }
})
jest.mock('../../../rigs/tap', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').tap()
)

startEachAfresh()

/** The newest transaction, whose note the peer has once the phone wrote it. */
const TXID = 'ab'.repeat(32)
let txids: string[] = []
beforeEach(() => {
  txids = [TXID, ...['1', '2', '3', '4', '5', '6'].map(n => n.repeat(64))]
})

const run = async (
  scenario: Parameters<typeof runWalletSpec>[0],
  pluginId: string,
  answers?: (command: string) => object | undefined
): ReturnType<typeof runWalletSpec> =>
  await runWalletSpec(scenario, {
    steps: mockSteps,
    plugins: [pluginId],
    peer: () => ({ loaded: [] }),
    transactions: () => ({
      count: FAKE_STANDING.transactions,
      listed: txids.map(txid => ({
        txid,
        metadata: { notes: 'Database note' }
      }))
    }),
    answers
  })

describe('wallets/database/history', () => {
  it('reads the history again after a relaunch and a resync', async () => {
    const { error } = await run(history.scenarios.zksync, 'zksync')
    expect(error).toBeUndefined()
    expect(mockSteps).toContain('standingKeys wallet:zksync')
    const phone = mockSteps.slice(mockSteps.indexOf('sign in'))
    expect(phone.filter(step => !step.startsWith('checkpoint'))).toEqual([
      'sign in',
      'open history',
      'rows 7',
      'note',
      'relaunch',
      'open history in 30 s',
      'rows 7 in 30 s',
      'note is there after a relaunch',
      'search 7',
      'leave history',
      'resync',
      'open history',
      'rows 7',
      'note is there after a resync',
      'database check 0'
    ])
  })
})

describe('wallets/database/cliAgrees', () => {
  /** Whether the next query is the one for the whole list. */
  let whole = true
  beforeEach(() => {
    whole = true
  })

  it('compares the counts, then finds the note the phone wrote', async () => {
    // The whole list, its pages of two, then the search:
    const pages = [
      { ids: txids },
      { ids: txids.slice(0, 2), cursor: 'c1' },
      { ids: txids.slice(2, 4), cursor: 'c2' },
      { ids: txids.slice(4, 6), cursor: 'c3' },
      { ids: txids.slice(6) },
      { ids: [TXID] }
    ]
    const { calls, error } = await run(
      cliAgrees.scenarios.bitcoin,
      'bitcoin',
      command => {
        if (command === 'summarize-transactions') return { count: 7 }
        if (command !== 'query-transactions') return undefined
        const { ids = [], cursor } = pages.shift() ?? {}
        return { transactions: ids.map(txid => ({ txid })), cursor }
      }
    )
    expect(error).toBeUndefined()
    expect(calls).toContainEqual([
      'query-transactions',
      '--search-string=Database note'
    ])
    // The phone lists small receives too, and a page is 50 by default:
    expect(
      calls.find(
        call => call[0] === 'get-transactions' && call.includes('--limit=1')
      )
    ).toContain('--spam-threshold=0')
    expect(
      calls.find(([command]) => command === 'query-transactions')
    ).toContain('--limit=8')
    expect(calls.flat().filter(arg => arg.startsWith('--after'))).toEqual([
      '--after=c1',
      '--after=c2',
      '--after=c3'
    ])
  })

  it('fails on pages that repeat or never end, naming no transaction', async () => {
    const { error } = await run(
      cliAgrees.scenarios.bitcoin,
      'bitcoin',
      command => {
        if (command === 'summarize-transactions') return { count: 7 }
        if (command !== 'query-transactions') return undefined
        const first = whole
        whole = false
        return {
          transactions: (first ? txids : txids.slice(0, 2)).map(txid => ({
            txid
          })),
          cursor: 'again'
        }
      }
    )
    expect(String(error)).toContain(
      'in pages of 2 answered 8 transactions, 2 of them different, not the same 7'
    )
    expect(String(error)).not.toContain(TXID)
  })

  it('fails on empty pages that never end', async () => {
    const { calls, error } = await run(
      cliAgrees.scenarios.bitcoin,
      'bitcoin',
      command => {
        if (command === 'summarize-transactions') return { count: 7 }
        if (command !== 'query-transactions') return undefined
        const first = whole
        whole = false
        return {
          transactions: first ? txids.map(txid => ({ txid })) : [],
          cursor: 'again'
        }
      }
    )
    expect(String(error)).toContain('answered 0 transactions')
    expect(String(error)).toContain('and did not end')
    expect(
      calls.filter(([command]) => command === 'query-transactions')
    ).toHaveLength(5)
  })

  it('fails when the whole list is short, naming no transaction', async () => {
    const { error } = await run(
      cliAgrees.scenarios.bitcoin,
      'bitcoin',
      command => {
        if (command === 'summarize-transactions') return { count: 7 }
        if (command !== 'query-transactions') return undefined
        return { transactions: txids.slice(0, 6).map(txid => ({ txid })) }
      }
    )
    expect(String(error)).toContain(
      "query-transactions answered 6 transactions, not the wallet's 7"
    )
    expect(txids.filter(txid => String(error).includes(txid))).toEqual([])
  })

  it('fails when the search finds another too, naming neither', async () => {
    const pages = [
      { ids: txids },
      { ids: txids.slice(0, 2), cursor: 'c1' },
      { ids: txids.slice(2, 4), cursor: 'c2' },
      { ids: txids.slice(4, 6), cursor: 'c3' },
      { ids: txids.slice(6) },
      { ids: txids.slice(0, 2) }
    ]
    const { error } = await run(
      cliAgrees.scenarios.bitcoin,
      'bitcoin',
      command => {
        if (command === 'summarize-transactions') return { count: 7 }
        if (command !== 'query-transactions') return undefined
        const { ids = [], cursor } = pages.shift() ?? {}
        return { transactions: ids.map(txid => ({ txid })), cursor }
      }
    )
    expect(String(error)).toContain(
      'found 2 transactions for "Database note", with the one that has it, not that one alone'
    )
    expect(txids.filter(txid => String(error).includes(txid))).toEqual([])
  })

  it('fails when the CLI counts otherwise', async () => {
    const { error } = await run(
      cliAgrees.scenarios.bitcoin,
      'bitcoin',
      command =>
        command === 'summarize-transactions' ? { count: 6 } : undefined
    )
    expect(String(error)).toContain(
      "summarize-transactions answered 6 transactions, not the wallet's 7"
    )
  })
})

describe('wallets/database/damaged', () => {
  it('signs in over the damaged file, then finds a sound one', async () => {
    for (const damage of ['header', 'pages'] as const) {
      mockSteps.length = 0
      const { error } = await run(damaged.scenarios[damage], 'bitcoin')
      expect(error).toBeUndefined()
      const phone = mockSteps.slice(mockSteps.indexOf('sign in'))
      expect(phone.filter(step => !step.startsWith('checkpoint'))).toEqual([
        'sign in',
        'open history',
        'rows 7',
        'note',
        `database ${damage} 1`,
        'PIN',
        'open history',
        'rows 7',
        'note is there after a login over the damaged file',
        'database check 0'
      ])
    }
  })
})

describe('wallets/database/upgrade', () => {
  it('reads on the new build what the old one had', async () => {
    for (const chain of ['bitcoin', 'zksync'] as const) {
      mockSteps.length = 0
      const { error } = await run(upgrade.scenarios[chain], chain)
      expect(error).toBeUndefined()
      expect(mockSteps).toContain(`standingKeys wallet:${chain}`)
      const phone = mockSteps.slice(mockSteps.indexOf('sign in'))
      expect(phone.filter(step => !step.startsWith('checkpoint'))).toEqual([
        'sign in',
        'open history',
        'rows 7',
        'note',
        'leave history',
        'read the balance',
        'install upgrade',
        'relaunch',
        'open history in 30 s',
        'rows 7 in 30 s',
        'note is there after the upgrade',
        'leave history',
        'balance 0.5',
        'database check 0'
      ])
    }
  })
})
