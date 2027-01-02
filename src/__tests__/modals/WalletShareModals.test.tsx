import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type { EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'
import { FlatList, StyleSheet, Switch, Text } from 'react-native'

import { AnimatedHeight } from '../../components/common/AnimatedHeight'
import { EdgeAnim } from '../../components/common/EdgeAnim'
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
import { SPECIAL_CURRENCY_INFO } from '../../constants/WalletAndCurrencyConstants'
import { lstrings } from '../../locales/strings'
import { useDispatch } from '../../types/reactRedux'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { countFades, passTime } from '../../util/fake/fakeFades'
import { measureCreated } from '../../util/fake/fakeMeasure'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { makeTestWalletListItem } from '../../util/fake/fakeSearchTestData'
import { infoServerData } from '../../util/network'

const unwatch = (): void => {}

function makeWallet(
  id: string,
  name: string,
  extra: Partial<EdgeCurrencyWallet> = {}
): EdgeCurrencyWallet {
  return {
    id,
    name,
    currencyInfo: btcCurrencyInfo,
    currencyConfig: makeFakeCurrencyConfig(btcCurrencyInfo),
    balanceMap: new Map([[null, '123456789']]),
    enabledTokenIds: [],
    canSign: true,
    watch: () => unwatch,
    on: () => unwatch,
    ...extra
  } as unknown as EdgeCurrencyWallet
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
  extra: object = {}
): any => ({
  username: 'bob',
  activeWalletIds: walletInfos.map(info => info.id),
  allKeys: walletInfos,
  currencyConfig: {
    bitcoin: makeFakeCurrencyConfig(btcCurrencyInfo),
    ethereum: makeFakeCurrencyConfig(ethCurrencyInfo)
  },
  currencyWallets: {},
  ...extra
})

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
    expect(text.indexOf('2026-09-01')).toBeLessThan(text.indexOf('2026-09-02'))
    expect(text).toContain('Carol')
    expect(text).toContain('Bob')
    expect(rendered.toJSON()).toMatchSnapshot()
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
    fireEvent.press(
      rendered.getByText(lstrings.wallet_share_chooser_share_title)
    )
    fireEvent.press(
      rendered.getByText(lstrings.wallet_share_chooser_receive_title)
    )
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
          { walletId: walletA.id, mode: 'spend' },
          { walletId: walletB.id, mode: 'viewOnly' },
          { walletId: moneroWallet.id, mode: 'spend' }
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
    const clears: Array<() => void> = []
    const bridge: any = {
      ...fakeAirshipBridge,
      resolve: jest.fn(),
      on: (name: string, callback: () => void) => {
        if (name === 'clear') clears.push(callback)
        return () => {}
      }
    }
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

    // A logout still takes it away:
    act(() => {
      for (const clear of clears) clear()
    })
    expect(bridge.resolve).toHaveBeenCalledTimes(1)
    expect(bridge.resolve).toHaveBeenCalledWith(undefined)
    bridge.resolve.mockClear()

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
      lstrings.wallet_share_history_anonymous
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
    account?: any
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
          .props.data.map((item: any) => item.wallet?.id ?? item.key),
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
    expect(getListHeight(rendered)).toBe(9000)

    search('number 14')
    expect(getIds().length).toBe(150)
    expect(await countFades(rendered, 500)).toBe(1)
    // Number 14, 114, and 140 through 149:
    expect(getIds().length).toBe(12)
    reportContentHeight(rendered, 660)
    await passTime(400)
    expect(getListHeight(rendered)).toBe(9000)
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
      account: any
      finish: (error?: Error) => Promise<void>
    } => {
      let settle = (_error?: Error): void => {}
      const account = makeFakeAccount([{ id: 'eth-a', type: ETH }], {
        currencyWallets: { 'eth-a': makeEthWallet('eth-a', 'My Ether') },
        createCurrencyWallet: jest.fn(
          async () =>
            await new Promise((resolve, reject) => {
              settle = error => {
                if (error == null) resolve(newWallet)
                else reject(error)
              }
            })
        )
      })
      return {
        account,
        finish: async error => {
          await act(async () => {
            settle(error)
          })
        }
      }
    }

    /** Keeps what the spinner covers, without drawing it. */
    const mockSpinner = (): jest.Mock =>
      jest
        .spyOn(Airship, 'show')
        .mockImplementation(
          async (renderModal: any) =>
            await renderModal(fakeAirshipBridge).props.activity
        ) as any

    const pressCreate = async (rendered: Rendered): Promise<void> => {
      fireEvent.press(rendered.getByText(CREATE))
      await passTime(40)
    }
    const pressNext = async (rendered: Rendered): Promise<void> => {
      fireEvent.press(rendered.getByText(lstrings.string_next_capitalized))
      await passTime(40)
    }
    const getList = (rendered: Rendered): any =>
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
        const account = makeFakeAccount([{ id: 'one', type: walletType }])
        const currencyInfo = { ...ethCurrencyInfo, pluginId, walletType }
        account.currencyConfig[pluginId] = makeFakeCurrencyConfig(currencyInfo)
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
      infoServerData.rollup = {
        assetOverrides: { disable: { ethereum: true } }
      } as any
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
      infoServerData.rollup = {
        assetOverrides: { disable: { ethereum: true } }
      } as any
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
      infoServerData.rollup = {
        assetOverrides: { disable: { ethereum: true } }
      } as any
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
      const { account, finish } = makeCreator()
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
      expect(account.createCurrencyWallet.mock.calls).toEqual([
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
      const entering = rendered
        .UNSAFE_getAllByType(EdgeAnim)
        .filter(({ props }) => props.enter?.type === 'stretchInY')
      expect(entering).toHaveLength(1)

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
      expect(scroll.mock.calls).toEqual([[{ offset: 300, animated: true }]])
      rendered.unmount()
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
