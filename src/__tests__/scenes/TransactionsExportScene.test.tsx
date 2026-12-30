import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import { type Disklet, makeMemoryDisklet } from 'disklet'
import * as React from 'react'
import { Platform, Switch } from 'react-native'

import { ButtonsModal } from '../../components/modals/ButtonsModal'
import { TextInputModal } from '../../components/modals/TextInputModal'
import { TransactionsExportScene } from '../../components/scenes/TransactionsExportScene'
import { Airship } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { initialState } from '../../reducers/scenes/SettingsReducer'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

const mockShareOpen = jest.fn(async (_opts: unknown) => {})
jest.mock('react-native-share', () => ({
  __esModule: true,
  default: {
    open: async (opts: unknown) => {
      await mockShareOpen(opts)
    }
  }
}))

const mockFiles = new Map<string, string>()
jest.mock('react-native-fs', () => ({
  DocumentDirectoryPath: '/documents',
  ExternalCachesDirectoryPath: '/external-caches',
  writeFile: async (path: string, contents: string) => {
    mockFiles.set(path, contents)
  }
}))

let mockTrusted = true
jest.mock('../../actions/SettingsActions', () => ({
  ...jest.requireActual<object>('../../actions/SettingsActions'),
  syncedSettingsAreTrusted: () => mockTrusted
}))

const mockFill = jest.fn(async () => ({ asked: 0, unavailable: 0 }))
jest.mock('../../actions/TransactionExportActions', () => ({
  updateTxsFiat: () => async () => await mockFill()
}))

const fakeCurrencyConfig = makeFakeCurrencyConfig(btcCurrencyInfo)

function makeWallet(): any {
  return {
    id: 'wallet-1',
    name: 'Wallet',
    type: 'wallet:bitcoin',
    currencyConfig: fakeCurrencyConfig,
    currencyInfo: fakeCurrencyConfig.currencyInfo,
    fiatCurrencyCode: 'iso:USD',
    balanceMap: new Map([[null, '0']]),
    enabledTokenIds: [],
    disklet: {
      getText: async () => {
        throw Object.assign(new Error('Cannot load "exportTxInfo.json"'), {
          code: 'ENOENT'
        })
      },
      setText: async () => {}
    },
    getTransactions: jest.fn(async () => [
      {
        txid: 'tx-1',
        date: 1792016000, // 2026-10-14 22:13:20 UTC
        currencyCode: 'BTC',
        tokenId: null,
        nativeAmount: '-50000',
        networkFee: '1000',
        blockHeight: 800000,
        ourReceiveAddresses: [],
        signedTx: '',
        walletId: 'wallet-1',
        isSend: true,
        memos: [],
        metadata: {
          name: 'Coffee',
          category: 'Expense:Food',
          notes: 'With Bob',
          exchangeAmount: { 'iso:USD': 12.5 }
        }
      }
    ]),
    watch() {}
  }
}

function renderScene(
  wallet: any,
  ui?: FakeState['ui']
): ReturnType<typeof render> {
  const state: FakeState = {
    core: {
      account: {
        currencyWallets: {},
        currencyConfig: { bitcoin: fakeCurrencyConfig },
        watch() {}
      }
    },
    ui
  }
  return render(
    <FakeProviders initialState={state}>
      <TransactionsExportScene
        {...fakeEdgeAppSceneProps('transactionsExport', {
          sourceWallet: wallet,
          tokenId: null
        })}
      />
    </FakeProviders>
  )
}

/**
 * The order the export scene acts in, which the plan tests cannot see.
 *
 * A refusal has to come before any history or rates work, which can take up
 * to ten minutes, and the warnings have to be read before the share sheet
 * covers the scene, which a toast would fade under.
 */
describe('TransactionsExportScene', () => {
  let shown: unknown[]
  let order: string[]

  beforeEach(() => {
    shown = []
    order = []
    mockShareOpen.mockImplementation(async () => {
      order.push('share')
    })
    jest.spyOn(Airship, 'show').mockImplementation((async (render: any) => {
      shown.push(render({ resolve() {}, reject() {}, on() {} }))
      order.push('modal')
      return 'ok'
    }) as any)
  })

  afterEach(() => {
    jest.restoreAllMocks()
    mockShareOpen.mockClear()
    mockTrusted = true
    mockFill.mockReset()
    mockFill.mockImplementation(async () => ({ asked: 0, unavailable: 0 }))
  })

  async function pressExport(wallet: any): Promise<void> {
    const rendered = renderScene(wallet)
    await act(async () => {
      fireEvent.press(rendered.getByText(lstrings.string_export))
    })
  }

  it('refuses before reading any history when the settings are untrusted', async () => {
    mockTrusted = false
    const wallet = makeWallet()
    await pressExport(wallet)
    expect(wallet.getTransactions).not.toHaveBeenCalled()
    expect(mockFill).not.toHaveBeenCalled()
    expect((shown[0] as any).props.message).toBe(
      lstrings.export_transaction_settings_unreadable
    )
    expect(mockShareOpen).not.toHaveBeenCalled()
  })

  it('opens the share sheet only once the unpriced count is dismissed', async () => {
    // A modal that stays open until dismissed, so the order is decided by
    // the scene awaiting it — not by which call happens first. A toast is
    // also `Airship.show`, with a matching `message`, and is never awaited,
    // so a warning shown as one would fade under the share sheet.
    mockFill.mockImplementation(async () => ({ asked: 1, unavailable: 1 }))
    let dismiss: (value: 'ok') => void = () => {}
    jest.spyOn(Airship, 'show').mockImplementation((async (render: any) => {
      shown.push(render({ resolve() {}, reject() {}, on() {} }))
      order.push('modal')
      return await new Promise<'ok'>(resolve => {
        dismiss = resolve
      })
    }) as any)
    await pressExport(makeWallet())
    expect(order).toStrictEqual(['modal'])
    expect(mockShareOpen).not.toHaveBeenCalled()
    expect((shown[0] as any).type).toBe(ButtonsModal)
    expect((shown[0] as any).props.message).toMatch(/1 of the 1/)
    await act(async () => {
      dismiss('ok')
    })
    expect(order).toStrictEqual(['modal', 'share'])
  })
})

/** Splits the CSV text into one record per row, keyed by column name. */
function readCsv(text: string): Array<Record<string, string>> {
  // Every value these tests export is free of commas and quotes:
  const [header, ...rows] = text
    .trim()
    .split('\n')
    .map(row => row.split(',').map(field => field.replace(/^"|"$/g, '')))
  return rows.map(row =>
    Object.fromEntries(header.map((column, i) => [column, row[i]]))
  )
}

/**
 * What the user gets from an export: the files the scene writes for the share
 * sheet, and the choices it brings back the next time.
 */
describe('TransactionsExportScene files', () => {
  const ACCOUNT_ID = 'pgM8cDt7bySnWTzs2MyI'
  const { export_transaction_bitwave_csv: bitwave } = lstrings
  const { export_transaction_csv: csv } = lstrings
  const { export_transaction_quickbooks_qbo: qbo } = lstrings

  /** What the Bitwave prompt is pre-filled with, each time it opens. */
  let prefills: Array<string | undefined>
  let answer: string | undefined

  beforeEach(() => {
    mockFiles.clear()
    prefills = []
    answer = undefined
    // The files are named by this local time, with no zeros added: 2026-11-5
    // at 14:30:45 is 2026115143045.
    jest.useFakeTimers({ now: new Date(2026, 10, 5, 14, 30, 45) })
    jest.spyOn(Airship, 'show').mockImplementation((async (render: any) => {
      const modal = render({ resolve() {}, reject() {}, on() {} })
      if (modal.type !== TextInputModal) return 'ok'
      prefills.push(modal.props.initialValue)
      return answer
    }) as any)
  })

  const { OS } = Platform
  afterEach(() => {
    jest.restoreAllMocks()
    mockShareOpen.mockClear()
    Platform.OS = OS
  })

  async function openScene(
    disklet: Disklet,
    wallet: any = makeWallet()
  ): Promise<ReturnType<typeof render>> {
    Object.assign(wallet, { name: 'My Savings', disklet })
    const rendered = renderScene(wallet, {
      settings: {
        ...initialState,
        denominationSettings: {
          bitcoin: { BTC: btcCurrencyInfo.denominations[2] }
        }
      }
    })
    // The saved choices load after the first render:
    await act(async () => {})
    return rendered
  }

  async function press(
    scene: ReturnType<typeof render>,
    ...labels: string[]
  ): Promise<void> {
    for (const label of labels) {
      await act(async () => {
        fireEvent.press(scene.getByText(label))
      })
    }
  }

  /** The switches, in the order the scene lists them: QBO, CSV, Bitwave. */
  function switches(scene: ReturnType<typeof render>): boolean[] {
    return scene.UNSAFE_getAllByType(Switch).map(node => node.props.value)
  }

  it('C780142, C779561: fills in the Bitwave rows, with the entered account ID', async () => {
    answer = ` ${ACCOUNT_ID} `
    const scene = await openScene(makeMemoryDisklet())
    await press(scene, csv, bitwave, lstrings.string_export)

    expect([...mockFiles.keys()]).toStrictEqual([
      '/documents/My-Savings-BTC-2026115143045.bitwave.csv'
    ])
    const rows = readCsv([...mockFiles.values()][0])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      accountId: ACCOUNT_ID,
      amount: '0.0005',
      amountTicker: 'BTC',
      blockchainId: 'tx-1',
      memo: 'With Bob',
      'metadata:myCustomMetadata1': 'Expense:Food',
      transactionType: 'withdrawal'
    })
    scene.unmount()
  })

  it('C780143: brings back the chosen formats and the account ID', async () => {
    const disklet = makeMemoryDisklet()
    answer = ACCOUNT_ID
    const first = await openScene(disklet)
    expect(switches(first)).toStrictEqual([false, true, false])
    await press(first, qbo, csv, bitwave, lstrings.string_export)
    expect(prefills).toStrictEqual([''])
    first.unmount()

    const second = await openScene(disklet)
    expect(switches(second)).toStrictEqual([true, false, true])
    await press(second, lstrings.string_export)
    expect(prefills).toStrictEqual(['', ACCOUNT_ID])
    second.unmount()
  })

  it.each<['ios' | 'android', string]>([
    ['ios', '/documents'],
    ['android', '/external-caches']
  ])(
    'C780147: names the files and fills in the CSV in the display unit on %s',
    async (os, directory) => {
      Platform.OS = os
      const wallet = makeWallet()
      const scene = await openScene(makeMemoryDisklet(), wallet)
      await press(scene, qbo, lstrings.string_export)

      const stem = `${directory}/My-Savings-BTC-2026115143045`
      expect([...mockFiles.keys()]).toStrictEqual([
        `${stem}.csv`,
        `${stem}.qbo`
      ])
      expect(mockShareOpen).toHaveBeenCalledWith(
        expect.objectContaining({
          urls: [`file://${stem}.csv`, `file://${stem}.qbo`]
        })
      )

      // The scene opens on the whole last month:
      expect(wallet.getTransactions).toHaveBeenCalledWith({
        tokenId: null,
        startDate: new Date(2026, 9, 1),
        endDate: new Date(2026, 10, 1)
      })

      // 50,000 satoshis out and a 1,000 satoshi fee, in bits:
      expect(readCsv(mockFiles.get(`${stem}.csv`) ?? '')).toMatchObject([
        {
          CURRENCY_CODE: 'BTC',
          DATE: '2026-10-14',
          TIME: '22:13',
          PAYEE_PAYER_NAME: 'Coffee',
          AMT_ASSET: '-500',
          DENOMINATION: 'bits',
          'iso:USD': '-12.5',
          AMT_NETWORK_FEES_ASSET: '10',
          TXID: 'tx-1'
        }
      ])
      const qboText = mockFiles.get(`${stem}.qbo`) ?? ''
      expect(qboText).toContain('<TRNTYPE>DEBIT\n')
      expect(qboText).toContain('<DTPOSTED>20261014221320.000\n')
      expect(qboText).toContain('<TRNAMT>-500\n')
      scene.unmount()
    }
  )
})
