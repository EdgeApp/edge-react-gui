import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type { EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'
import { Dimensions, FlatList, StyleSheet, Switch, Text } from 'react-native'
import { ScrollView } from 'react-native-gesture-handler'

import { AnimatedHeight } from '../../components/common/AnimatedHeight'
import { WalletSharedPill } from '../../components/common/WalletSharedPill'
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
import { lstrings } from '../../locales/strings'
import { useDispatch } from '../../types/reactRedux'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { countFades, passTime } from '../../util/fake/fakeFades'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import {
  makeTestWallet,
  makeTestWalletListItem,
  testTetherToken
} from '../../util/fake/fakeSearchTestData'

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

    // It slides away now, and explains nothing over what comes next:
    toggle(2, false)
    expect(show).toHaveBeenCalledTimes(1)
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

  it('confirm modal shares nothing once it has closed', async () => {
    for (const close of ['cancel', 'logout']) {
      const clears: Array<() => void> = []
      const bridge: any = {
        ...fakeAirshipBridge,
        resolve: jest.fn(),
        on: (name: string, callback: () => void) => {
          if (name === 'clear') clears.push(callback)
          return () => {}
        }
      }
      const onConfirm = jest.fn(async () => {})
      const rendered = render(
        <FakeProviders initialState={fakeState}>
          <WalletShareConfirmModal
            bridge={bridge}
            entries={[{ wallet: walletA, mode: 'spend' }]}
            counterpartyName="Bob"
            onConfirm={onConfirm}
          />
        </FakeProviders>
      )
      act(() => {
        if (close === 'logout') for (const clear of clears) clear()
        else rendered.UNSAFE_getByType(EdgeModal).props.onCancel()
      })
      // The sheet slides away, and the finger finishes the slide meanwhile:
      await act(async () => {
        await rendered
          .UNSAFE_getByType(SafeSlider)
          .props.onSlidingComplete(() => {})
      })
      expect(onConfirm).not.toHaveBeenCalled()
      expect(bridge.resolve).toHaveBeenCalledWith(undefined)
      expect(bridge.resolve).not.toHaveBeenCalledWith(true)
      rendered.unmount()
    }
  })

  it('confirm modal shares once, even if slid again as it leaves', async () => {
    const bridge: any = { ...fakeAirshipBridge, resolve: jest.fn() }
    const onConfirm = jest.fn(async () => {})
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <WalletShareConfirmModal
          bridge={bridge}
          entries={[{ wallet: walletA, mode: 'spend' }]}
          counterpartyName="Bob"
          onConfirm={onConfirm}
        />
      </FakeProviders>
    )
    for (let i = 0; i < 2; ++i) {
      await act(async () => {
        await rendered
          .UNSAFE_getByType(SafeSlider)
          .props.onSlidingComplete(() => {})
      })
    }
    expect(onConfirm).toHaveBeenCalledTimes(1)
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
  const makeItems = (from: number, to: number): any[] =>
    Array.from({ length: to - from }, (_, i) =>
      makeTestWalletListItem(
        makeWallet(`wallet-${from + i}`, `Wallet number ${from + i}`)
      )
    )

  const renderSelect = (
    items: any[]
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
          counterpartyName="Bob"
        />
      </FakeProviders>
    )
    return {
      rendered,
      resolve,
      getIds: () =>
        rendered
          .UNSAFE_getByType(FlatList)
          .props.data.map((item: any) => item.wallet.id),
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
})

/** Gives a test the store that `FakeProviders` makes. */
let dispatchHook: (action: any) => void = () => {}
const DispatchHook: React.FC = () => {
  dispatchHook = useDispatch() as any
  return null
}
