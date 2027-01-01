import { describe, expect, it, jest } from '@jest/globals'

import { CheckpointFailure } from '../../../core/result'
import type { NamedWallet } from '../../../rigs/walletList'
import type { ListedRows } from '../../../rigs/walletMenu'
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
import spec from './lifecycle.e2e'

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
jest.mock('../../../rigs/relogin', () => ({
  ...jest.requireActual<object>('../../../rigs/relogin'),
  logoutAndBack: jest.fn(async () => {
    mockSteps.push('new login')
  })
}))
jest.mock('../../../rigs/settings', () => ({
  ...jest.requireActual<object>('../../../rigs/settings'),
  openSettingsRow: jest.fn(async () => {})
}))
jest.mock('../../../rigs/createWallet', () => ({
  ...jest.requireActual<object>('../../../rigs/createWallet'),
  openCreateList: jest.fn(async () => {}),
  selectAssets: jest.fn(async () => {}),
  createSelected: jest.fn(async () => {}),
  leaveCreateList: jest.fn(async () => {}),
  requirePicked: jest.fn(async (_ctx: unknown, names: string[]) => {
    mockSteps.push(`picked ${names.join(', ')}`)
  })
}))
jest.mock('../../../rigs/walletMenu', () => ({
  ...jest.requireActual<object>('../../../rigs/walletMenu'),
  chooseInMenu: jest.fn(async () => {}),
  openRestoreWallets: jest.fn(async () => {}),
  openWalletMenu: jest.fn(async () => {}),
  renameWallet: jest.fn(async () => {}),
  togglePause: jest.fn(
    async (_ctx: unknown, { name }: NamedWallet, paused: boolean) => {
      mockSteps.push(`${paused ? 'pause' : 'unpause'} ${name}`)
    }
  ),
  waitForPaused: jest.fn(
    async (_ctx: unknown, { name }: NamedWallet, paused: boolean) => {
      mockSteps.push(`${name} is ${paused ? '' : 'not '}paused`)
    }
  ),
  waitForRows: jest.fn(async (_ctx: unknown, rows: ListedRows) => {
    mockSteps.push(mockRowsStep(rows))
  }),
  archiveWallet: jest.fn(
    async (_ctx: unknown, { name }: NamedWallet, rows: ListedRows) => {
      mockSteps.push(`archive ${name}`, mockRowsStep(rows))
    }
  )
}))

/** The rows a rig was told to wait for, as a step. */
function mockRowsStep({ listed = [], notListed = [] }: ListedRows): string {
  const names = (wallets: NamedWallet[]): string =>
    wallets.map(({ name, code }) => `${name} ${code}`).join(', ')
  return `rows: ${names(listed)}; gone: ${names(notListed)}`
}

startEachAfresh()

const wallet = (
  type: string,
  name: string
): FakePeerWallets['loaded'][number] => ({
  id: type,
  name,
  type: `wallet:${type}`
})
const splitName = (chain: string): string => `My ${chain} (Split from My Ether)`
const POLYGON = wallet('polygon', splitName('Polygon'))
const ARBITRUM = wallet('arbitrum', splitName('Arbitrum'))
const KEPT = [
  wallet('bitcoin', 'Renamed BTC'),
  wallet('ethereum', 'My Ether'),
  wallet('base', splitName('Base'))
]
const SPLIT = { loaded: [...KEPT, POLYGON, ARBITRUM] }
const RESTORED = { loaded: [...KEPT, POLYGON] }

interface Options {
  split?: FakePeerWallets
  archived?: FakePeerWallets
  /** The peer's answers after the restore, the last again and again. */
  restored?: FakePeerWallets[]
  addressOf?: (id: string) => string
}

async function run(options: Options = {}): Promise<WalletRun> {
  const {
    split = SPLIT,
    archived = { loaded: KEPT },
    restored = [RESTORED],
    addressOf = () => '0xAb'
  } = options
  let looks = 0
  return await runWalletSpec(spec.scenarios.createRenameArchiveRestore, {
    steps: mockSteps,
    plugins: ['bitcoin', 'ethereum', 'polygon', 'arbitrum', 'base'],
    peer: () => {
      if (mockSteps.includes('tap ^Confirm$')) {
        return restored[Math.min(looks++, restored.length - 1)]
      }
      return mockSteps.includes(`archive ${ARBITRUM.name}`) ? archived : split
    },
    addressOf
  })
}

const failsWith = async (options: Options, message: string): Promise<void> => {
  const { error } = await run(options)
  expect(error).toBeInstanceOf(CheckpointFailure)
  expect(String(error)).toContain(message)
}

describe("the spec of a wallet's life", () => {
  it('passes when the peer sees each change', async () => {
    // One address, however each wallet writes it:
    const { error, steps } = await run({
      addressOf: id => (id === 'base' ? '0xAB' : '0xab')
    })
    expect(error).toBeUndefined()
    // The splits are known to be picked before they are made:
    const names = [POLYGON, ARBITRUM, KEPT[2]].map(({ name }) => name)
    expect(steps.indexOf(`picked ${names.join(', ')}`)).toBeLessThan(
      steps.indexOf('tap splitWalletConfirmButton')
    )
    expect(steps).toContain(`picked ${names.join(', ')}`)
  })

  it('asks the phone for each change, in the order it is made', async () => {
    const { steps } = await run()
    const isPhoneCheck = (step: string): boolean =>
      /^(rows|archive|new login|pause|unpause|tap \^Confirm)|paused$/.test(step)
    const [polygon, arbitrum, base] = [
      'Polygon POL',
      'Arbitrum ETH',
      'Base ETH'
    ]
      .map(split => split.split(' '))
      .map(([chain, code]) => `${splitName(chain)} ${code}`)
    expect(steps.filter(isPhoneCheck)).toEqual([
      'rows: My Bitcoin BTC; gone: ',
      'pause Renamed BTC',
      `rows: ${polygon}, ${arbitrum}, ${base}; gone: `,
      `archive ${POLYGON.name}`,
      'rows: ; gone: ',
      `archive ${ARBITRUM.name}`,
      `rows: ${base}, My Ether ETH; gone: ${polygon}`,
      'new login',
      'Renamed BTC is paused',
      `rows: Renamed BTC BTC, My Ether ETH, ${base}; gone: My Bitcoin BTC, ${polygon}, ${arbitrum}`,
      'unpause Renamed BTC',
      'tap ^Confirm$',
      `rows: ${polygon}, ${base}; gone: ${arbitrum}`
    ])
  })

  it('names the split that never reached the peer', async () => {
    await failsWith(
      { split: { loaded: [...KEPT, ARBITRUM], unloaded: ['wallet:polygon'] } },
      `no ${POLYGON.name} loaded; it has not loaded wallet:polygon`
    )
  })

  it('fails when a split has an address of its own', async () => {
    await failsWith(
      { addressOf: id => (id === 'base' ? '0xCD' : '0xAB') },
      'My Ether and its splits have 2 addresses, not one'
    )
  })

  it('waits for the new name on the peer', async () => {
    const old = [wallet('bitcoin', 'My Bitcoin'), ...KEPT.slice(1)]
    await failsWith({ archived: { loaded: old } }, 'no Renamed BTC loaded')
  })

  it('fails when Polygon, archived first, is still active', async () => {
    await failsWith(
      { archived: { loaded: [...KEPT, POLYGON] } },
      'wallet:polygon still active'
    )
  })

  it('takes an archived wallet that is only not loaded for no archived one', async () => {
    await failsWith(
      { archived: { loaded: KEPT, unloaded: ['wallet:arbitrum'] } },
      'wallet:arbitrum still active'
    )
  })

  const ACTIVE = 'My Arbitrum is active again on the peer'
  it.each<[string, FakePeerWallets[], string]>([
    ['has loaded', [SPLIT], ACTIVE],
    [
      'loads after Polygon',
      [{ loaded: RESTORED.loaded, unloaded: ['wallet:arbitrum'] }, SPLIT],
      ACTIVE
    ],
    [
      'never loads',
      [{ loaded: RESTORED.loaded, unloaded: ['wallet:arbitrum'] }],
      ACTIVE
    ],
    [
      'is not known by its type yet',
      [{ loaded: RESTORED.loaded, unloaded: [''] }, SPLIT],
      ACTIVE
    ],
    [
      'is never known by its type',
      [{ loaded: RESTORED.loaded, unloaded: [''] }],
      'a wallet of unknown type'
    ]
  ])(
    'fails when Arbitrum was restored too and %s',
    async (_, restored, message) => {
      await failsWith({ restored: [{ loaded: KEPT }, ...restored] }, message)
    }
  )
})
