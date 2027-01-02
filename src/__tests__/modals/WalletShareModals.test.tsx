import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type { EdgeAccount, EdgeCurrencyWallet } from 'edge-core-js'
import type { InfoRollup } from 'edge-info-server'
import * as React from 'react'
import { Dimensions, FlatList, StyleSheet, Switch, Text } from 'react-native'
import { ScrollView } from 'react-native-gesture-handler'
import type { ReactTestInstance } from 'react-test-renderer'

import { AnimatedHeight } from '../../components/common/AnimatedHeight'
import { WalletSharedPill } from '../../components/common/WalletSharedPill'
import { fadeOutTime } from '../../components/modals/AirshipFullScreenSpinner'
import { EdgeModal } from '../../components/modals/EdgeModal'
import { WalletShareChooserModal } from '../../components/modals/WalletShareChooserModal'
import { WalletShareConfirmModal } from '../../components/modals/WalletShareConfirmModal'
import { WalletShareHistoryModal } from '../../components/modals/WalletShareHistoryModal'
import { WalletShareModeModal } from '../../components/modals/WalletShareModeModal'
import { WalletShareReceivedModal } from '../../components/modals/WalletShareReceivedModal'
import { WalletShareSelectModal } from '../../components/modals/WalletShareSelectModal'
import { WalletShareSelectRow } from '../../components/rows/WalletShareSelectRow'
import { WalletShareTokenRows } from '../../components/rows/WalletShareTokenRows'
import { Airship } from '../../components/services/AirshipInstance'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { SharePartyText } from '../../components/text/SharePartyText'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { SimpleTextInput } from '../../components/themed/SimpleTextInput'
import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { SPECIAL_CURRENCY_INFO } from '../../constants/WalletAndCurrencyConstants'
import { lstrings } from '../../locales/strings'
import { useDispatch } from '../../types/reactRedux'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { countFades, passTime } from '../../util/fake/fakeFades'
import { getRowHeight, measureCreated } from '../../util/fake/fakeMeasure'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import {
  makeTestWallet,
  makeTestWalletListItem,
  testTetherToken
} from '../../util/fake/fakeSearchTestData'
import { infoServerData } from '../../util/network'

const SCREEN_HEIGHT = Dimensions.get('window').height

function makeWallet(
  id: string,
  name: string,
  extra: Partial<EdgeCurrencyWallet> = {}
): EdgeCurrencyWallet {
  return {
    ...makeTestWallet(btcCurrencyInfo, name),
    id,
    balanceMap: new Map([[null, '123456789']]),
    canSign: true,
    on: () => () => {},
    ...extra
  }
}

const walletA = makeWallet('wallet-a', 'Spending')
const walletB = makeWallet('wallet-b', 'Savings')
const viewOnlyWallet = makeWallet('wallet-c', 'Shared to me', {
  canSign: false
})
const tokenWallet = makeWallet('wallet-f', 'Has tokens', {
  currencyConfig: makeFakeCurrencyConfig(btcCurrencyInfo, {
    'token-one': {
      currencyCode: 'USDC',
      displayName: 'USD Coin',
      denominations: [{ multiplier: '1000000', name: 'USDC' }],
      networkLocation: {}
    },
    'token-two': {
      currencyCode: 'WBTC',
      displayName: 'Wrapped Bitcoin',
      denominations: [{ multiplier: '100000000', name: 'WBTC' }],
      networkLocation: {}
    }
  }),
  enabledTokenIds: ['token-one', 'token-two']
})
const moneroWallet = makeWallet('wallet-d', 'My Monero', {
  currencyInfo: {
    ...btcCurrencyInfo,
    pluginId: 'monero',
    currencyCode: 'XMR',
    displayName: 'Monero',
    unsafeSyncNetwork: true
  }
})

const fakeState: FakeState = {
  sortedWalletList: [
    makeTestWalletListItem(walletA),
    makeTestWalletListItem(walletB)
  ] as any
}

const ETH = 'wallet:ethereum'
const ethCurrencyInfo = {
  ...btcCurrencyInfo,
  pluginId: 'ethereum',
  currencyCode: 'ETH',
  displayName: 'Ethereum',
  walletType: ETH
}
const makeEthWallet = (id: string, name: string): EdgeCurrencyWallet =>
  makeWallet(id, name, { currencyInfo: ethCurrencyInfo })

const ethWallet = makeEthWallet('eth-a', 'My Ether')

/** An account with these wallets, which may still be loading. */
const makeFakeAccount = (
  walletInfos: Array<{ id: string; type: string }> = [],
  extra: Partial<EdgeAccount> = {}
): EdgeAccount => {
  const account: Partial<EdgeAccount> = {
    username: 'bob',
    activeWalletIds: walletInfos.map(info => info.id),
    allKeys: walletInfos.map(info => ({
      appIds: [],
      archived: false,
      deleted: false,
      hidden: false,
      keys: {},
      sortIndex: 0,
      ...info
    })),
    currencyConfig: {
      bitcoin: makeFakeCurrencyConfig(btcCurrencyInfo),
      ethereum: makeFakeCurrencyConfig(ethCurrencyInfo)
    },
    currencyWallets: {},
    ...extra
  }
  return account as EdgeAccount
}

/** What the info server sends to turn off the creation of a currency. */
const noEthereum: Partial<InfoRollup> = {
  assetOverrides: { disable: { ethereum: true } }
}

describe('Wallet sharing modals', () => {
  it('chooser renders both directions', () => {
    const rendered = render(
      <FakeProviders>
        <WalletShareChooserModal
          bridge={fakeAirshipBridge}
          nickname="Alice"
          onEditNickname={() => {}}
        />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('select row swaps the icon for a checkmark when selected', () => {
    const unselected = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareSelectRow
          wallet={walletA}
          selected={false}
          onPress={() => {}}
        />
      </FakeProviders>
    )
    const selected = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareSelectRow wallet={walletA} selected onPress={() => {}} />
      </FakeProviders>
    )
    expect(unselected.toJSON()).toMatchSnapshot('unselected')
    expect(selected.toJSON()).toMatchSnapshot('selected')
    expect(JSON.stringify(unselected.toJSON())).not.toEqual(
      JSON.stringify(selected.toJSON())
    )
    unselected.unmount()
    selected.unmount()
  })

  it('select modal lists mainnet wallets', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareSelectModal
          bridge={fakeAirshipBridge}
          account={makeFakeAccount()}
          counterpartyName="Bob"
        />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('mode modal pins spend-only and view-only-source wallets', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareModeModal
          bridge={fakeAirshipBridge}
          wallets={[walletA, moneroWallet, viewOnlyWallet]}
        />
      </FakeProviders>
    )
    // A spend-only wallet keeps a live toggle, so tapping it can explain
    // itself; a view-only source has nothing to explain and stays dead:
    const [plain, spendOnly, viewOnlySource] =
      rendered.UNSAFE_getAllByType(Switch)
    expect(plain.props.disabled).toBe(false)
    expect(plain.props.value).toBe(false)
    expect(spendOnly.props.disabled).toBe(false)
    expect(spendOnly.props.value).toBe(true)
    expect(viewOnlySource.props.disabled).toBe(true)
    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it("mode modal lists a wallet's tokens beneath it", () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareModeModal
          bridge={fakeAirshipBridge}
          wallets={[tokenWallet]}
        />
      </FakeProviders>
    )
    const text = JSON.stringify(rendered.toJSON())
    expect(text).toContain('USD Coin')
    expect(text).toContain('Wrapped Bitcoin')
    // Tokens ride on the parent's keys, so they get no toggle of their own:
    expect(rendered.UNSAFE_getAllByType(Switch)).toHaveLength(1)
    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('confirm modal shows each mode', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareConfirmModal
          bridge={fakeAirshipBridge}
          entries={[
            { wallet: walletA, mode: 'viewOnly' },
            { wallet: tokenWallet, mode: 'spend' }
          ]}
          counterpartyName="Bob"
          onConfirm={async () => {}}
        />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('history modal interleaves both directions by date', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareHistoryModal
          bridge={fakeAirshipBridge}
          sharingState={{
            sharedWith: [
              {
                name: 'Bob',
                shareType: 'viewOnly',
                sharingDate: '2026-09-02T10:00:00.000Z'
              }
            ],
            sharedFrom: [
              {
                name: 'Carol',
                shareType: 'spend',
                sharingDate: '2026-09-01T10:00:00.000Z'
              }
            ]
          }}
        />
      </FakeProviders>
    )
    const text = JSON.stringify(rendered.toJSON())
    // Oldest first, whichever list it came from:
    expect(text).toContain('Sep 1, 2026')
    expect(text.indexOf('Sep 1, 2026')).toBeLessThan(
      text.indexOf('Sep 2, 2026')
    )
    expect(text).toContain('Carol')
    expect(text).toContain('Bob')
    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('history modal shows the day here, and a name wherever it belongs', () => {
    // The tests run in Los Angeles, where this is still the day before:
    const sharingDate = '2026-09-03T04:00:00.000Z'
    const template = jest.replaceProperty(
      lstrings as { wallet_share_history_shared_with_1s: string },
      'wallet_share_history_shared_with_1s',
      '%1$s has this'
    )
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareHistoryModal
          bridge={fakeAirshipBridge}
          sharingState={{
            sharedWith: [{ name: 'Bob', shareType: 'spend', sharingDate }],
            sharedFrom: [{ name: '', shareType: 'spend', sharingDate }]
          }}
        />
      </FakeProviders>
    )
    expect(rendered.queryAllByText('Sep 2, 2026')).toHaveLength(2)
    expect(rendered.queryByText('Bob has this')).not.toBeNull()
    expect(
      rendered.queryByText(`Shared by ${lstrings.wallet_share_unnamed_party}`)
    ).not.toBeNull()
    // It takes part in the sheet's own gestures:
    expect(rendered.UNSAFE_queryByType(ScrollView)).not.toBeNull()
    template.restore()
    rendered.unmount()
  })

  it('shared pill only renders for a shared wallet', () => {
    const plain = render(
      <FakeProviders initialState={fakeState}>
        <WalletSharedPill wallet={walletA} />
      </FakeProviders>
    )
    expect(plain.toJSON()).toEqual(null)
    plain.unmount()

    const shared = render(
      <FakeProviders initialState={fakeState}>
        <WalletSharedPill
          wallet={makeWallet('wallet-e', 'Shared one', {
            sharingState: {
              sharedWith: [
                {
                  name: 'Bob',
                  shareType: 'spend',
                  sharingDate: '2026-09-01T10:00:00.000Z'
                }
              ],
              sharedFrom: []
            }
          } as any)}
        />
      </FakeProviders>
    )
    expect(JSON.stringify(shared.toJSON())).toContain('Shared')
    expect(shared.toJSON()).toMatchSnapshot()
    shared.unmount()
  })

  it('received modal lists what arrived', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareReceivedModal
          bridge={fakeAirshipBridge}
          entries={[
            { wallet: walletA, mode: 'viewOnly' },
            { wallet: walletB, mode: 'spend' }
          ]}
          counterpartyName="Alice"
        />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('received modal names the wallets that did not open', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareReceivedModal
          bridge={fakeAirshipBridge}
          entries={[{ wallet: walletA, mode: 'viewOnly' }]}
          unopenedNames={['Monero', 'newcoin']}
          counterpartyName="Alice"
        />
      </FakeProviders>
    )
    expect(rendered.queryByText('Spending')).not.toBeNull()
    expect(
      rendered.queryByText(lstrings.wallet_share_not_opened_title)
    ).not.toBeNull()
    expect(rendered.queryByText('Monero, newcoin')).not.toBeNull()
    rendered.unmount()
  })

  it('the lists that can be long fill the sheet at once', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareModeModal bridge={fakeAirshipBridge} wallets={[walletA]} />
      </FakeProviders>
    )
    const { props } = rendered.UNSAFE_getByType(FlatList)
    expect(props.initialNumToRender).toBe(20)
    expect(props.scrollIndicatorInsets).toBe(SCROLL_INDICATOR_INSET_FIX)
    rendered.unmount()
  })

  it('the sharer sees the same list, titled for their side', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareReceivedModal
          bridge={fakeAirshipBridge}
          variant="shared"
          entries={[
            { wallet: walletA, mode: 'viewOnly' },
            { wallet: walletB, mode: 'spend' }
          ]}
          counterpartyName="Bob"
        />
      </FakeProviders>
    )
    const text = JSON.stringify(rendered.toJSON())
    expect(text).toContain('You have shared access to the following wallets')
    expect(text).not.toContain('You have received')
    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })
})

/** A wallet whose properties can change while it is on the screen. */
function makeLiveWallet(id: string, extra: object = {}): any {
  const watchers = new Map<string, Array<(value: unknown) => void>>()
  const wallet: any = {
    ...makeWallet(id, id),
    ...extra,
    watch: (name: string, callback: (value: unknown) => void) => {
      watchers.set(name, [...(watchers.get(name) ?? []), callback])
      return () => {}
    }
  }
  wallet.update = async (name: string, value: unknown) => {
    await act(async () => {
      wallet[name] = value
      for (const callback of watchers.get(name) ?? []) callback(value)
    })
  }
  return wallet
}

type Rendered = ReturnType<typeof render>

describe('Wallet sharing choices', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  const makeBridge = (): any => ({ ...fakeAirshipBridge, resolve: jest.fn() })

  it('chooser answers with a side, a rename, or nothing', () => {
    const bridge = makeBridge()
    const onEditNickname = jest.fn()
    const rendered = render(
      <FakeProviders>
        <WalletShareChooserModal
          bridge={bridge}
          nickname="Alice"
          onEditNickname={onEditNickname}
        />
      </FakeProviders>
    )
    fireEvent.press(rendered.getByText(lstrings.wallet_share_send_title))
    fireEvent.press(rendered.getByText(lstrings.wallet_share_get_title))
    fireEvent.press(rendered.getByTestId('modal-close-button'))
    expect(bridge.resolve.mock.calls).toEqual([
      ['share'],
      ['receive'],
      [undefined]
    ])
    fireEvent.press(rendered.getByTestId('walletShareNickname'))
    expect(onEditNickname).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('mode modal answers with a mode for each wallet', async () => {
    const bridge = makeBridge()
    const show = jest.spyOn(Airship, 'show').mockResolvedValue(undefined)
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareModeModal
          bridge={bridge}
          wallets={[walletA, walletB, moneroWallet]}
        />
      </FakeProviders>
    )
    const getValues = (): boolean[] =>
      rendered.UNSAFE_getAllByType(Switch).map(({ props }) => props.value)
    const toggle = (index: number, value: boolean): void => {
      fireEvent(
        rendered.UNSAFE_getAllByType(Switch)[index],
        'valueChange',
        value
      )
    }
    toggle(0, true)
    toggle(1, true)
    toggle(1, false)
    expect(getValues()).toEqual([true, false, true])
    expect(show).not.toHaveBeenCalled()

    // This one explains itself, and stays on:
    toggle(2, false)
    expect(getValues()).toEqual([true, false, true])
    const [[renderModal]]: any = show.mock.calls
    expect(renderModal(fakeAirshipBridge).props.message).toBe(
      lstrings.wallet_share_mode_spend_only_message
    )

    fireEvent.press(rendered.getByText(lstrings.string_next_capitalized))
    await passTime(100)
    fireEvent.press(rendered.getByTestId('modal-close-button'))
    expect(bridge.resolve.mock.calls).toEqual([
      [
        [
          { wallet: walletA, mode: 'spend' },
          { wallet: walletB, mode: 'viewOnly' },
          { wallet: moneroWallet, mode: 'spend' }
        ]
      ],
      [undefined]
    ])
    rendered.unmount()
  })

  it('confirm modal closes once the share works, and resets if not', async () => {
    const bridge = makeBridge()
    const error = new Error('No network')
    const showError = jest
      .spyOn(AirshipInstance, 'showError')
      .mockImplementation(() => {})
    const onConfirm = jest
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined)
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareConfirmModal
          bridge={bridge}
          entries={[{ wallet: walletA, mode: 'viewOnly' }]}
          counterpartyName=""
          onConfirm={onConfirm}
        />
      </FakeProviders>
    )
    expect(
      rendered.queryByText(lstrings.wallet_share_confirm_warning_body_view_only)
    ).not.toBeNull()

    const reset = jest.fn()
    const slide = async (): Promise<void> => {
      await act(async () => {
        await rendered
          .UNSAFE_getByType(SafeSlider)
          .props.onSlidingComplete(reset)
      })
    }
    await slide()
    expect(showError).toHaveBeenCalledWith(error)
    expect(reset).toHaveBeenCalledTimes(1)
    expect(bridge.resolve).not.toHaveBeenCalled()

    await slide()
    expect(bridge.resolve).toHaveBeenCalledWith(true)
    rendered.unmount()
  })

  it('confirm modal cannot be cancelled while the share runs', async () => {
    jest.spyOn(AirshipInstance, 'showError').mockReturnValue(undefined)
    const bridge: any = { ...fakeAirshipBridge, resolve: jest.fn() }
    let fail = (_error: Error): void => {}
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareConfirmModal
          bridge={bridge}
          entries={[{ wallet: walletA, mode: 'spend' }]}
          counterpartyName="Bob"
          onConfirm={async () => {
            await new Promise<void>((resolve, reject) => {
              fail = reject
            })
          }}
        />
      </FakeProviders>
    )
    const cancel = (): void => {
      fireEvent.press(rendered.getByText(lstrings.string_cancel_cap))
      // Also by swiping the sheet away, or with the Android back button:
      act(() => {
        rendered.UNSAFE_getByType(EdgeModal).props.onCancel()
      })
    }

    let sharing: Promise<void> | undefined
    act(() => {
      sharing = rendered
        .UNSAFE_getByType(SafeSlider)
        .props.onSlidingComplete(() => {})
    })
    cancel()
    expect(bridge.resolve).not.toHaveBeenCalled()

    // It works again once the share has failed:
    await act(async () => {
      fail(new Error('Offline'))
      await sharing
    })
    fireEvent.press(rendered.getByText(lstrings.string_cancel_cap))
    expect(bridge.resolve).toHaveBeenCalledTimes(1)
    expect(bridge.resolve).toHaveBeenCalledWith(undefined)
    rendered.unmount()
  })

  it('confirm modal says nothing once a logout took it away', async () => {
    const showError = jest
      .spyOn(AirshipInstance, 'showError')
      .mockReturnValue(undefined)
    const clears: Array<() => void> = []
    const bridge: any = {
      ...fakeAirshipBridge,
      resolve: jest.fn(),
      on: (name: string, callback: () => void) => {
        if (name === 'clear') clears.push(callback)
        return () => {}
      }
    }
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareConfirmModal
          bridge={bridge}
          entries={[{ wallet: walletA, mode: 'spend' }]}
          counterpartyName="Bob"
          onConfirm={async () => {
            for (const clear of clears) clear()
            throw new Error('The account was logged out')
          }}
        />
      </FakeProviders>
    )
    await act(async () => {
      await rendered
        .UNSAFE_getByType(SafeSlider)
        .props.onSlidingComplete(() => {})
    })
    expect(bridge.resolve).toHaveBeenCalledWith(undefined)
    expect(bridge.resolve).not.toHaveBeenCalledWith(true)
    expect(showError).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('names the other party, or uses other words', () => {
    const getText = (
      props: React.ComponentProps<typeof SharePartyText>
    ): string => {
      const rendered = render(
        <FakeProviders>
          <Text testID="text">
            <SharePartyText {...props} />
          </Text>
        </FakeProviders>
      )
      const out: string[] = []
      const visit = (node: unknown): void => {
        if (typeof node === 'string') out.push(node)
        else (node as { children?: unknown[] }).children?.forEach(visit)
      }
      visit(rendered.toJSON())
      rendered.unmount()
      return out.join('|')
    }
    expect(getText({ template: 'To %1$s now', name: 'Bob' })).toBe(
      'To |Bob| now'
    )
    expect(
      getText({ template: 'To %1$s', name: '', fallbackTemplate: 'Share' })
    ).toBe('Share')
    expect(getText({ template: 'To %1$s', name: '' })).toContain(
      lstrings.wallet_share_unnamed_party
    )
    // Text from the other device cannot pass for a placeholder:
    expect(
      getText({
        template: 'Share %2$s with %1$s',
        name: 'Bob %2$s',
        item: '"a%1$s$&"'
      })
    ).toBe('Share "a%1$s$&" with |Bob %2$s')
  })

  it('token rows keep the tokens they opened with', async () => {
    const wallet = makeLiveWallet('live', {
      currencyConfig: makeFakeCurrencyConfig(
        btcCurrencyInfo,
        Object.fromEntries(
          Array.from({ length: 8 }, (_, i) => [
            `token-${i}`,
            {
              currencyCode: `T${i}`,
              displayName: `Token ${i}`,
              denominations: [{ multiplier: '1', name: `T${i}` }],
              networkLocation: {}
            }
          ])
        )
      ),
      enabledTokenIds: ['token-0', 'token-1', 'gone']
    })
    const rendered = render(
      <FakeProviders>
        <WalletShareTokenRows wallet={wallet} />
      </FakeProviders>
    )
    await wallet.update('enabledTokenIds', ['token-0', 'token-1', 'token-2'])
    expect(rendered.queryByText('Token 1')).not.toBeNull()
    expect(rendered.queryByText('Token 2')).toBeNull()
    rendered.unmount()

    // Past five rows, the rest are a count:
    wallet.enabledTokenIds = Object.keys(wallet.currencyConfig.allTokens)
    const long = render(
      <FakeProviders>
        <WalletShareTokenRows wallet={wallet} />
      </FakeProviders>
    )
    expect(long.queryByText('Token 4')).not.toBeNull()
    expect(long.queryByText('Token 5')).toBeNull()
    expect(long.queryByText('+3 more')).not.toBeNull()
    long.unmount()
  })

  it('shared pill appears when a share completes, and opens the history', async () => {
    const show = jest.spyOn(Airship, 'show').mockResolvedValue(undefined)
    const wallet = makeLiveWallet('live', {
      sharingState: { sharedWith: [], sharedFrom: [] }
    })
    const rendered = render(
      <FakeProviders>
        <WalletSharedPill wallet={wallet} />
      </FakeProviders>
    )
    expect(rendered.queryByTestId('walletSharedPill')).toBeNull()

    const sharingState = {
      sharedWith: [
        {
          name: 'Bob',
          shareType: 'spend',
          sharingDate: '2026-09-01T10:00:00.000Z'
        }
      ],
      sharedFrom: []
    }
    await wallet.update('sharingState', sharingState)
    const pill = rendered.getByTestId('walletSharedPill')
    let node: typeof pill | null = pill
    while (node != null && node.props.entering == null) node = node.parent
    expect(node?.props.entering.constructor.name).toBe('FadeIn')

    fireEvent.press(pill)
    const [[renderModal]]: any = show.mock.calls
    expect(renderModal(fakeAirshipBridge).props.sharingState).toBe(sharingState)
    rendered.unmount()
  })
})

describe('WalletShareSelectModal list', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    infoServerData.rollup = undefined
  })

  interface SelectOptions {
    account?: EdgeAccount
    walletType?: string
  }

  const makeItems = (from: number, to: number): any[] =>
    Array.from({ length: to - from }, (_, i) =>
      makeTestWalletListItem(
        makeWallet(`wallet-${from + i}`, `Wallet number ${from + i}`)
      )
    )

  const renderSelect = (
    items: any[],
    { account = makeFakeAccount(), walletType }: SelectOptions = {}
  ): {
    rendered: Rendered
    resolve: jest.Mock
    getIds: () => string[]
    setItems: (items: any[]) => Promise<void>
    search: (text: string) => void
  } => {
    const resolve = jest.fn()
    const state: FakeState = { sortedWalletList: items as any }
    const rendered = render(
      <FakeProviders initialState={state}>
        <DispatchHook />
        <WalletShareSelectModal
          bridge={{ ...fakeAirshipBridge, resolve }}
          account={account}
          counterpartyName="Bob"
          walletType={walletType}
        />
      </FakeProviders>
    )
    return {
      rendered,
      resolve,
      getIds: () =>
        rendered
          .UNSAFE_getByType(FlatList)
          .props.data.map((item: { key: string }) => item.key),
      setItems: async items => {
        await act(async () => {
          dispatchHook({
            type: 'UPDATE_SORTED_WALLET_LIST',
            data: items
          })
        })
      },
      search: text => {
        act(() => {
          rendered.UNSAFE_getByType(SimpleTextInput).props.onChangeText(text)
        })
      }
    }
  }

  const getListHeight = (rendered: Rendered): number | undefined => {
    const [view] = rendered
      .UNSAFE_getByType(AnimatedHeight)
      .findAll(node => typeof node.type === 'string')
    const { jestAnimatedStyle, style } = view.props
    const flat = StyleSheet.flatten([style, jestAnimatedStyle?.value])
    // The keyboard must be able to shrink it:
    expect(flat.flexShrink).toBe(1)
    return flat.height
  }

  const reportContentHeight = (rendered: Rendered, height: number): void => {
    act(() => {
      rendered.UNSAFE_getByType(FlatList).props.onContentSizeChange(300, height)
    })
  }

  it('lists a wallet once, without its tokens, and only once it loads', () => {
    const wallet = makeWallet('wallet-t', 'With a token')
    const { rendered, getIds } = renderSelect([
      makeTestWalletListItem(wallet, testTetherToken),
      makeTestWalletListItem(wallet),
      { type: 'loading', key: 'wallet-l', walletId: 'wallet-l' }
    ])
    expect(getIds()).toEqual(['wallet-t'])
    expect(rendered.UNSAFE_getByType(FlatList).props.data[0].tokenId).toBeNull()
    rendered.unmount()
  })

  it('does not draw its rows again for a letter that changes none', async () => {
    const { rendered, search } = renderSelect(makeItems(0, 5))
    await passTime(20)
    const { props } = rendered.UNSAFE_getByType(FlatList)
    search('number')
    await passTime(400)
    expect(rendered.UNSAFE_getByType(FlatList).props).toBe(props)

    // The start of a fade changes none either:
    search('number 4')
    await passTime(40)
    expect(rendered.UNSAFE_getByType(FlatList).props).toBe(props)
    await passTime(400)
    expect(rendered.UNSAFE_getByType(FlatList).props.data).toHaveLength(1)
    rendered.unmount()
  })

  it('stops growing at the height of the screen', async () => {
    const { rendered } = renderSelect(makeItems(0, 150))
    reportContentHeight(rendered, SCREEN_HEIGHT + 100)
    await passTime(20)
    expect(getListHeight(rendered)).toBe(SCREEN_HEIGHT)
    // The next rows start no animation:
    const { props } = rendered.UNSAFE_getByType(AnimatedHeight)
    reportContentHeight(rendered, 9000)
    expect(rendered.UNSAFE_getByType(AnimatedHeight).props).toBe(props)
    rendered.unmount()
  })

  it('answers with the selected wallets in list order', async () => {
    const { rendered, resolve, search } = renderSelect(makeItems(0, 5))
    const press = async (index: number): Promise<void> => {
      fireEvent.press(
        rendered.getByTestId(`walletShareSelectRow_Wallet number ${index}_BTC`)
      )
      await passTime(40)
    }
    for (const index of [3, 1, 2, 2]) await press(index)
    search('number 4')
    await passTime(400)
    fireEvent.press(rendered.getByText(lstrings.string_next_capitalized))
    await passTime(100)
    expect(
      (resolve.mock.calls[0][0] as any[]).map(wallet => wallet.id)
    ).toEqual(['wallet-1', 'wallet-3'])
    fireEvent.press(rendered.getByTestId('modal-close-button'))
    expect(resolve).toHaveBeenLastCalledWith(undefined)
    rendered.unmount()
  })

  it('searches 150 wallets behind one fade, at the same height', async () => {
    const { rendered, getIds, search } = renderSelect(makeItems(0, 150))
    reportContentHeight(rendered, 9000)
    await passTime(20)
    expect(getListHeight(rendered)).toBe(SCREEN_HEIGHT)

    search('number 14')
    expect(getIds().length).toBe(150)
    expect(await countFades(rendered, 500)).toBe(1)
    // Number 14, 114, and 140 through 149:
    expect(getIds().length).toBe(12)
    reportContentHeight(rendered, 660)
    await passTime(400)
    expect(getListHeight(rendered)).toBe(SCREEN_HEIGHT)
    rendered.unmount()
  })

  it('does not move its rows when the wallet list is sorted again', async () => {
    const items = makeItems(0, 5)
    const { rendered, getIds, setItems } = renderSelect(items)
    const before = getIds()
    await setItems([...items].reverse())
    expect(await countFades(rendered, 400)).toBe(0)
    expect(getIds()).toEqual(before)
    rendered.unmount()
  })

  it('adds a wallet that loads late at the end, and grows', async () => {
    const items = makeItems(0, 2)
    const { rendered, getIds, setItems } = renderSelect(items)
    reportContentHeight(rendered, 120)
    await passTime(20)
    expect(getListHeight(rendered)).toBe(120)

    await setItems([...makeItems(2, 3), ...items])
    expect(await countFades(rendered, 500)).toBe(1)
    expect(getIds()).toEqual(['wallet-0', 'wallet-1', 'wallet-2'])
    reportContentHeight(rendered, 180)
    await passTime(140)
    expect(getListHeight(rendered)).toBeGreaterThan(120)
    expect(getListHeight(rendered)).toBeLessThan(180)
    await passTime(300)
    expect(getListHeight(rendered)).toBe(180)
    rendered.unmount()
  })

  it('follows a wallet that the core replaced', async () => {
    const [first, second] = makeItems(0, 2)
    const { rendered, getIds, resolve, setItems } = renderSelect([
      first,
      second
    ])
    const [replaced] = makeItems(0, 1)
    await setItems([second, replaced])
    await passTime(500)
    expect(getIds()).toEqual(['wallet-0', 'wallet-1'])
    const row = rendered.UNSAFE_getByType(FlatList).props.data[0]
    expect(row.wallet).toBe(replaced.wallet)

    fireEvent.press(rendered.getByText('Wallet number 0'))
    fireEvent.press(rendered.getByText(lstrings.string_next_capitalized))
    expect(resolve.mock.calls[0]).toEqual([[replaced.wallet]])
    rendered.unmount()
  })

  it('grows from nothing when it opens empty', async () => {
    const { rendered, getIds, setItems } = renderSelect([])
    await passTime(20)
    expect(getListHeight(rendered)).toBe(0)
    await setItems(makeItems(0, 1))
    await passTime(400)
    expect(getIds()).toEqual(['wallet-0'])
    reportContentHeight(rendered, 60)
    await passTime(140)
    expect(getListHeight(rendered)).toBeGreaterThan(0)
    expect(getListHeight(rendered)).toBeLessThan(60)
    await passTime(300)
    expect(getListHeight(rendered)).toBe(60)
    rendered.unmount()
  })

  it('lists every wallet, and creates none, without a type', () => {
    const { rendered, getIds } = renderSelect([
      makeTestWalletListItem(walletA),
      makeTestWalletListItem(ethWallet)
    ])
    expect(getIds()).toEqual(['wallet-a', 'eth-a'])
    expect(rendered.queryByText(/^Create a new/)).toBeNull()
    rendered.unmount()
  })

  describe('for one currency', () => {
    const CREATE = 'Create a new Ethereum wallet'
    const EMPTY = 'You have no Ethereum wallets to share.'
    const ethItem = makeTestWalletListItem(ethWallet)
    const newWallet = makeEthWallet('eth-new', 'My Ether')
    const newItem = makeTestWalletListItem(newWallet)
    const lateItem = makeTestWalletListItem(makeEthWallet('eth-late', 'Late'))

    /** An account whose new wallet is ready when the test says so. */
    const makeCreator = (): {
      account: EdgeAccount
      createCurrencyWallet: jest.Mock<EdgeAccount['createCurrencyWallet']>
      finish: (error?: Error) => Promise<void>
    } => {
      let settle = (_error?: Error): void => {}
      const createCurrencyWallet = jest.fn<EdgeAccount['createCurrencyWallet']>(
        async () =>
          await new Promise((resolve, reject) => {
            settle = error => {
              if (error == null) resolve(newWallet)
              else reject(error)
            }
          })
      )
      const account = makeFakeAccount([{ id: 'eth-a', type: ETH }], {
        currencyWallets: { 'eth-a': makeEthWallet('eth-a', 'My Ether') },
        createCurrencyWallet
      })
      return {
        account,
        createCurrencyWallet,
        finish: async error => {
          await act(async () => {
            settle(error)
          })
        }
      }
    }

    /** Keeps what the spinner covers, without drawing it. */
    const mockSpinner = (): jest.SpiedFunction<typeof Airship.show> =>
      jest.spyOn(Airship, 'show').mockImplementation(
        async renderModal =>
          await (
            renderModal(fakeAirshipBridge) as React.ReactElement<{
              activity: Promise<never>
            }>
          ).props.activity
      )

    const pressCreate = async (rendered: Rendered): Promise<void> => {
      fireEvent.press(rendered.getByText(CREATE))
      await passTime(40)
    }
    const pressNext = async (rendered: Rendered): Promise<void> => {
      fireEvent.press(rendered.getByText(lstrings.string_next_capitalized))
      await passTime(40)
    }
    const getList = (rendered: Rendered): ReactTestInstance =>
      rendered.UNSAFE_getByType(FlatList)

    it('lists only its wallets, and a row to create one', async () => {
      const { rendered, getIds, setItems } = renderSelect(
        [makeTestWalletListItem(walletA), ethItem],
        { account: makeCreator().account, walletType: ETH }
      )
      expect(getIds()).toEqual(['eth-a', 'create'])
      expect(rendered.queryByText(CREATE)).not.toBeNull()
      expect(rendered.queryByText(EMPTY)).toBeNull()

      // Nor does one that loads later:
      await setItems([ethItem, makeTestWalletListItem(walletB)])
      expect(await countFades(rendered, 400)).toBe(0)
      expect(getIds()).toEqual(['eth-a', 'create'])
      rendered.unmount()
    })

    it('keeps the row to create one during a search', async () => {
      const { rendered, getIds, search } = renderSelect([ethItem, lateItem], {
        account: makeCreator().account,
        walletType: ETH
      })
      const before = getList(rendered).instance
      search(' ')
      expect(await countFades(rendered, 400)).toBe(0)
      expect(getList(rendered).instance).toBe(before)

      search('late')
      expect(await countFades(rendered, 400)).toBe(1)
      expect(getIds()).toEqual(['eth-late', 'create'])
      expect(getList(rendered).instance).not.toBe(before)
      rendered.unmount()
    })

    it('has no row to create what a sheet cannot create', () => {
      const check = (walletType: string, pluginId: string): void => {
        const currencyInfo = { ...ethCurrencyInfo, pluginId, walletType }
        const account = makeFakeAccount([{ id: 'one', type: walletType }], {
          currencyConfig: { [pluginId]: makeFakeCurrencyConfig(currencyInfo) }
        })
        const item = makeTestWalletListItem(
          makeWallet('one', 'One', { currencyInfo })
        )
        const { rendered, getIds } = renderSelect([item], {
          account,
          walletType
        })
        expect(getIds()).toEqual(['one'])
        rendered.unmount()
      }
      // This one has keys only:
      check('wallet:bitcoinsv', 'bitcoinsv')

      // The info server can turn one off:
      infoServerData.rollup = noEthereum as InfoRollup
      check(ETH, 'ethereum')
      infoServerData.rollup = undefined

      // This one needs an activation:
      jest.replaceProperty(SPECIAL_CURRENCY_INFO, 'ethereum', {
        ...SPECIAL_CURRENCY_INFO.ethereum,
        isAccountActivationRequired: true
      })
      check(ETH, 'ethereum')
    })

    it('says so when there is nothing to share', async () => {
      infoServerData.rollup = noEthereum as InfoRollup
      const { rendered, resolve, setItems } = renderSelect(
        [makeTestWalletListItem(walletA)],
        {
          // This one is archived:
          account: makeFakeAccount([{ id: 'eth-a', type: ETH }], {
            activeWalletIds: []
          }),
          walletType: ETH
        }
      )
      const expectEmpty = (): void => {
        expect(rendered.queryByText(EMPTY)).not.toBeNull()
        expect(rendered.UNSAFE_queryByType(SimpleTextInput)).toBeNull()
        expect(rendered.UNSAFE_queryByType(FlatList)).toBeNull()
        expect(
          rendered.queryByText(lstrings.string_next_capitalized)
        ).toBeNull()
      }
      expectEmpty()
      // It never changes while the sheet is open:
      await setItems([ethItem])
      expectEmpty()

      fireEvent.press(rendered.getByText(lstrings.string_ok))
      await passTime(40)
      expect(resolve.mock.calls).toEqual([[undefined]])
      rendered.unmount()
    })

    it('waits for a wallet that is still loading', async () => {
      infoServerData.rollup = noEthereum as InfoRollup
      const { rendered, getIds, setItems } = renderSelect([], {
        account: makeFakeAccount([{ id: 'eth-a', type: ETH }]),
        walletType: ETH
      })
      expect(rendered.queryByText(EMPTY)).toBeNull()
      expect(rendered.UNSAFE_queryByType(SimpleTextInput)).not.toBeNull()
      await setItems([ethItem])
      await passTime(400)
      expect(getIds()).toEqual(['eth-a'])
      rendered.unmount()
    })

    it('adds a new wallet, chosen, once the spinner is gone', async () => {
      const show = mockSpinner()
      const { account, createCurrencyWallet, finish } = makeCreator()
      const { rendered, resolve, getIds, search, setItems } = renderSelect(
        [ethItem, lateItem],
        { account, walletType: ETH }
      )
      search('late')
      await passTime(400)
      expect(getIds()).toEqual(['eth-late', 'create'])

      await pressCreate(rendered)
      // This clears the search, and a second tap does nothing:
      expect(rendered.UNSAFE_getByType(SimpleTextInput).props.value).toBe('')
      await passTime(400)
      await pressCreate(rendered)
      expect(getIds()).toEqual(['eth-a', 'eth-late', 'create'])
      expect(show).toHaveBeenCalledTimes(1)
      expect(createCurrencyWallet.mock.calls).toEqual([
        [
          ETH,
          {
            fiatCurrencyCode: 'iso:USD',
            keyOptions: {},
            name: 'My Ether 2',
            walletType: ETH
          }
        ]
      ])

      // The app knows the wallet before the call returns:
      const before = getList(rendered).instance
      await setItems([newItem, ethItem, lateItem])
      expect(await countFades(rendered, 200)).toBe(0)
      await finish()
      await passTime(fadeOutTime - 40)
      expect(getIds()).toEqual(['eth-a', 'eth-late', 'create'])

      expect(await countFades(rendered, 100)).toBe(0)
      measureCreated(rendered)
      expect(getIds()).toEqual(['eth-a', 'eth-late', 'eth-new', 'create'])
      expect(getList(rendered).instance).toBe(before)
      // Only the new row stretches in:
      const names = rendered.getAllByText('My Ether')
      expect(names.map(getRowHeight)).toEqual([undefined, 0])

      await pressNext(rendered)
      expect(resolve.mock.calls).toEqual([[[newWallet]]])
      rendered.unmount()
    })

    it('puts a wallet that loaded meanwhile before the new one', async () => {
      mockSpinner()
      const { account, finish } = makeCreator()
      const { rendered, getIds, setItems } = renderSelect([ethItem], {
        account,
        walletType: ETH
      })
      const list = getList(rendered)
      const before = list.instance
      const scroll = jest
        .spyOn(list.instance, 'scrollToOffset')
        .mockImplementation(() => {})
      const measure = (contentHeight: number): void => {
        act(() => {
          const { onLayout } = getList(rendered).props
          onLayout({ nativeEvent: { layout: { height: 120 } } })
        })
        reportContentHeight(rendered, contentHeight)
      }
      measure(300)

      await pressCreate(rendered)
      await setItems([newItem, ethItem, lateItem])
      await finish()
      expect(getIds()).toEqual(['eth-a', 'create'])
      expect(await countFades(rendered, fadeOutTime + 400)).toBe(1)
      expect(getIds()).toEqual(['eth-a', 'eth-late', 'eth-new', 'create'])
      expect(getList(rendered).instance).toBe(before)
      measure(420)
      await passTime(120)
      expect(scroll.mock.calls).toEqual([[{ offset: 300, animated: true }]])
      rendered.unmount()
    })

    it('follows a wallet that the core replaced, new ones last', async () => {
      mockSpinner()
      const { account, finish } = makeCreator()
      const { rendered, resolve, getIds, setItems } = renderSelect([ethItem], {
        account,
        walletType: ETH
      })
      const getWallets = (): unknown[] =>
        getList(rendered).props.data.map(
          (item: { wallet?: EdgeCurrencyWallet }) => item.wallet
        )

      // While the new one is being created:
      await pressCreate(rendered)
      const ethWallet2 = makeEthWallet('eth-a', 'My Ether')
      const ethItem2 = makeTestWalletListItem(ethWallet2)
      await setItems([newItem, ethItem2])
      await passTime(400)
      expect(getWallets()).toHaveLength(2)
      expect(getWallets()[0]).toBe(ethWallet2)
      await finish()
      await passTime(fadeOutTime + 40)
      measureCreated(rendered)
      await passTime(400)
      expect(getWallets()[1]).toBe(newWallet)

      // Then the new one itself:
      const newWallet2 = makeEthWallet('eth-new', 'My Ether')
      const newItem2 = makeTestWalletListItem(newWallet2)
      await setItems([newItem2, ethItem2, lateItem])
      await passTime(400)
      expect(getIds()).toEqual(['eth-a', 'eth-late', 'eth-new', 'create'])
      expect(getWallets()[2]).toBe(newWallet2)

      await pressNext(rendered)
      expect(resolve.mock.calls[0][0]).toHaveLength(1)
      expect((resolve.mock.calls[0][0] as unknown[])[0]).toBe(newWallet2)
      rendered.unmount()
    })

    it('says and adds nothing once a logout has closed it', async () => {
      const showError = jest
        .spyOn(AirshipInstance, 'showError')
        .mockReturnValue(undefined)
      for (const error of [
        undefined,
        new Error('The account was logged out')
      ]) {
        mockSpinner()
        const { account, finish } = makeCreator()
        const { rendered, resolve, getIds } = renderSelect([ethItem], {
          account,
          walletType: ETH
        })
        await pressCreate(rendered)
        // The sheet treats a logout as a cancel:
        fireEvent.press(rendered.getByTestId('modal-close-button'))
        await finish(error)
        await passTime(fadeOutTime + 400)
        expect(getIds()).toEqual(['eth-a', 'create'])
        expect(resolve.mock.calls).toEqual([[undefined]])
        rendered.unmount()
      }
      expect(showError).not.toHaveBeenCalled()
    })

    it('creates nothing once it has answered', async () => {
      const show = mockSpinner()
      for (const close of [
        pressNext,
        async (rendered: Rendered) => {
          fireEvent.press(rendered.getByTestId('modal-close-button'))
        }
      ]) {
        const { account, createCurrencyWallet } = makeCreator()
        const { rendered, resolve } = renderSelect([ethItem], {
          account,
          walletType: ETH
        })
        fireEvent.press(rendered.getByText('My Ether'))
        await passTime(40)
        await close(rendered)
        // The row is still there while the sheet slides away:
        await pressCreate(rendered)
        expect(resolve).toHaveBeenCalledTimes(1)
        expect(createCurrencyWallet).not.toHaveBeenCalled()
        rendered.unmount()
      }
      expect(show).not.toHaveBeenCalled()
    })

    it('chooses nothing if it cannot create a wallet', async () => {
      mockSpinner()
      const error = new Error('Offline')
      const showError = jest
        .spyOn(AirshipInstance, 'showError')
        .mockReturnValue(undefined)
      const { account, finish } = makeCreator()
      const { rendered, resolve, getIds, setItems } = renderSelect([ethItem], {
        account,
        walletType: ETH
      })
      await pressCreate(rendered)
      await setItems([ethItem, lateItem])
      expect(getIds()).toEqual(['eth-a', 'create'])
      await finish(error)
      expect(showError.mock.calls).toEqual([[error]])
      await pressNext(rendered)
      expect(resolve).not.toHaveBeenCalled()

      // It adds the wallets that load again:
      await passTime(400)
      expect(getIds()).toEqual(['eth-a', 'eth-late', 'create'])
      rendered.unmount()
    })
  })
})

/** Gives a test the store that `FakeProviders` makes. */
let dispatchHook: (action: any) => void = () => {}
const DispatchHook: React.FC = () => {
  dispatchHook = useDispatch() as any
  return null
}
