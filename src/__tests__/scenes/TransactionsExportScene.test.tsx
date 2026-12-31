import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import DateTimePicker from '@react-native-community/datetimepicker'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { AirshipModal } from 'react-native-airship'

import { ButtonsModal } from '../../components/modals/ButtonsModal'
import { TransactionsExportScene } from '../../components/scenes/TransactionsExportScene'
import { Airship } from '../../components/services/AirshipInstance'
import { SettingsLabelRowComponent } from '../../components/settings/SettingsLabelRow'
import { formatDate } from '../../locales/intl'
import { lstrings } from '../../locales/strings'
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
        date: 1700000000,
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
        metadata: { name: 'Coffee', exchangeAmount: {} }
      }
    ]),
    watch() {}
  }
}

const fakeState: FakeState = {
  core: {
    account: {
      currencyWallets: {},
      currencyConfig: { bitcoin: fakeCurrencyConfig },
      watch() {}
    }
  }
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
    mockTrusted = true
    mockFill.mockReset()
    mockFill.mockImplementation(async () => ({ asked: 0, unavailable: 0 }))
  })

  async function pressExport(wallet: any): Promise<void> {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <TransactionsExportScene
          {...fakeEdgeAppSceneProps('transactionsExport', {
            sourceWallet: wallet,
            tokenId: null
          })}
        />
      </FakeProviders>
    )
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

describe('TransactionsExportScene dates', () => {
  const CHOSEN = new Date(1999, 4, 6)

  /** The day the row shows. */
  const shownDate = (label: string): string => {
    const row = screen
      .UNSAFE_getAllByType(SettingsLabelRowComponent)
      .find(node => node.props.label === label)
    return row?.props.right
  }
  const openDialog = async (label: string): Promise<void> => {
    render(
      <FakeProviders initialState={fakeState}>
        <Airship>
          <TransactionsExportScene
            {...fakeEdgeAppSceneProps('transactionsExport', {
              sourceWallet: makeWallet(),
              tokenId: null
            })}
          />
        </Airship>
      </FakeProviders>
    )
    await act(async () => {
      fireEvent.press(screen.getByText(label))
    })
  }
  const turnWheel = async (): Promise<void> => {
    await act(async () => {
      screen
        .UNSAFE_getByType(DateTimePicker)
        .props.onChange({ type: 'set' }, CHOSEN)
    })
  }

  it.each([
    ['start', lstrings.string_start, lstrings.string_end],
    ['end', lstrings.string_end, lstrings.string_start]
  ])('changes its %s date only on Done', async (_which, label, other) => {
    await openDialog(label)
    const before = shownDate(label)
    const otherBefore = shownDate(other)
    expect(before).not.toBe(formatDate(CHOSEN))

    await turnWheel()
    await act(async () => {
      screen.UNSAFE_getByType(AirshipModal).props.onCancel()
      await jest.advanceTimersByTimeAsync(1000)
    })
    expect(screen.UNSAFE_queryByType(DateTimePicker)).toBeNull()
    expect(shownDate(label)).toBe(before)

    await act(async () => {
      fireEvent.press(screen.getByText(label))
    })
    await turnWheel()
    await act(async () => {
      fireEvent.press(screen.getByText(lstrings.string_done_cap))
      await jest.advanceTimersByTimeAsync(1000)
    })
    expect(shownDate(label)).toBe(formatDate(CHOSEN))
    expect(shownDate(other)).toBe(otherBefore)
  })
})
