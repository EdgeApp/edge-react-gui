import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { SPEND_COMMANDS } from '../../../core/cliCalls'
import { CheckpointFailure } from '../../../core/result'
import { PEER_RELOGIN_MS, PEER_SYNC_MS } from '../../../rigs/edgeCli'
import { FRESH_ACCOUNT } from '../../../test/fakePeer'
import {
  FAKE_STANDING,
  type FakePeerTx,
  runWalletSpec,
  type WalletRun
} from '../../../test/fakeWalletRun'
import type * as Mocks from '../../../test/walletSpecMocks'
import {
  specSteps as mockSteps,
  startEachAfresh
} from '../../../test/walletSpecMocks'
import spec from './standingKeys.e2e'

type MockMetadata = NonNullable<FakePeerTx['metadata']>

/**
 * What the phone shows of the newest transaction, once it has synced. Like
 * edge-core-js (EdgeApp/edge-core-js#759), a
 * session reads the synced metadata only when it logs in, never live.
 */
interface MockPhone {
  synced: boolean
  metadata: MockMetadata
}
const mockPhone: MockPhone = { synced: false, metadata: {} }
/** Whether what the peer writes reaches the phone, and the other way. */
const mockReach = { toPhone: true, toPeer: true }
/** The newest transaction's metadata as the sync server holds it. */
let mockSynced: MockMetadata = {}
/**
 * The peer's newest transaction, as its session lists it: its own edits at
 * once, the phone's only after a new login.
 */
let mockPeerTx: FakePeerTx = { txid: '' }
/**
 * A transaction that reaches the shared wallet on chain once the peer has
 * saved its edit, and is then its newest; none by default.
 */
let mockIncoming: FakePeerTx | undefined
/** The active wallets the peer does not load, as it answers after a login. */
let mockUnloaded: string[] = []
/** What the details scene shows instead of the phone's metadata, if set. */
let mockDetails: { category?: string; notes?: string } | undefined
/**
 * The phone's note before its wallet sync has pushed it, and how many more
 * of the peer's logins miss it: the phone pushes on its next sync, 30 to
 * 60 s after the save.
 */
const mockPush: { notes?: string; missedLogins: number } = { missedLogins: 0 }

jest.mock('../../../rigs/launch', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').launch()
)
jest.mock('../../../rigs/login', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').login()
)
// A sign-in on an emptied app downloads the store, the peer's edit with it:
jest.mock('../../../rigs/newPhone', () => ({
  ...jest.requireActual<object>('../../../rigs/newPhone'),
  signInOnNewPhone: jest.fn(async () => {
    mockSteps.push('sign in on new phone')
    if (mockReach.toPhone) mockPhone.metadata = { ...mockSynced }
  })
}))
jest.mock('../../../rigs/modals', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').modals()
)
jest.mock('../../../rigs/navigation', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').navigation()
)
jest.mock('../../../rigs/walletMenu', () => ({
  ...jest.requireActual<object>('../../../rigs/walletMenu'),
  waitForRows: jest.fn(
    async (_ctx: unknown, rows: { listed: Array<{ name: string }> }) => {
      mockSteps.push(`wait for rows ${rows.listed.map(w => w.name).join()}`)
    }
  )
}))
jest.mock('../../../rigs/txDetails', () => {
  const actual = jest.requireActual<object>('../../../rigs/txDetails')
  const { CheckpointFailure: Failure } = jest.requireActual<{
    CheckpointFailure: typeof CheckpointFailure
  }>('../../../core/result')
  return {
    ...actual,
    openWalletTransactions: jest.fn(
      async (_ctx: unknown, wallet: { name: string }) => {
        mockSteps.push(`open ${wallet.name}`)
      }
    ),
    waitForTxRow: jest.fn(async (_ctx: unknown, payee: string | undefined) => {
      mockSteps.push(`wait for row ${payee ?? '(any)'}`)
      if (!mockPhone.synced)
        throw new Failure('The transaction list showed no transaction')
      if (payee != null && mockPhone.metadata.name !== payee)
        throw new Failure(`The transaction list showed no row for "${payee}"`)
    }),
    openTxRow: jest.fn(async (_ctx: unknown, payee: string) => {
      mockSteps.push(`open row ${payee}`)
    }),
    readTxDetails: jest.fn(async () => {
      mockSteps.push('read details')
      const { category, notes } = mockDetails ?? mockPhone.metadata
      return { category, notes }
    }),
    editTxNotes: jest.fn(async (_ctx: unknown, notes: string) => {
      mockSteps.push(`edit notes ${notes}`)
      mockPhone.metadata = { ...mockPhone.metadata, notes }
      mockPush.notes = notes
    })
  }
})

startEachAfresh()
beforeEach(() => {
  mockDetails = undefined
  mockIncoming = undefined
  mockUnloaded = []
  mockPush.notes = undefined
  mockPush.missedLogins = 0
})

/** A real transaction's id, as the peer lists it. */
const TXID = 'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16'

interface Options {
  /** The count the peer's wallet reaches; the stored one by default. */
  peerCount?: number
  /** Whether the phone lists the wallet's transactions. */
  phoneSyncs?: boolean
  toPhone?: boolean
  toPeer?: boolean
  /** A newer transaction arrives once the peer has saved its edit. */
  incoming?: boolean
}

async function run(opts: Options = {}): Promise<WalletRun> {
  const {
    peerCount = FAKE_STANDING.transactions,
    phoneSyncs = true,
    toPhone = true,
    toPeer = true,
    incoming = false
  } = opts
  mockPhone.synced = phoneSyncs
  mockPhone.metadata = {}
  mockReach.toPhone = toPhone
  mockReach.toPeer = toPeer
  mockSynced = { notes: '' }
  mockPeerTx = { txid: TXID, metadata: { ...mockSynced } }
  return await runWalletSpec(spec.scenarios.txMetadata, {
    steps: mockSteps,
    plugins: ['bitcoin'],
    peer: () => ({ loaded: [], unloaded: mockUnloaded }),
    transactions: walletId =>
      walletId === FAKE_STANDING.walletId
        ? {
            count: peerCount,
            listed:
              mockIncoming == null ? [mockPeerTx] : [mockIncoming, mockPeerTx]
          }
        : { count: 0 },
    onSaveTxMetadata: (walletId, txid, metadata) => {
      if (walletId !== FAKE_STANDING.walletId || txid !== mockPeerTx.txid)
        return
      mockPeerTx = {
        ...mockPeerTx,
        metadata: { ...mockPeerTx.metadata, ...metadata }
      }
      mockSynced = { ...mockSynced, ...metadata }
      if (incoming) mockIncoming = { txid: 'b'.repeat(64) }
    },
    onLogin: () => {
      if (mockPush.notes != null && mockPush.missedLogins-- <= 0) {
        mockSynced = { ...mockSynced, notes: mockPush.notes }
        mockPush.notes = undefined
      }
      if (mockReach.toPeer) mockPeerTx = { ...mockPeerTx, metadata: mockSynced }
    }
  })
}

describe('sync/crossDevice/standingKeys#txMetadata', () => {
  it('has Mason save nothing of a step that fails', () => {
    expect(spec.showsKeys).toBe(true)
  })

  it('passes when the metadata crosses both ways', async () => {
    const result = await run()
    expect(result.error).toBeUndefined()
    expect(mockPeerTx.metadata).toEqual({
      name: 'E2E Peer Payee',
      category: 'Expense:E2E Peer',
      notes: 'Phone note'
    })
  })

  it('passes when a newer transaction reaches the wallet after the edit, finding the edited one by its txid', async () => {
    const result = await run({ incoming: true })
    expect(result.error).toBeUndefined()
    expect(mockIncoming).toBeDefined()
    expect(mockPeerTx.metadata?.notes).toBe('Phone note')
    expect(
      result.steps.some(step => step.startsWith('checkpoint phone-edit'))
    ).toBe(true)
  })

  it('takes the standing key after the fresh account, and edits the newest transaction', async () => {
    const result = await run()
    expect(result.steps.slice(0, 4)).toEqual([
      'freshAccount',
      'cli engine-config',
      'standingKeys wallet:bitcoin',
      'cli get-num-transactions'
    ])
    const checkpoints = result.steps
      .filter(step => step.startsWith('checkpoint'))
      .map(step => step.split(' ')[1])
    expect(checkpoints).toEqual([
      'signed-in',
      'synced',
      'peer-edit',
      'details',
      'phone-edit'
    ])
    const reads = result.calls.filter(([command]) =>
      command.startsWith('get-transactions')
    )
    // The newest once, for its txid; after that the one by its txid:
    expect(reads.length).toBeGreaterThan(1)
    expect(reads[0]).toEqual([
      'get-transactions',
      `--wallet-id=${FAKE_STANDING.walletId}`,
      '--limit=1'
    ])
    for (const read of reads.slice(1)) {
      expect(read).toEqual([
        'get-transactions',
        `--wallet-id=${FAKE_STANDING.walletId}`,
        `--search-string=${TXID}`,
        '--spam-threshold=0'
      ])
    }
    const [save] = result.calls.filter(
      ([command]) => command === 'save-tx-metadata'
    )
    expect(save).toEqual([
      'save-tx-metadata',
      `--wallet-id=${FAKE_STANDING.walletId}`,
      `--txid=${TXID}`,
      `--metadata=${JSON.stringify({
        name: 'E2E Peer Payee',
        category: 'Expense:E2E Peer',
        notes: 'Peer note'
      })}`
    ])
  })

  it("syncs the peer's edit, then signs the phone in on an emptied app, and the peer in again after the phone's", async () => {
    const result = await run()
    const at = (step: string, from = 0): number => {
      const index = result.steps.indexOf(step, from)
      expect(index).toBeGreaterThanOrEqual(0)
      return index
    }
    const save = at('cli save-tx-metadata')
    expect(
      result.steps.slice(save, at('wait for row E2E Peer Payee') + 1)
    ).toEqual([
      'cli save-tx-metadata',
      'cli wallet-sync',
      'sign in on new phone',
      'wait for rows Standing keys',
      'open Standing keys',
      'wait for row E2E Peer Payee'
    ])
    const edit = at('edit notes Phone note')
    expect(
      result.steps.slice(edit + 1, at('cli get-transactions', edit) + 1)
    ).toEqual([
      'cli logout',
      'cli login-with-password',
      'cli wait-for-all-wallets',
      'cli currency-wallets',
      'cli get-num-transactions',
      'cli wallet-sync',
      'cli get-transactions'
    ])
    const syncs = result.calls.filter(([command]) => command === 'wallet-sync')
    for (const sync of syncs) {
      expect(sync).toEqual([
        'wallet-sync',
        `--wallet-id=${FAKE_STANDING.walletId}`
      ])
    }
    const signIn = result.calls.find(
      ([command]) => command === 'login-with-password'
    )
    expect(signIn).toEqual([
      'login-with-password',
      `--username=${FRESH_ACCOUNT.username}`
    ])
  })

  it("logs the peer in again until a login has the phone's note", async () => {
    mockPush.missedLogins = 1
    const result = await run()
    expect(result.error).toBeUndefined()
    const logins = result.steps.filter(
      step => step === 'cli login-with-password'
    )
    expect(logins).toHaveLength(2)
    expect(result.steps.filter(step => step === 'cli logout')).toHaveLength(2)
    expect(
      result.steps.some(step => step.startsWith('checkpoint phone-edit'))
    ).toBe(true)
  })

  it('looks for the standing row on the wallet list, and the payee row after the edit', async () => {
    const result = await run()
    const signedIn = result.steps.find(step =>
      step.startsWith('checkpoint signed-in')
    )
    expect(signedIn).toContain('walletListRow.Standing keys.BTC')
    expect(result.steps).toContain('open Standing keys')
    expect(result.steps).toContain('wait for row (any)')
    expect(result.steps).toContain('wait for row E2E Peer Payee')
    expect(result.steps).toContain('open row E2E Peer Payee')
    expect(result.steps).toContain('edit notes Phone note')
  })

  it('takes no screenshot of the details scene, which can frame the txid and addresses', async () => {
    const result = await run()
    const unshot = result.steps
      .filter(step => step.startsWith('checkpoint'))
      .filter(step => step.endsWith('(no screenshot)'))
      .map(step => step.split(' ')[1])
    expect(unshot).toEqual(['details', 'phone-edit'])
  })

  it('sends nothing, and no step or log line holds the txid', async () => {
    const result = await run()
    for (const [command] of result.calls) {
      expect(SPEND_COMMANDS.has(command)).toBe(false)
    }
    for (const line of [...result.steps, ...result.logs]) {
      expect(line).not.toContain(TXID)
      expect(line).not.toContain(TXID.slice(0, 12))
    }
  })

  it('fails on a wallet that never syncs on the peer', async () => {
    const result = await run({ peerCount: FAKE_STANDING.transactions - 2 })
    expect(result.error).toEqual(
      new CheckpointFailure(
        `edge-cli's wallet knows of 5 transactions within ${
          PEER_SYNC_MS / 1000
        } s, not the 7 it held`
      )
    )
    expect(result.steps).not.toContain('open Standing keys')
  })

  it('fails on a phone that never lists the transactions', async () => {
    const result = await run({ phoneSyncs: false })
    expect(result.error).toEqual(
      new CheckpointFailure('The transaction list showed no transaction')
    )
    expect(result.calls.map(([command]) => command)).not.toContain(
      'save-tx-metadata'
    )
  })

  it("fails on a phone that never shows the peer's edit", async () => {
    const result = await run({ toPhone: false })
    expect(result.error).toEqual(
      new CheckpointFailure(
        'The transaction list showed no row for "E2E Peer Payee"'
      )
    )
    expect(result.steps).not.toContain('open row E2E Peer Payee')
  })

  it("fails on a peer that never sees the phone's note, naming the peer's own", async () => {
    const result = await run({ toPeer: false })
    const logins = result.steps.filter(
      step => step === 'cli login-with-password'
    ).length
    expect(logins).toBeGreaterThan(2)
    expect(result.error).toEqual(
      new CheckpointFailure(
        `edge-cli's transaction does not have the notes "Phone note" after ${logins} new logins in ${
          PEER_RELOGIN_MS / 1000
        } s: it has the notes "Peer note"`
      )
    )
    expect(
      result.steps.some(step => step.startsWith('checkpoint phone-edit'))
    ).toBe(false)
  })

  it('fails at its limit, saying how the last login failed, when the peer cannot load the wallet after its new logins', async () => {
    mockUnloaded = ['wallet:bitcoin']
    const result = await run()
    expect(result.error).toBeInstanceOf(CheckpointFailure)
    expect((result.error as Error).message).toMatch(
      new RegExp(
        `^edge-cli's transaction does not have the notes "Phone note" after \\d+ new logins in ${
          PEER_RELOGIN_MS / 1000
        } s: new login \\d+ failed: edge-cli could not load wallet:bitcoin wallets$`
      )
    )
    expect(
      result.steps.some(step => step.startsWith('checkpoint phone-edit'))
    ).toBe(false)
  })

  it("fails, quoting only what the scenario wrote, when the details lack the peer's notes", async () => {
    mockDetails = {
      category: 'Expense:E2E Peer',
      notes: 'Tap to Add Note (Optional)'
    }
    const result = await run()
    expect(result.error).toEqual(
      new CheckpointFailure(
        'The transaction details show the category "Expense:E2E Peer" and the notes another text, not the peer\'s "Expense:E2E Peer" and "Peer note"'
      )
    )
    expect(
      result.steps.some(step => step.startsWith('checkpoint details'))
    ).toBe(false)
  })
})
