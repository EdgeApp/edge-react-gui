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
  /** What the launch, and the peer's making of its wallets, fail with. */
  launchFails: false,
  walletsFail: false,
  /** Opens the row's Send scene, for its image or its text. */
  scan: (_row: string): void => {}
}

/** The row whose image or text holds this. */
const mockRowOf = (text: string): string => {
  const step = mockSteps.find(
    step => step.startsWith('photo ') && step.endsWith(` ${text}`)
  )
  return step?.split(' ')[1] ?? ''
}

/** Takes the modal off the top, or fails as the rig would. */
const mockAnswer = (modal: string): void => {
  mockSteps.push(`answer ${modal}`)
  if (mockPhone.modals[0] !== modal) throw new Error(`No ${modal} shows`)
  mockPhone.modals.shift()
}

jest.mock('../../../rigs/launch', () => ({
  ...jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').launch(),
  launchCleared: async () => {
    if (mockPhone.launchFails) throw new Error('no launch')
  }
}))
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
    mockPhone.scan(image.name)
  },
  scanText: async (_ctx: unknown, text: string) => {
    mockSteps.push(`type ${text}`)
    mockPhone.scan(mockRowOf(text))
  },
  scanPhotoWithoutCode: async (_ctx: unknown, image: { name: string }) => {
    mockSteps.push(`scan ${image.name}`)
    if (!mockPhone.hasToast) throw new Error('No toast')
  }
}))

/** The Send scene the app opens for a row's request. */
function openSend(scanned: string): void {
  mockPhone.scans++
  const link: AssetLink | undefined = ASSET_LINKS.find(
    ({ row }) => row === scanned
  )
  if (link == null) throw new Error(`No image or text of a row: ${scanned}`)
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
    launchFails: false,
    walletsFail: false,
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
        ? mockPhone.walletsFail
          ? { results: [] }
          : { results: PLUGINS.map(id => ({ ok: true, wallet: { id } })) }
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
    // Each row's own image, then its own text, in the rows' order:
    const uriOf = (row: string): string =>
      steps.find(step => step.startsWith(`photo ${row} `))?.split(' ')[2] ?? ''
    expect(new Set(ASSET_LINKS.map(({ row }) => uriOf(row))).size).toBe(
      ASSET_LINKS.length
    )
    expect(steps.filter(step => /^(?:scan|type) /.test(step))).toEqual([
      ...ASSET_LINKS.flatMap(({ row }) => [
        `scan ${row}`,
        `type ${uriOf(row)}`
      ]),
      'scan noQr'
    ])
    // Once for each wallet:
    expect(steps.filter(step => step === 'answer offer')).toHaveLength(8)
    expect(steps.filter(step => step === 'answer warning')).toHaveLength(1)
    expect(logs).toHaveLength(24)
  })

  it('fails, naming the checkpoint, on a wrong address, amount, memo, tag or wallet', async () => {
    const payee = ASSET_LINKS.find(({ row }) => row === 'ripple')?.payee ?? ''
    expect(payee).not.toBe('')
    for (const [row, right, wrong] of [
      // Its wallet's own address, and one of the request's own:
      ['litecoin', addressOf('litecoin'), addressOf('bitcoin')],
      ['ripple', payee, addressOf('ripple')],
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
    mockPhone.scan = row => {
      openSend(row)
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

  it('ends the peer’s work before it goes on from a failed launch', async () => {
    const whole = await run()
    const isPeers = (step: string): boolean => step.startsWith('cli ')
    const before = whole.steps.slice(
      0,
      whole.steps.findIndex(step => step.startsWith('photos '))
    )
    mockSteps.length = 0
    mockPhone.launchFails = true
    const failed = await run()
    expect(String(failed.error)).toContain('no launch')
    expect(failed.steps.filter(isPeers)).toEqual(before.filter(isPeers))
    // With both failed, the one that is not thrown is in the log:
    mockSteps.length = 0
    mockPhone.walletsFail = true
    const both = await run()
    expect(String(both.error)).not.toContain('no launch')
    expect(both.logs).toContain('the launch failed too: Error: no launch')
  })

  it('runs nothing on the phone when the peer has a plugin off', async () => {
    const { error, steps } = await run(PLUGINS.slice(1))
    expect(String(error)).toContain('edge-cli has no bitcoin plugin on')
    expect(steps).toEqual(['freshAccount', 'cli engine-config'])
  })
})
