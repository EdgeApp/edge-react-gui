import { describe, expect, it, jest } from '@jest/globals'

import { CheckpointFailure } from '../../../core/result'
import { CLI_WALLET_PLUGINS, WALLET_TYPE_ROWS } from '../../../rigs/walletTypes'
import {
  type FakePeerWallets,
  runWalletSpec,
  type WalletRun
} from '../../../test/fakeWalletRun'
import type * as Mocks from '../../../test/walletSpecMocks'
import {
  specSteps as mockSteps,
  startEachAfresh
} from '../../../test/walletSpecMocks'
import spec from './allTypes.e2e'

jest.mock('../../../rigs/launch', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').launch()
)
jest.mock('../../../rigs/login', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').login()
)
jest.mock('../../../rigs/modals', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').modals()
)
jest.mock('../../../rigs/navigation', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').navigation()
)
jest.mock('../../../rigs/tap', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').tap()
)
jest.mock('../../../rigs/createWallet', () => ({
  ...jest.requireActual<object>('../../../rigs/createWallet'),
  openCreateList: jest.fn(async () => {}),
  selectAssets: jest.fn(async () => {}),
  createSelected: jest.fn(async (_ctx: unknown, opts: { names: string[] }) => {
    mockSteps.push(`create ${opts.names.length}`)
  })
}))
jest.mock('../../../rigs/walletMenu', () => ({
  ...jest.requireActual<object>('../../../rigs/walletMenu'),
  findOnWalletList: jest.fn(
    async (_ctx: unknown, wallets: Array<{ name: string; code: string }>) => {
      for (const { name, code } of wallets)
        mockSteps.push(`find ${name} ${code}`)
    }
  )
}))

startEachAfresh()

const PEER_ROWS = WALLET_TYPE_ROWS.filter(({ phoneCode }) => phoneCode == null)
/** One wallet of each row the CLI loads, as the peer lists them. */
const ALL = PEER_ROWS.map(({ name, type }, i) => ({ id: `${i}`, name, type }))
const isSegwitRow = (id: string): boolean =>
  PEER_ROWS[Number(id)]?.format === 'bip49'

const run = async (
  peer: FakePeerWallets,
  isSegwit = isSegwitRow
): Promise<WalletRun> =>
  await runWalletSpec(spec.scenarios.dataDriven, {
    steps: mockSteps,
    plugins: CLI_WALLET_PLUGINS,
    peer: () => peer,
    isSegwit
  })

describe('the spec of every wallet type', () => {
  it('passes when the peer has one wallet of each row, and looks for the rest on the phone', async () => {
    const { error, steps } = await run({
      loaded: ALL,
      unloaded: ['wallet:zcash']
    })
    expect(error).toBeUndefined()
    expect(steps).toContain(`create ${WALLET_TYPE_ROWS.length}`)
    expect(steps.filter(step => step.startsWith('find '))).toEqual([
      'find My Monero XMR',
      'find My Zcash ZEC',
      'find My Zano ZANO',
      'find My Pirate ARRR',
      'find My Filecoin FIL'
    ])
  })

  const isLast = (type: string, i: number): boolean =>
    i === ALL.map(wallet => wallet.type).lastIndexOf(type)
  it.each<[string, FakePeerWallets, string]>([
    [
      'has not reached the peer',
      { loaded: ALL.filter(({ type }) => type !== 'wallet:dash') },
      '0 of 1 wallet:dash loaded'
    ],
    [
      'has reached it once of twice',
      {
        loaded: ALL.filter(
          ({ type }, i) => type !== 'wallet:bitcoin' || !isLast(type, i)
        )
      },
      '1 of 2 wallet:bitcoin loaded'
    ],
    [
      'was made twice',
      { loaded: [...ALL, { id: 'x', name: 'My Dash 2', type: 'wallet:dash' }] },
      '2 of 1 wallet:dash loaded'
    ],
    [
      'has one more that does not load',
      { loaded: ALL, unloaded: ['wallet:dash'] },
      '1 of 1 wallet:dash loaded; it has not loaded wallet:dash'
    ]
  ])('fails, and names the type, when one %s', async (_, peer, message) => {
    const { error, steps } = await run(peer)
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(String(error)).toContain(`within 150 s: ${message}`)
    expect(steps.some(step => step.startsWith('find '))).toBe(false)
  })

  it.each<[string, boolean, string]>([
    ['Segwit', true, 'bip49 and bip49'],
    ['no Segwit', false, 'bip44 and bip44']
  ])(
    'fails, and names the type, when both rows of one made %s',
    async (_, made, has) => {
      const { error } = await run({ loaded: ALL }, id =>
        PEER_ROWS[Number(id)].type === 'wallet:litecoin'
          ? made
          : isSegwitRow(id)
      )
      expect(error).toEqual(
        new CheckpointFailure(
          `Wallets were created in the wrong format: wallet:litecoin in ${has}, not bip49 and bip44`
        )
      )
    }
  )

  it('takes the two formats of a type in either order', async () => {
    const { error } = await run({ loaded: [...ALL].reverse() })
    expect(error).toBeUndefined()
  })
})
