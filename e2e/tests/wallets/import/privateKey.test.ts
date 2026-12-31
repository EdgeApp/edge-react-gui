import { describe, expect, it, jest } from '@jest/globals'

import type { OneRunKey } from '../../../core/context'
import type * as Result from '../../../core/result'
import { CheckpointFailure } from '../../../core/result'
import type * as Receive from '../../../rigs/receive'
import type * as WalletTypes from '../../../rigs/walletTypes'
import { PRIVATE_KEY_IMPORTS } from '../../../rigs/walletTypes'
import { runWalletSpec, type WalletRun } from '../../../test/fakeWalletRun'
import type * as Mocks from '../../../test/walletSpecMocks'
import {
  specSteps as mockSteps,
  startEachAfresh
} from '../../../test/walletSpecMocks'
import spec from './privateKey.e2e'

/** What the phone does wrong. */
const mockPhone = {
  /** The wallet whose import fails. */
  refuses: '',
  /** The wallet whose Receive scene shows another address. */
  showsWrong: '',
  signInFails: false,
  keysFail: false
}
/** A wallet's address, as the phone has it. */
const mockAddressOf = (type: string): string => `address-of-${type}`

jest.mock('../../../rigs/launch', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').launch()
)
jest.mock('../../../rigs/login', () => ({
  signInWithPassword: async () => {
    mockSteps.push('sign in')
    if (mockPhone.signInFails) throw new Error('no sign-in')
  }
}))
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
  selectAssets: jest.fn(
    async (_ctx: unknown, groups: Array<{ search: string }>) => {
      mockSteps.push(`search ${groups.map(({ search }) => search).join(', ')}`)
    }
  ),
  importSelected: jest.fn(
    async (
      _ctx: unknown,
      opts: { names: string[]; importText: string; birthdayHeight?: string }
    ) => {
      const { names, importText, birthdayHeight = 'none' } = opts
      mockSteps.push(
        `import ${importText} into ${names.join(', ')}, ${birthdayHeight}`
      )
      if (names.includes(mockPhone.refuses)) {
        const { CheckpointFailure } = jest.requireActual<typeof Result>(
          '../../../core/result'
        )
        throw new CheckpointFailure('Import Key Failed')
      }
    }
  )
}))
jest.mock('../../../rigs/receive', () => ({
  checkReceive: jest.fn(
    async (...args: Parameters<typeof Receive.checkReceive>) => {
      const [, { name }, { isAddress, hasMinimum = false }] = args
      mockSteps.push(
        `receive ${name}${hasMinimum ? ', least balance first' : ''}`
      )
      const { PRIVATE_KEY_IMPORTS: rows } = jest.requireActual<
        typeof WalletTypes
      >('../../../rigs/walletTypes')
      const type = rows.find(row => row.name === name)?.type ?? ''
      if (name === mockPhone.showsWrong || !isAddress(mockAddressOf(type)))
        throw new Error(`wrong address on ${name}`)
    }
  )
}))

startEachAfresh()

const TYPES = PRIVATE_KEY_IMPORTS.map(({ type }) => type)
const ALONE = ['solana', 'stellar', 'fio', 'ripple'].map(id => `wallet:${id}`)

const privateKey = (walletType: string): OneRunKey => {
  if (mockPhone.keysFail) throw new Error('no key made')
  const importsInto =
    walletType === 'wallet:ethereum'
      ? TYPES.filter(type => !ALONE.includes(type))
      : [walletType]
  return {
    key: `key-of-${walletType}`,
    importsInto,
    isAddress: (type, address) =>
      importsInto.includes(type) && address === mockAddressOf(type)
  }
}

interface Options extends Partial<typeof mockPhone> {
  /** The types the peer never gets. */
  missing?: string[]
  /** Another address of a type than its own, on the peer. */
  addresses?: Record<string, string>
}

async function run(options: Options = {}): Promise<WalletRun> {
  const { missing = [], addresses = {}, ...phone } = options
  Object.assign(mockPhone, {
    refuses: '',
    showsWrong: '',
    signInFails: false,
    keysFail: false,
    ...phone
  })
  const run = await runWalletSpec(spec.scenarios.nonPrivacy, {
    steps: mockSteps,
    plugins: TYPES.map(type => type.replace('wallet:', '')),
    privateKey,
    peer: () => ({
      loaded: [
        // A wallet from before the imports, of no key of this run:
        { id: 'before', name: 'Before', type: 'wallet:ethereum' },
        ...(mockSteps.some(step => step.startsWith('import '))
          ? TYPES.filter(type => !missing.includes(type)).map(type => ({
              id: type,
              name: type,
              type
            }))
          : [])
      ]
    }),
    addressOf: id => addresses[id] ?? mockAddressOf(id)
  })
  // No line and no failure quotes a key or an address:
  const said = JSON.stringify([run.logs, String(run.error)])
  expect(said).not.toMatch(/key-of-|address-of-/)
  return run
}

describe('the private key import spec', () => {
  it('has Mason capture nothing when a step fails', () => {
    expect(spec.showsKeys).toBe(true)
  })

  it('imports five keys into twelve wallets, each type once', async () => {
    const { error, steps } = await run()
    expect(error).toBeUndefined()
    expect(
      steps.filter(step => /^(?:search|import|receive) /.test(step))
    ).toEqual([
      'search Ethereum, Base, anc, Hedera, Sui, Polkadot, Liberland',
      'import key-of-wallet:ethereum into My Ether, My Base, My Avalanche, My Binance Smart Chain, My Hedera, My Sui, My Polkadot, My Liberland, none',
      'search Solana',
      'import key-of-wallet:solana into My Solana, none',
      'search Stellar',
      'import key-of-wallet:stellar into My Stellar, none',
      'search FIO',
      'import key-of-wallet:fio into My FIO, none',
      'search XRP',
      'import key-of-wallet:ripple into My XRP, none',
      'receive My Avalanche',
      'receive My Solana',
      'receive My Stellar, least balance first',
      'receive My FIO',
      'receive My XRP, least balance first'
    ])
    // The CLI's plugins are checked before it makes a key:
    expect(steps.indexOf('cli engine-config')).toBeLessThan(
      steps.findIndex(step => step.startsWith('oneRunPrivateKey'))
    )
    expect(
      steps
        .filter(step => step.startsWith('checkpoint '))
        .map(step => step.split(' ')[1])
    ).toEqual(
      ['evm', 'solana', 'stellar', 'fio', 'xrp'].map(name => `${name}-imported`)
    )
  })

  it('takes no checkpoint while an address may show', async () => {
    const { steps } = await run()
    const first = steps.findIndex(step => step.startsWith('receive '))
    expect(
      steps.slice(first).filter(step => step.startsWith('checkpoint '))
    ).toEqual([])
  })

  it('makes every key before it goes on from a failed sign-in', async () => {
    const { error, steps } = await run({ signInFails: true })
    expect(String(error)).toContain('no sign-in')
    expect(
      steps.filter(step => step.startsWith('oneRunPrivateKey'))
    ).toHaveLength(5)
    expect(steps.some(step => step.startsWith('import '))).toBe(false)
    // With both failed, the one that is not thrown is in the log:
    const both = await run({ signInFails: true, keysFail: true })
    expect(String(both.error)).toContain('no sign-in')
    expect(both.logs).toContain('the keys failed too: Error: no key made')
  })

  it.each<[string, Options, string]>([
    ['an import that fails', { refuses: 'My FIO' }, 'Import Key Failed'],
    [
      'types the peer never got',
      { missing: ['wallet:sui', 'wallet:fio'] },
      'no imported wallet:sui loaded, no imported wallet:fio loaded'
    ],
    [
      'addresses of another key on the peer',
      {
        addresses: {
          'wallet:hedera': 'elsewhere',
          'wallet:base': mockAddressOf('wallet:solana')
        }
      },
      'The imported wallet:base, wallet:hedera wallets do not have the address their key gives'
    ]
  ])('fails, by name, on %s', async (_, options, message) => {
    const { error } = await run(options)
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(String(error)).toContain(message)
  })

  it('fails on a wrong address on the phone', async () => {
    const { error } = await run({ showsWrong: 'My Stellar' })
    expect(String(error)).toContain('wrong address on My Stellar')
  })
})
