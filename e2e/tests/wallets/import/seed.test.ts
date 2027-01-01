import { beforeAll, describe, expect, it, jest } from '@jest/globals'

import en from '../../../../src/locales/en_US'
import { CheckpointFailure } from '../../../core/result'
import {
  SEED_WALLET_TYPES,
  type SeedWallets,
  seedWallets
} from '../../../rigs/seedAddresses'
import { WALLET_TYPE_ROWS } from '../../../rigs/walletTypes'
import { runWalletSpec, type WalletRun } from '../../../test/fakeWalletRun'
import {
  BY_BIP_UTILS,
  TEST_SEED,
  XPUB_BY_BIP_UTILS
} from '../../../test/seedPhrase'
import type * as Mocks from '../../../test/walletSpecMocks'
import {
  specSteps as mockSteps,
  startEachAfresh
} from '../../../test/walletSpecMocks'
import spec from './seed.e2e'

/** What each modal shows, by its title and wallet; undefined shows nothing. */
const mockShown: Record<string, string | undefined> = {}
let mockWallet = ''
/** What the screen shows beside a view key. */
let mockWarning = ''
/** Every other text of the screen, which a read lists before the key. */
let mockOthers: string[] = []
let mockSeedWallets: SeedWallets | undefined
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
jest.mock('../../../rigs/sideMenu', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').sideMenu()
)
jest.mock('../../../rigs/tap', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').tap()
)
jest.mock('../../../rigs/createWallet', () => ({
  ...jest.requireActual<object>('../../../rigs/createWallet'),
  openCreateList: jest.fn(async () => {}),
  selectAssets: jest.fn(async () => {}),
  importSelected: jest.fn(async (_ctx: unknown, opts: { names: string[] }) => {
    mockSteps.push(`import ${opts.names.join(', ')}`)
  })
}))
// The real one, made once, since its key derivation takes seconds:
jest.mock('../../../rigs/seedAddresses', () => {
  const actual = jest.requireActual<{
    seedWallets: (seed: string) => SeedWallets
  }>('../../../rigs/seedAddresses')
  return {
    ...actual,
    seedWallets: (seed: string) =>
      (mockSeedWallets ??= actual.seedWallets(seed))
  }
})
jest.mock('../../../rigs/walletMenu', () => ({
  ...jest.requireActual<object>('../../../rigs/walletMenu'),
  openWalletMenu: jest.fn(async (_ctx: unknown, name: string) => {
    mockWallet = name
  }),
  chooseInMenu: jest.fn(async (_ctx: unknown, option: string) => {
    mockSteps.push(`choose ${option}`)
  }),
  answerPassword: jest.fn(async (_ctx: unknown, password: string) => {
    mockSteps.push(password === 'not the password' ? 'wrong answer' : 'answer')
  }),
  readSecretModal: jest.fn(
    async (
      _ctx: unknown,
      title: string,
      holds: (text: string, texts: string[]) => boolean
    ) => {
      mockSteps.push(`read ${title}`)
      const shown = mockShown[`${title} ${mockWallet}`]
      const texts = [
        title,
        ...mockOthers,
        ...(shown == null ? [] : [shown]),
        mockWarning
      ]
      return texts.find(text => holds(text, texts))
    }
  )
}))

beforeAll(() => {
  // It derives when it is asked:
  const { dogecoinXpub, isAddress } = seedWallets(TEST_SEED)
  dogecoinXpub()
  for (const type of SEED_WALLET_TYPES) isAddress(type, '')
}, 60000)
startEachAfresh()

const OTHER_SEED = TEST_SEED.replace(/abandon/g, 'zoo')
const VIEW_KEY = 'uview1'.padEnd(120, 'q')
const HEX_KEY = '0x'.padEnd(66, '4e')
const WIF_KEY = 'L'.padEnd(52, 'w5')
const RIPPLE_KEY = 's'.padEnd(29, 'n7')
const SHORT_PHRASE = `${'legal '.repeat(11)}winner`
/** Every key a test shows, and the start of each. */
const NEVER_SAID = [
  TEST_SEED,
  OTHER_SEED,
  XPUB_BY_BIP_UTILS,
  VIEW_KEY,
  HEX_KEY,
  WIF_KEY,
  RIPPLE_KEY,
  SHORT_PHRASE
].flatMap(key => [key, key.slice(0, 6)])
/**
 * What may be on the screen beside a key: any text of the app, every wallet's
 * name alone and in its menu's title, and the account's own.
 */
const ORDINARY = [
  ...Object.values(en),
  ...WALLET_TYPE_ROWS.flatMap(({ name }) => [name, `${name}, 0 BTC, $0.00`]),
  // A username and a password as the runner makes them:
  'e2e-20261222200000-k3x9q2ab',
  'aB3'.repeat(8)
]
const rawKeys = (seed: string, imported = true): string =>
  JSON.stringify({ ethereumMnemonic: seed, imported }, null, 2)

/** What a phone shows that has imported the seed. */
const RIGHT: Record<string, string> = {
  'Get Seed My Bitcoin Cash': TEST_SEED,
  'Get Seed My Doge': TEST_SEED,
  'Get Seed My XRP': `${TEST_SEED}\n`,
  'Get Seed My Ether': `Seed Phrase:\n${TEST_SEED}\n\nPrivate Key:\n0x12`,
  'Get Seed My Zcash': `Seed Phrase:\n${TEST_SEED}\n\nBirthday Height:\n2500000`,
  'Raw Keys My Ether': rawKeys(TEST_SEED),
  'View XPub Address My Doge': XPUB_BY_BIP_UTILS,
  'Private View Key My Zcash': VIEW_KEY
}

interface Options {
  shown?: Record<string, string | undefined>
  warning?: string
  /** The other texts of the screen. */
  others?: string[]
  /** The types the peer never gets. */
  missing?: string[]
  /** Another address of a type than its own. */
  addresses?: Record<string, string>
}

async function run(options: Options = {}): Promise<WalletRun> {
  const {
    shown = {},
    warning = 'Do not share this key unless necessary.',
    others = [],
    missing = [],
    addresses = {}
  } = options
  mockWarning = warning
  mockOthers = others
  Object.assign(mockShown, RIGHT, shown)
  const imported = SEED_WALLET_TYPES.filter(type => !missing.includes(type))
  const run = await runWalletSpec(spec.scenarios.perRunSeedKeys, {
    steps: mockSteps,
    plugins: SEED_WALLET_TYPES.map(type => type.replace('wallet:', '')),
    peer: () => ({
      loaded: [
        { id: 'one-run', name: 'One-run seed', type: 'wallet:bitcoin' },
        ...(mockSteps.some(step => step.startsWith('import '))
          ? imported.map(type => ({ id: type, name: type, type }))
          : [])
      ]
    }),
    addressOf: id => addresses[id] ?? BY_BIP_UTILS[id]
  })
  // Whatever happened, no line, step or failure quotes a key:
  const said = JSON.stringify([run.steps, run.logs, String(run.error)])
  for (const key of NEVER_SAID) expect(said).not.toContain(key)
  return run
}

const failsWith = async (options: Options, message: string): Promise<void> => {
  mockSteps.length = 0
  const { error } = await run(options)
  expect(error).toBeInstanceOf(CheckpointFailure)
  expect(String(error)).toContain(message)
}

describe('the seed import spec', () => {
  it('has Mason capture nothing when a step fails', () => {
    expect(spec.showsKeys).toBe(true)
  })

  it('passes on a phone that shows the keys of the seed', async () => {
    const { error, steps } = await run()
    expect(error).toBeUndefined()
    // The CLI's plugins are checked before it makes the seed's wallet:
    expect(steps.slice(0, 3)).toEqual([
      'freshAccount',
      'cli engine-config',
      'oneRunSeed'
    ])
    expect(steps.filter(step => step.startsWith('read '))).toEqual([
      ...Array(5).fill('read Get Seed'),
      'read Raw Keys',
      'read View XPub Address',
      'read Private View Key'
    ])
  })

  it('takes no checkpoint once a key may show, until its modal has gone', async () => {
    const { steps } = await run()
    let mayShow = false
    let checkpoints = 0
    for (const step of steps) {
      if (step === 'answer' || step.startsWith('choose view')) mayShow = true
      if (step.startsWith('read ')) mayShow = false
      if (!step.startsWith('checkpoint ')) continue
      ++checkpoints
      expect([step, mayShow]).toEqual([step, false])
    }
    expect(checkpoints).toBe(3)
  })

  it('names the types the peer never got', async () => {
    await failsWith(
      { missing: ['wallet:dash', 'wallet:bitcoin'] },
      'no imported wallet:bitcoin loaded, no imported wallet:dash loaded'
    )
  })

  it('fails on an address of another seed or another chain', async () => {
    const osmosis = BY_BIP_UTILS['wallet:osmosis']
    await failsWith(
      {
        addresses: {
          'wallet:dash': BY_BIP_UTILS['wallet:dogecoin'],
          'wallet:osmosis': osmosis.replace('osmo1', 'cosmos1')
        }
      },
      'The imported wallet:dash, wallet:osmosis wallets do not have the address their seed gives'
    )
  })

  it.each([
    ['My Doge', OTHER_SEED],
    ['My Ether', `Seed Phrase:\n${OTHER_SEED}\n\nPrivate Key:\n0x12`],
    ['My Ether', TEST_SEED],
    ['My Ether', HEX_KEY],
    ['My Ether', `Private Key:\n${HEX_KEY}`],
    ['My Zcash', `Seed Phrase:\n${SHORT_PHRASE}\n\nBirthday Height:\n2500000`],
    ['My Bitcoin Cash', SHORT_PHRASE],
    ['My Doge', `${WIF_KEY}\n`],
    ['My XRP', RIPPLE_KEY],
    ['My Zcash', `Seed Phrase:\n${TEST_SEED}\n\nBirthday Height:\n419200`]
  ])('fails when %s shows another key: %#', async (name, text) => {
    await failsWith(
      { shown: { [`Get Seed ${name}`]: text } },
      `${name} showed another master private key than it was imported from`
    )
  })

  it.each([
    [rawKeys(OTHER_SEED)],
    [rawKeys(TEST_SEED, false)],
    [JSON.stringify({ ethereumKey: HEX_KEY, imported: true }, null, 2)],
    ['{}'],
    [rawKeys(TEST_SEED).slice(0, -1)]
  ])('fails on raw keys that are not those of the import: %#', async text => {
    await failsWith(
      { shown: { 'Raw Keys My Ether': text } },
      'My Ether showed other raw keys'
    )
  })

  it('fails on another xpub', async () => {
    const xpub = XPUB_BY_BIP_UTILS.replace(/.$/, '4')
    await failsWith(
      { shown: { 'View XPub Address My Doge': xpub } },
      'My Doge showed another xpub than its seed gives'
    )
  })

  it.each([
    [
      'Get Seed My XRP',
      'My XRP showed nothing in the form of a master private key'
    ],
    ['Raw Keys My Ether', 'My Ether showed no JSON object as its raw keys'],
    ['View XPub Address My Doge', 'My Doge showed no xpub'],
    [
      'Private View Key My Zcash',
      'My Zcash did not show its private view key with its warning'
    ]
  ])('says that nothing showed: %s', async (modal, message) => {
    await failsWith({ shown: { [modal]: undefined } }, message)
    // Nor is any other text of the screen taken for the key:
    await failsWith(
      { shown: { [modal]: undefined }, others: ORDINARY },
      message
    )
  })

  it('finds the keys among every other text of the app', async () => {
    const { error } = await run({ others: ORDINARY })
    expect(error).toBeUndefined()
  })

  it('takes the 24-word phrase before any other key', async () => {
    const { error } = await run({ others: [HEX_KEY, SHORT_PHRASE] })
    expect(error).toBeUndefined()
  })

  it('takes no raw keys that are no JSON object', async () => {
    await failsWith(
      { shown: { 'Raw Keys My Ether': `"ethereumMnemonic" ${TEST_SEED}` } },
      'My Ether showed no JSON object as its raw keys'
    )
  })

  it.each<[string, Options]>([
    ['without its warning', { warning: 'Private View Key' }],
    [
      'of 63 characters',
      { shown: { 'Private View Key My Zcash': VIEW_KEY.slice(0, 63) } }
    ]
  ])('takes no view key %s', async (_, options) => {
    await failsWith(
      options,
      'My Zcash did not show its private view key with its warning'
    )
  })
})
