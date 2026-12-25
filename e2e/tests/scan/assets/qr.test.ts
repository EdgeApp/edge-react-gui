import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import {
  ASSET_LINKS,
  type AssetLink,
  shownAddressOf
} from '../../../core/appLinks'
import { CheckpointFailure } from '../../../core/result'
import { runWalletSpec, type WalletRun } from '../../../test/fakeWalletRun'
import type * as Mocks from '../../../test/walletSpecMocks'
import {
  specSteps as mockSteps,
  startEachAfresh
} from '../../../test/walletSpecMocks'
import spec from './qr.e2e'

const PLUGINS = [
  'bitcoin',
  'litecoin',
  'ethereum',
  'base',
  'solana',
  'ripple',
  'stellar',
  'cosmoshub'
]
const addressOf = (pluginId: string): string => `address-of-${pluginId}`

/** The phone: its Send scene, and the modals over it. */
const mockPhone = {
  /** The scene's texts. */
  screen: [] as string[],
  /** The modals that cover the scene, the top one first. */
  modals: [] as string[],
  /** The scans so far. */
  scans: 0,
  /** Whether the account has seen the first-send warning. */
  warned: false,
  /** The wallets whose offer has come. */
  offered: new Set<string>(),
  /** Changes what a row's Send scene shows. */
  alter: (_row: string, texts: string[]): string[] => texts,
  hasToast: true,
  scan: (): void => {}
}

/** Takes the modal off the top, or fails as the rig would. */
const mockAnswer = (modal: string): void => {
  mockSteps.push(`answer ${modal}`)
  if (mockPhone.modals[0] !== modal) throw new Error(`No ${modal} shows`)
  mockPhone.modals.shift()
}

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
jest.mock('../../../rigs/links', () => ({
  acceptScamWarning: async () => {
    mockAnswer('warning')
  },
  declineGetCrypto: async () => {
    mockAnswer('offer')
  }
}))
jest.mock('../../../rigs/scan', () => ({
  ...jest.requireActual<object>('../../../rigs/scan'),
  openScanner: async () => {
    mockPhone.screen = ['scanModalTextInput']
  },
  scanPhoto: async (_ctx: unknown, image: { name: string }) => {
    mockSteps.push(`scan ${image.name}`)
    mockPhone.scan()
  },
  scanText: async (_ctx: unknown, text: string) => {
    mockSteps.push(`type ${text}`)
    mockPhone.scan()
  },
  scanPhotoWithoutCode: async (_ctx: unknown, image: { name: string }) => {
    mockSteps.push(`scan ${image.name}`)
    if (!mockPhone.hasToast) throw new Error('No toast')
  }
}))

/** The Send scene the app opens for the next request in turn. */
function openSend(): void {
  // Each row is scanned twice:
  const link: AssetLink = ASSET_LINKS[Math.floor(mockPhone.scans++ / 2)]
  const { row, pluginId, amount, code, memo } = link
  mockPhone.screen = mockPhone.alter(row, [
    `Send from Wallet, Payee ${pluginId} (${code})`,
    shownAddressOf(link, addressOf(pluginId)),
    `${amount} ($0.01)`,
    ...(memo == null ? [] : [memo.title, memo.value])
  ])
  // The offer comes for every empty wallet, with a buy button or without:
  if (!mockPhone.offered.has(pluginId)) mockPhone.modals.unshift('offer')
  mockPhone.offered.add(pluginId)
  if (!mockPhone.warned) mockPhone.modals.unshift('warning')
  mockPhone.warned = true
}

startEachAfresh()
beforeEach(() => {
  Object.assign(mockPhone, {
    screen: [],
    modals: [],
    scans: 0,
    warned: false,
    offered: new Set(),
    alter: (_row: string, texts: string[]) => texts,
    hasToast: true,
    scan: openSend
  })
})

const run = async (plugins = PLUGINS): Promise<WalletRun> =>
  await runWalletSpec(spec.scenarios.photoAndText, {
    steps: mockSteps,
    plugins,
    peer: () => ({ loaded: [] }),
    addressOf,
    answers: command =>
      command === 'create-currency-wallets'
        ? { results: PLUGINS.map(id => ({ ok: true, wallet: { id } })) }
        : undefined,
    // A modal covers the scene:
    shows: () =>
      mockPhone.modals.length > 0 ? mockPhone.modals : mockPhone.screen
  })

describe('scan/assets/qr', () => {
  it('opens each Send scene by a photo and by text, then finds no code', async () => {
    const { error, steps, logs } = await run()
    expect(error).toBeUndefined()
    const checked = steps.flatMap(
      step => /^checkpoint (\S+) .*\(no screenshot\)$/.exec(step)?.[1] ?? []
    )
    expect(checked).toEqual([
      ...ASSET_LINKS.flatMap(({ row }) => [`${row}-photo`, `${row}-text`]),
      'no-qr'
    ])
    expect(steps.filter(step => step.startsWith('checkpoint '))).toHaveLength(
      checked.length
    )
    expect(steps.filter(step => step.startsWith('photos '))).toEqual([
      `photos ${ASSET_LINKS.map(({ row }) => row).join(' ')} noQr`
    ])
    expect(steps).toContain(
      `type litecoin:${addressOf('litecoin')}?amount=0.0012`
    )
    // Once for each wallet:
    expect(steps.filter(step => step === 'answer offer')).toHaveLength(8)
    expect(steps.filter(step => step === 'answer warning')).toHaveLength(1)
    expect(logs).toHaveLength(24)
  })

  it('fails, naming the checkpoint, on a wrong amount, memo, tag or wallet', async () => {
    for (const [row, right, wrong] of [
      ['litecoin', '0.0012 LTC', '0.012 LTC'],
      ['base', 'Payee base', 'Payee ethereum'],
      ['solana', 'e2e-solana', 'Add memo'],
      ['ripple', '1600016', '16000'],
      ['stellar', 'Memo Text', 'Memo ID']
    ]) {
      mockPhone.modals = []
      mockPhone.scans = 0
      mockPhone.warned = false
      mockPhone.offered.clear()
      mockPhone.alter = (at, texts) =>
        at === row ? texts.map(text => text.replace(right, wrong)) : texts
      const { error } = await run()
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(String(error)).toContain(`Checkpoint ${row}-photo: not visible`)
    }
  })

  it('fails on an offer it does not expect, which covers the scene', async () => {
    mockPhone.scan = () => {
      openSend()
      // The second scan of the first row:
      if (mockPhone.scans === 2) mockPhone.modals.unshift('offer')
    }
    const { error } = await run()
    expect(String(error)).toContain('Checkpoint bitcoin-text: not visible')
  })

  it('fails without the toast of an image with no code', async () => {
    mockPhone.hasToast = false
    const { error, steps } = await run()
    expect(String(error)).toContain('No toast')
    expect(steps[steps.length - 1]).toBe('scan noQr')
  })

  it('runs nothing on the phone when the peer has a plugin off', async () => {
    const { error, steps } = await run(PLUGINS.slice(1))
    expect(String(error)).toContain('edge-cli has no bitcoin plugin on')
    expect(steps).toEqual(['freshAccount', 'cli engine-config'])
  })
})
