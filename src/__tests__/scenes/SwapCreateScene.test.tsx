import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import {
  act,
  fireEvent,
  render,
  type RenderResult
} from '@testing-library/react-native'
import { asDate, asObject, asOptional, asString, asUnknown } from 'cleaners'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyWallet,
  type EdgeTokenId,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld,
  PendingFundsError
} from 'edge-core-js'
import * as React from 'react'
import { TextInput } from 'react-native'
import { sprintf } from 'sprintf-js'

import type { SwapConfirmationParams } from '../../components/scenes/SwapConfirmationScene'
import {
  type SwapCreateParams,
  SwapCreateScene
} from '../../components/scenes/SwapCreateScene'
import type { SwapProcessingParams } from '../../components/scenes/SwapProcessingScene'
import { Airship, showToast } from '../../components/services/AirshipInstance'
import { SwapInput } from '../../components/themed/SwapInput'
import { ButtonBox } from '../../components/themed/ThemedButtons'
import { lstrings } from '../../locales/strings'
import type { EdgeAsset } from '../../types/types'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import {
  fakeNavigation,
  fakeSwapTabSceneProps
} from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'
import { asHoudiniChains } from '../../util/houdiniChains'
import { getStealthProviderName } from '../../util/stealthSwap'
import type { SwapErrorDisplayInfo } from '../../util/swapErrorDisplay'

jest.mock('../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../components/services/AirshipInstance'),
  showToast: jest.fn()
}))

jest.useRealTimers()

let context: EdgeContext | undefined
let account: EdgeAccount | undefined

/** The Stealth toggle's info line, naming the provider the way the scene does. */
const stealthInfo = (): string => {
  if (account == null) throw new Error('No account')
  return sprintf(lstrings.stealth_info_1s, getStealthProviderName(account))
}
let btcWallet: EdgeCurrencyWallet | undefined
let ethWallet: EdgeCurrencyWallet | undefined

const asUserDump = asObject({
  loginKey: asString,
  data: asObject({
    username: asString,
    lastLogin: asOptional(asDate),
    loginId: asString,
    loginKey: asString,
    repos: asObject(asObject(asUnknown)),
    server: asUnknown
  })
})

beforeAll(async () => {
  const dump = asUserDump(fakeUser)
  addEdgeCorePlugins({
    bitcoin: makeFakePlugin(btcCurrencyInfo),
    ethereum: makeFakePlugin(ethCurrencyInfo)
  })
  lockEdgeCorePlugins()

  const world = await makeFakeEdgeWorld([dump.data], {})
  context = await world.makeEdgeContext({
    apiKey: '',
    appId: '',
    plugins: { bitcoin: true, ethereum: true }
  })
  account = await context.loginWithKey('bob', dump.loginKey)
  const btcInfo = account.getFirstWalletInfo('wallet:bitcoin')
  const ethInfo = account.getFirstWalletInfo('wallet:ethereum')
  if (btcInfo == null || ethInfo == null) {
    throw new Error('Unable to get wallet infos')
  }
  btcWallet = await account.waitForCurrencyWallet(btcInfo.id)
  ethWallet = await account.waitForCurrencyWallet(ethInfo.id)
})

afterAll(async () => {
  await context?.close()
})

const mockSetStealthSwapEnabled = jest.fn()
jest.mock('../../actions/SettingsActions', () => ({
  ...jest.requireActual<object>('../../actions/SettingsActions'),
  setStealthSwapEnabled: (...args: unknown[]) => {
    mockSetStealthSwapEnabled(...args)
    return async () => {}
  }
}))

// Houdini's served list, without which the scene hides the toggle:
const houdiniChains = asHoudiniChains({
  bitcoin: {
    memoNeeded: false,
    addressValidation: '^bc1[a-z0-9]{39}$',
    coin: { hasSelfPrivate: true },
    tokens: {}
  },
  ethereum: {
    memoNeeded: false,
    addressValidation: '^0x[0-9A-Fa-f]{40}$',
    coin: { hasSelfPrivate: true },
    tokens: {}
  }
})

/** A root state with Houdini's served list loaded. */
const servedState: FakeState = {
  ...fakeRootState,
  ui: { ...fakeRootState.ui, houdiniChains }
}

/** A root state whose account saved `stealthSwapEnabled`. */
const savedState = (stealthSwapEnabled: boolean): FakeState => ({
  ...servedState,
  core: { account },
  ui: {
    ...servedState.ui,
    settings: { ...fakeRootState.ui?.settings, stealthSwapEnabled }
  }
})

describe('SwapCreateScene', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('should render with loading props', () => {
    const rootState: FakeState = servedState

    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SwapCreateScene {...fakeSwapTabSceneProps('swapCreate', {})} />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('asks for an ordinary swap after the Stealth terms are declined', async () => {
    if (btcWallet == null || ethWallet == null) throw new Error('No wallets')
    mockSetStealthSwapEnabled.mockReset()
    const rootState: FakeState = { ...servedState, core: { account } }
    const navigate = jest
      .spyOn(fakeNavigation, 'navigate')
      .mockImplementation(() => undefined)
    const replace = jest
      .spyOn(fakeNavigation, 'replace')
      .mockImplementation(() => undefined)

    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SwapCreateScene
          {...fakeSwapTabSceneProps('swapCreate', {
            fromWalletId: btcWallet.id,
            fromTokenId: null,
            toWalletId: ethWallet.id,
            toTokenId: null
          })}
        />
      </FakeProviders>
    )

    // The scene's last quote request, as handed to the processing scene:
    const lastProcessingParams = (): SwapProcessingParams => {
      // The spy types its calls after navigate's last overload, an options
      // object, while the scene calls the (name, params) overload:
      const calls = navigate.mock.calls as unknown as Array<[string, unknown]>
      const processingCalls = calls.filter(call => call[0] === 'swapProcessing')
      return processingCalls[
        processingCalls.length - 1
      ][1] as SwapProcessingParams
    }

    fireEvent.press(rendered.getByText(lstrings.stealth_swap_toggle))
    fireEvent.press(rendered.getByText(lstrings.string_max_cap))
    const stealthParams = lastProcessingParams()
    expect(stealthParams.swapRequest.privacy).toBe('required')

    // The quotes arrive, and the confirmation scene's terms decline calls back.
    // The create scene only forwards the quotes, so none are needed:
    await act(async () => {
      stealthParams.onDone([])
    })
    const confirmationCall = replace.mock.calls.find(
      call => call[0] === 'swapConfirmation'
    )
    const confirmationParams = confirmationCall?.[1] as SwapConfirmationParams
    await act(async () => {
      confirmationParams.onStealthTermsDeclined?.()
    })

    fireEvent.press(rendered.getByText(lstrings.string_max_cap))
    const nextParams = lastProcessingParams()
    expect(nextParams).not.toBe(stealthParams)
    expect(nextParams.swapRequest.privacy).toBeUndefined()
    expect(nextParams.swapRequestOptions.forceEnabled).toBeUndefined()
    // Only the tap saves. The decline turns the toggle off for this visit:
    expect(mockSetStealthSwapEnabled).toHaveBeenCalledTimes(1)
    expect(mockSetStealthSwapEnabled.mock.calls[0][1]).toBe(true)
    rendered.unmount()
  })

  it('offers the Stealth Swap toggle before any wallet is picked', () => {
    const rootState: FakeState = servedState

    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SwapCreateScene {...fakeSwapTabSceneProps('swapCreate', {})} />
      </FakeProviders>
    )

    expect(rendered.getByText(lstrings.stealth_swap_toggle)).toBeTruthy()
    expect(rendered.queryByText(stealthInfo(), { exact: false })).toBeNull()
    rendered.unmount()
  })

  it('hides the Stealth Swap toggle until Houdini serves its list', () => {
    const rendered = render(
      <FakeProviders initialState={{ ...fakeRootState }}>
        <SwapCreateScene
          {...fakeSwapTabSceneProps('swapCreate', { stealth: true })}
        />
      </FakeProviders>
    )

    // A stealth param or saved choice cannot arm a swap Houdini cannot route:
    expect(rendered.queryByText(lstrings.stealth_swap_toggle)).toBeNull()
    expect(rendered.queryByText(stealthInfo(), { exact: false })).toBeNull()
    rendered.unmount()
  })

  it('turns Stealth Swap on from the stealth param', () => {
    const rootState: FakeState = { ...servedState, core: { account } }
    const sceneProps = fakeSwapTabSceneProps('swapCreate', { stealth: true })
    const setParams = jest.spyOn(sceneProps.navigation, 'setParams')

    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SwapCreateScene {...sceneProps} />
      </FakeProviders>
    )

    expect(rendered.getByText(stealthInfo(), { exact: false })).toBeTruthy()
    // The param is consumed, so later param merges cannot re-apply it:
    expect(setParams).toHaveBeenCalledWith({ stealth: undefined })
    rendered.unmount()
    // The fake navigation is shared by every test in the file:
    setParams.mockRestore()
  })

  describe('"to" quote fallback', () => {
    /** Renders the scene, enters a "to" amount, and presses Next. */
    const requestToQuote = async (
      nativeAmount: string,
      rootState: FakeState = { ...servedState, core: { account } },
      fiatAmount: string = '100'
    ): Promise<{
      lastParams: () => SwapProcessingParams
      params: SwapProcessingParams
      replace: jest.SpiedFunction<typeof fakeNavigation.replace>
      rendered: RenderResult
    }> => {
      if (btcWallet == null || ethWallet == null) throw new Error('No wallets')
      const navigate = jest
        .spyOn(fakeNavigation, 'navigate')
        .mockImplementation(() => undefined)
      const replace = jest
        .spyOn(fakeNavigation, 'replace')
        .mockImplementation(() => undefined)
      const rendered = render(
        <FakeProviders initialState={rootState}>
          <SwapCreateScene
            {...fakeSwapTabSceneProps('swapCreate', {
              fromWalletId: btcWallet.id,
              fromTokenId: null,
              toWalletId: ethWallet.id,
              toTokenId: null
            })}
          />
        </FakeProviders>
      )
      const toInput = rendered
        .UNSAFE_getAllByType(SwapInput)
        .find(node => node.props.walletPillTestID === 'swapToWalletPill')
      if (toInput == null) throw new Error('No to input')

      act(() => {
        toInput.props.onAmountChanged({
          exchangeAmount: '1',
          fiatAmount,
          nativeAmount,
          fieldChanged: 'crypto'
        })
      })
      fireEvent.press(
        rendered.getAllByText(lstrings.string_next_capitalized)[0]
      )

      const lastParams = (): SwapProcessingParams => {
        const calls = navigate.mock.calls as unknown as Array<[string, unknown]>
        const processingCalls = calls.filter(
          call => call[0] === 'swapProcessing'
        )
        return processingCalls[
          processingCalls.length - 1
        ][1] as SwapProcessingParams
      }
      return { lastParams, params: lastParams(), rendered, replace }
    }

    /** A root state pricing BTC at $100,000 unless told, and ETH at $4,000. */
    const pricedState = (btcRate: number = 100000): FakeState => {
      const rate = (current: number): object => ({
        'iso:EUR': {
          current,
          yesterday: 0,
          expiration: 0,
          yesterdayTimestamp: 0
        }
      })
      return {
        ...servedState,
        core: { account },
        exchangeRates: {
          ...fakeRootState.exchangeRates,
          crypto: {
            bitcoin: { '': rate(btcRate) },
            ethereum: { '': rate(4000) }
          }
        } as unknown as FakeState['exchangeRates']
      }
    }

    it('offers a "from" request of the same value', async () => {
      const { params, rendered } = await requestToQuote(
        '1000000000000000000',
        pricedState()
      )

      expect(params.swapRequest.quoteFor).toBe('to')
      expect(params.toQuoteFallback?.swapRequest).toEqual({
        ...params.swapRequest,
        quoteFor: 'from',
        nativeAmount: '4000000'
      })
      rendered.unmount()
    })

    it('rounds the switched send amount like a typed fiat amount', async () => {
      const { params, rendered } = await requestToQuote(
        '333333333333333333',
        pricedState(3000),
        '1333.33'
      )
      // The exact amount would be 44444444, a digit past what matters at $3,000:
      expect(params.toQuoteFallback?.swapRequest.nativeAmount).toBe('44444440')

      act(() => {
        params.toQuoteFallback?.onSwitch()
      })

      // The card shows exactly the amount the request carries:
      expect(rendered.getByText('0.4444444 BTC')).toBeTruthy()
      rendered.unmount()
    })

    it('offers no fallback without a rate on both sides', async () => {
      const state = pricedState()
      const { params, rendered } = await requestToQuote('1000000000000000000', {
        ...state,
        exchangeRates: {
          ...state.exchangeRates,
          crypto: { ethereum: state.exchangeRates?.crypto?.ethereum }
        } as unknown as FakeState['exchangeRates']
      })

      expect(params.toQuoteFallback).toBeUndefined()
      rendered.unmount()
    })

    it('moves the amount to the send side and confirms the new request', async () => {
      const { lastParams, params, rendered, replace } = await requestToQuote(
        '1000000000000000000',
        pricedState()
      )

      await act(async () => {
        params.toQuoteFallback?.onSwitch()
      })
      await act(async () => {
        params.onDone([])
      })

      const confirmationCall = replace.mock.calls.find(
        call => call[0] === 'swapConfirmation'
      )
      const confirmationParams = confirmationCall?.[1] as SwapConfirmationParams
      expect(confirmationParams.swapRequest.quoteFor).toBe('from')
      expect(confirmationParams.swapRequest.nativeAmount).toBe('4000000')

      // The scene now holds the send amount the toast promised, so pressing Next
      // again asks for that amount directly:
      fireEvent.press(
        rendered.getAllByText(lstrings.string_next_capitalized)[0]
      )
      const nextParams = lastParams()
      expect(nextParams.swapRequest.quoteFor).toBe('from')
      expect(nextParams.swapRequest.nativeAmount).toBe('4000000')
      expect(nextParams.toQuoteFallback).toBeUndefined()
      rendered.unmount()
    })
  })

  describe('wallet change with an amount entered', () => {
    type SwapCard = ReturnType<RenderResult['UNSAFE_getByType']>

    const initialParams = (): SwapCreateParams => ({
      fromWalletId: btcWallet?.id,
      fromTokenId: null,
      toWalletId: ethWallet?.id,
      toTokenId: null
    })

    const usdcTokenId = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const crypto = fakeRootState.exchangeRates?.crypto
    const ratedState = {
      ...servedState,
      exchangeRates: {
        ...fakeRootState.exchangeRates,
        crypto: {
          ...crypto,
          ethereum: {
            ...crypto?.ethereum,
            [usdcTokenId]: {
              'iso:EUR': {
                current: 0.8,
                yesterday: 0,
                expiration: 0,
                yesterdayTimestamp: 0
              }
            }
          }
        }
      }
    } as unknown as FakeState

    // The navigator re-renders the scene with the params `setParams` merges, so
    // a picked wallet reaches the amount cards on the render after the pick:
    const StatefulScene: React.FC = () => {
      const [params, setParams] = React.useState(initialParams)
      React.useEffect(() => {
        jest
          .spyOn(fakeNavigation, 'setParams')
          .mockImplementation((changes: any) => {
            setParams(params => ({ ...params, ...changes }))
          })
      }, [])
      return (
        <SwapCreateScene {...fakeSwapTabSceneProps('swapCreate', params)} />
      )
    }

    const renderStateful = (state: FakeState = ratedState): RenderResult =>
      render(
        <FakeProviders initialState={{ ...state, core: { account } }}>
          <StatefulScene />
        </FakeProviders>
      )

    const getCard = (
      rendered: RenderResult,
      walletPillTestID: string
    ): SwapCard => {
      const card = rendered
        .UNSAFE_getAllByType(SwapInput)
        .find(node => node.props.walletPillTestID === walletPillTestID)
      if (card == null) throw new Error(`No ${walletPillTestID} card`)
      return card
    }

    const typeAmount = async (
      card: SwapCard,
      amount: string
    ): Promise<void> => {
      // Either text box edits the card's primary field, which starts as fiat:
      await act(async () => {
        fireEvent.changeText(card.findAllByType(TextInput)[0], amount)
      })
    }

    const pickWallet = async (
      card: SwapCard,
      wallet: EdgeCurrencyWallet,
      tokenId: EdgeTokenId = null
    ): Promise<void> => {
      jest.spyOn(Airship, 'show').mockImplementationOnce(async () => ({
        type: 'wallet',
        walletId: wallet.id,
        tokenId
      }))
      await act(async () => {
        await card.props.onSelectWallet()
      })
    }

    /** Another scene opens this one with a pair, as a Trade button does. */
    const openWithParams = async (params: SwapCreateParams): Promise<void> => {
      await act(async () => {
        fakeNavigation.setParams(params)
      })
    }

    /** Presses Next and returns the request it sends. */
    const requestQuote = (
      rendered: RenderResult
    ): SwapProcessingParams['swapRequest'] => {
      const navigate = jest
        .spyOn(fakeNavigation, 'navigate')
        .mockImplementation(() => undefined)
      fireEvent.press(
        rendered.getAllByText(lstrings.string_next_capitalized)[0]
      )
      const calls = navigate.mock.calls as unknown as Array<[string, unknown]>
      const call = calls.find(call => call[0] === 'swapProcessing')
      if (call == null) throw new Error('No quote request')
      return (call[1] as SwapProcessingParams).swapRequest
    }

    it('converts a typed send amount at the new wallet rate', async () => {
      if (btcWallet == null || ethWallet == null) throw new Error('No wallets')
      const rendered = renderStateful()
      const fromCard = (): SwapCard => getCard(rendered, 'swapFromWalletPill')

      await typeAmount(fromCard(), '10')
      expect(rendered.getByText('0.00054624 BTC')).toBeTruthy()

      await pickWallet(fromCard(), ethWallet)
      expect(rendered.getByText('0.0075908 ETH')).toBeTruthy()

      // Another token in the same wallet:
      await pickWallet(fromCard(), ethWallet, usdcTokenId)
      expect(rendered.getByText('12.5 USDC')).toBeTruthy()

      await pickWallet(fromCard(), btcWallet)
      expect(rendered.getByText('0.00054624 BTC')).toBeTruthy()
      rendered.unmount()
    })

    it('quotes a typed receive amount at the new wallet rate', async () => {
      if (btcWallet == null) throw new Error('No wallet')
      const rendered = renderStateful()
      const toCard = (): SwapCard => getCard(rendered, 'swapToWalletPill')

      await typeAmount(toCard(), '10')
      expect(rendered.getByText('0.0075908 ETH')).toBeTruthy()

      await pickWallet(toCard(), btcWallet)
      expect(rendered.getByText('0.00054624 BTC')).toBeTruthy()

      // The request carries the converted amount too, not just the card:
      expect(requestQuote(rendered)).toMatchObject({
        nativeAmount: '54624',
        quoteFor: 'to',
        toWallet: btcWallet
      })
      rendered.unmount()
    })

    it('converts a typed amount when another scene changes the pair', async () => {
      if (btcWallet == null || ethWallet == null) throw new Error('No wallets')
      const rendered = renderStateful()

      await typeAmount(getCard(rendered, 'swapFromWalletPill'), '10')
      expect(rendered.getByText('0.00054624 BTC')).toBeTruthy()

      await openWithParams({
        fromWalletId: ethWallet.id,
        fromTokenId: null,
        toWalletId: btcWallet.id,
        toTokenId: null
      })
      expect(rendered.getByText('0.0075908 ETH')).toBeTruthy()
      expect(requestQuote(rendered)).toMatchObject({
        fromWallet: ethWallet,
        nativeAmount: '7590800000000000',
        quoteFor: 'from'
      })
      rendered.unmount()
    })

    it('converts a typed amount for another token in the same wallet', async () => {
      if (ethWallet == null) throw new Error('No wallet')
      const rendered = renderStateful()
      const toCard = (): SwapCard => getCard(rendered, 'swapToWalletPill')

      await typeAmount(toCard(), '10')
      expect(rendered.getByText('0.0075908 ETH')).toBeTruthy()

      await pickWallet(toCard(), ethWallet, usdcTokenId)
      expect(rendered.getByText('12.5 USDC')).toBeTruthy()
      expect(requestQuote(rendered)).toMatchObject({
        nativeAmount: '12500000',
        quoteFor: 'to',
        toTokenId: usdcTokenId
      })
      rendered.unmount()
    })

    it('keeps the typed amount when the other side changes', async () => {
      if (ethWallet == null) throw new Error('No wallet')
      const rendered = renderStateful()

      await typeAmount(getCard(rendered, 'swapFromWalletPill'), '10')
      await pickWallet(
        getCard(rendered, 'swapToWalletPill'),
        ethWallet,
        usdcTokenId
      )

      expect(rendered.getByText('0.00054624 BTC')).toBeTruthy()
      expect(requestQuote(rendered)).toMatchObject({
        nativeAmount: '54624',
        quoteFor: 'from',
        toTokenId: usdcTokenId
      })
      rendered.unmount()
    })

    it('drops a not-spendable error once the user edits the swap', async () => {
      if (btcWallet == null || ethWallet == null) throw new Error('No wallets')
      const newFromWallet = ethWallet
      const rendered = renderStateful()
      const fromCard = (): SwapCard => getCard(rendered, 'swapFromWalletPill')
      const notSpendable = lstrings.send_funds_not_spendable_error_message
      const edits: Array<() => Promise<void>> = [
        async () => {
          await typeAmount(fromCard(), '10')
        },
        async () => {
          await pickWallet(fromCard(), newFromWallet)
        }
      ]

      for (const edit of edits) {
        await openWithParams({
          ...initialParams(),
          errorDisplayInfo: {
            title: lstrings.exchange_generic_error_title,
            message: notSpendable,
            error: new PendingFundsError('')
          }
        })
        expect(rendered.getByText(notSpendable)).toBeTruthy()
        await edit()
        expect(rendered.queryByText(notSpendable)).toBeNull()
      }
      rendered.unmount()
    })

    it('moves the typed amount across when the pair flips', async () => {
      if (btcWallet == null || ethWallet == null) throw new Error('No wallets')
      const rendered = renderStateful()

      await typeAmount(getCard(rendered, 'swapFromWalletPill'), '10')
      act(() => {
        // The scene's flip button sits between the two cards' own:
        rendered.UNSAFE_getAllByType(ButtonBox)[1].props.onPress()
      })
      // The scene moves the amounts in a timeout, once the new pair renders:
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0))
      })

      expect(rendered.getByText('0.00054624 BTC')).toBeTruthy()
      expect(requestQuote(rendered)).toMatchObject({
        fromWallet: ethWallet,
        nativeAmount: '54624',
        quoteFor: 'to',
        toWallet: btcWallet
      })
      rendered.unmount()
    })

    it('drops the typed amount with the wallet it was for', async () => {
      if (btcWallet == null || ethWallet == null) throw new Error('No wallets')
      const rendered = renderStateful()

      await typeAmount(getCard(rendered, 'swapFromWalletPill'), '10')
      await openWithParams({
        fromWalletId: undefined,
        fromTokenId: undefined,
        toWalletId: ethWallet.id,
        toTokenId: null
      })
      await openWithParams({ fromWalletId: btcWallet.id, fromTokenId: null })

      // The new card is empty, so there is nothing to quote:
      expect(rendered.queryByText('0.00054624 BTC')).toBeNull()
      expect(rendered.queryByText(lstrings.string_next_capitalized)).toBeNull()
      rendered.unmount()
    })

    it('quotes whole native units of a coin amount typed for another asset', async () => {
      if (btcWallet == null || ethWallet == null) throw new Error('No wallets')
      // A card whose coin has no rate opens on its coin field:
      const rendered = renderStateful({
        ...servedState,
        exchangeRates: {
          ...fakeRootState.exchangeRates,
          crypto: { bitcoin: crypto?.bitcoin }
        } as unknown as FakeState['exchangeRates']
      })
      const toCard = (): SwapCard => getCard(rendered, 'swapToWalletPill')

      // More decimals than BTC has:
      await typeAmount(toCard(), '0.000220001234')
      await pickWallet(toCard(), btcWallet)

      expect(requestQuote(rendered)).toMatchObject({
        nativeAmount: '22000',
        quoteFor: 'to',
        toWallet: btcWallet
      })
      rendered.unmount()
    })
  })

  describe('saved Stealth Swap choice', () => {
    beforeEach(() => {
      mockSetStealthSwapEnabled.mockReset()
    })

    const infoShown = (rendered: ReturnType<typeof render>): boolean =>
      rendered.queryByText(stealthInfo(), { exact: false }) != null

    it('starts from the saved choice', () => {
      const on = render(
        <FakeProviders initialState={savedState(true)}>
          <SwapCreateScene {...fakeSwapTabSceneProps('swapCreate', {})} />
        </FakeProviders>
      )
      expect(infoShown(on)).toBe(true)
      on.unmount()

      const off = render(
        <FakeProviders initialState={savedState(false)}>
          <SwapCreateScene {...fakeSwapTabSceneProps('swapCreate', {})} />
        </FakeProviders>
      )
      expect(infoShown(off)).toBe(false)
      off.unmount()
    })

    it('lets the stealth param override the saved choice without saving it', () => {
      const rendered = render(
        <FakeProviders initialState={savedState(true)}>
          <SwapCreateScene
            {...fakeSwapTabSceneProps('swapCreate', { stealth: false })}
          />
        </FakeProviders>
      )

      expect(infoShown(rendered)).toBe(false)
      expect(mockSetStealthSwapEnabled).not.toHaveBeenCalled()
      rendered.unmount()
    })

    it('saves the choice a tap makes', () => {
      const rendered = render(
        <FakeProviders initialState={savedState(false)}>
          <SwapCreateScene {...fakeSwapTabSceneProps('swapCreate', {})} />
        </FakeProviders>
      )

      fireEvent.press(rendered.getByText(lstrings.stealth_swap_toggle))
      expect(infoShown(rendered)).toBe(true)
      expect(mockSetStealthSwapEnabled).toHaveBeenCalledTimes(1)
      expect(mockSetStealthSwapEnabled.mock.calls[0][1]).toBe(true)
      rendered.unmount()
    })

    it('drops the param override when the user leaves the swap tab', () => {
      // A tab navigator that has moved to another tab, with its blur handler
      // captured so the test can fire it:
      let leaveTab: () => void = () => {}
      const sceneProps = fakeSwapTabSceneProps('swapCreate', { stealth: true })
      const getParent = jest
        .spyOn(sceneProps.navigation, 'getParent')
        .mockReturnValue({
          addListener: (event: string, callback: () => void) => {
            leaveTab = callback
            return () => {}
          },
          getState: () => ({ index: 0, routes: [{ name: 'walletsTab' }] })
        })

      const rendered = render(
        <FakeProviders initialState={savedState(false)}>
          <SwapCreateScene {...sceneProps} />
        </FakeProviders>
      )
      expect(infoShown(rendered)).toBe(true)

      act(() => {
        leaveTab()
      })
      expect(infoShown(rendered)).toBe(false)
      expect(mockSetStealthSwapEnabled).not.toHaveBeenCalled()
      rendered.unmount()
      // The fake navigation is shared by every test in the file:
      getParent.mockRestore()
    })

    it('applies a stealth param that arrives after the tab mounted', () => {
      // The swap tab stays mounted, so a link reaches it as new params on a
      // scene that already rendered with none:
      const sceneProps = fakeSwapTabSceneProps('swapCreate', {})
      const setParams = jest.spyOn(sceneProps.navigation, 'setParams')

      const rendered = render(
        <FakeProviders initialState={savedState(false)}>
          <SwapCreateScene {...sceneProps} />
        </FakeProviders>
      )
      expect(infoShown(rendered)).toBe(false)

      rendered.rerender(
        <FakeProviders initialState={savedState(false)}>
          <SwapCreateScene
            {...fakeSwapTabSceneProps('swapCreate', { stealth: true })}
          />
        </FakeProviders>
      )
      expect(infoShown(rendered)).toBe(true)
      expect(setParams).toHaveBeenCalledWith({ stealth: undefined })
      expect(mockSetStealthSwapEnabled).not.toHaveBeenCalled()
      rendered.unmount()
      setParams.mockRestore()
    })
  })
})

describe('SwapCreateScene Stealth Swap bans', () => {
  const btcConfig = makeFakeCurrencyConfig(btcCurrencyInfo)
  const ethConfig = makeFakeCurrencyConfig(ethCurrencyInfo)
  // A chain Houdini's served list leaves out:
  const ltcConfig = makeFakeCurrencyConfig({
    ...btcCurrencyInfo,
    currencyCode: 'LTC',
    displayName: 'Litecoin',
    pluginId: 'litecoin',
    walletType: 'wallet:litecoin'
  })
  // A chain that cannot spend until its sync completes:
  const zecConfig = makeFakeCurrencyConfig({
    ...btcCurrencyInfo,
    currencyCode: 'ZEC',
    displayName: 'Zcash',
    pluginId: 'zcash',
    walletType: 'wallet:zcash'
  })
  let zecSyncRatio = 0.5
  const makeWallet = (
    id: string,
    currencyConfig: typeof btcConfig
  ): EdgeCurrencyWallet =>
    ({
      get syncStatus() {
        return { totalRatio: zecSyncRatio }
      },
      balanceMap: new Map([[null, '100000000']]),
      balances: { [currencyConfig.currencyInfo.currencyCode]: '100000000' },
      currencyConfig,
      currencyInfo: currencyConfig.currencyInfo,
      enabledTokenIds: [],
      fiatCurrencyCode: 'iso:USD',
      id,
      name: id,
      type: currencyConfig.currencyInfo.walletType,
      watch: () => () => {}
    } as unknown as EdgeCurrencyWallet)

  interface RenderedSwap {
    navigate: ReturnType<typeof jest.spyOn>
    /** Whether the scene's own Next button shows. */
    nextShown: () => boolean
    pickPair: (fromWalletId: string, toWalletId: string) => void
    /** The assets a wallet picker offers, or `undefined` for every asset. */
    pickerAssets: (side: 'from' | 'to') => Promise<EdgeAsset[] | undefined>
    /** Asks for the quote from the sending card's keyboard. */
    pressKeyboardNext: () => void
    pressMax: () => void
    /** The hint the sending card shows in place of an amount. */
    quoteHint: () => string | undefined
    reasonShown: (currencyCode: string) => boolean
    stealthArmed: () => boolean
    stealthDimmed: () => boolean
    syncCardShown: () => boolean
    toggleStealth: () => void
    typeSendAmount: (nativeAmount: string) => void
    unmount: () => void
  }

  const renderScene = (opts: {
    errorDisplayInfo?: SwapErrorDisplayInfo
    fromWalletId?: string
    houdiniBans?: {
      source: Array<{ pluginId: string }>
      destination: Array<{ pluginId: string }>
    }
    stealthSwapEnabled?: boolean
    toWalletId?: string
  }): RenderedSwap => {
    const {
      errorDisplayInfo,
      fromWalletId = 'btc',
      houdiniBans = { source: [], destination: [] },
      stealthSwapEnabled = false,
      toWalletId = 'eth'
    } = opts
    const rootState: FakeState = {
      ...fakeRootState,
      core: {
        account: {
          currencyConfig: {
            bitcoin: btcConfig,
            ethereum: ethConfig,
            litecoin: ltcConfig,
            zcash: zecConfig
          },
          currencyWallets: {
            btc: makeWallet('btc', btcConfig),
            eth: makeWallet('eth', ethConfig),
            ltc: makeWallet('ltc', ltcConfig),
            zec: makeWallet('zec', zecConfig)
          },
          swapConfig: {},
          watch: () => () => {}
        }
      },
      ui: {
        ...fakeRootState.ui,
        houdiniChains,
        exchangeInfo: {
          swap: {
            disableAssets: { source: [], destination: [] },
            disableAssetsByPlugin: { houdini: houdiniBans },
            disablePlugins: {}
          }
        },
        settings: { ...fakeRootState.ui?.settings, stealthSwapEnabled }
      }
    }
    const sceneElement = (
      fromWalletId: string,
      toWalletId: string
    ): React.JSX.Element => (
      <FakeProviders initialState={rootState}>
        <SwapCreateScene
          {...fakeSwapTabSceneProps('swapCreate', {
            fromWalletId,
            toWalletId,
            errorDisplayInfo
          })}
        />
      </FakeProviders>
    )
    const navigate = jest.spyOn(fakeNavigation, 'navigate')
    const rendered = render(sceneElement(fromWalletId, toWalletId))
    const toggleProps = (): { disabled?: boolean } =>
      rendered.UNSAFE_getByProps({ label: lstrings.stealth_swap_toggle }).props
    const fromCardProps = (): React.ComponentProps<typeof SwapInput> => {
      const card = rendered
        .UNSAFE_getAllByType(SwapInput)
        .find(node => node.props.walletPillTestID === 'swapFromWalletPill')
      if (card == null) throw new Error('No sending card')
      return card.props as React.ComponentProps<typeof SwapInput>
    }
    return {
      navigate,
      nextShown: () =>
        rendered.queryAllByText(lstrings.string_next_capitalized).length > 0,
      pickPair: (fromWalletId, toWalletId) => {
        rendered.rerender(sceneElement(fromWalletId, toWalletId))
      },
      pickerAssets: async side => {
        let allowedAssets: EdgeAsset[] | undefined
        const show = jest
          .spyOn(Airship, 'show')
          .mockImplementationOnce(
            async (renderModal: (bridge: never) => React.ReactNode) => {
              const modal = renderModal(
                undefined as never
              ) as React.ReactElement<{ allowedAssets?: EdgeAsset[] }>
              allowedAssets = modal.props.allowedAssets
              return undefined
            }
          )
        const input = rendered
          .UNSAFE_getAllByType(SwapInput)
          .find(
            node =>
              node.props.walletPillTestID ===
              (side === 'from' ? 'swapFromWalletPill' : 'swapToWalletPill')
          )
        if (input == null) throw new Error(`No ${side} input`)
        await act(async () => {
          await input.props.onSelectWallet()
        })
        show.mockRestore()
        return allowedAssets
      },
      pressKeyboardNext: () => {
        act(() => {
          fromCardProps().onNext?.()
        })
      },
      quoteHint: () => fromCardProps().placeholders?.[1],
      typeSendAmount: nativeAmount => {
        act(() => {
          fromCardProps().onAmountChanged({
            exchangeAmount: '1',
            fiatAmount: '100',
            nativeAmount,
            fieldChanged: 'crypto'
          })
        })
      },
      pressMax: () => {
        fireEvent.press(rendered.getByText(lstrings.string_max_cap))
      },
      reasonShown: currencyCode =>
        rendered.queryByText(
          sprintf(lstrings.stealth_asset_unsupported_1s, currencyCode)
        ) != null,
      stealthArmed: () =>
        rendered.queryByText(stealthInfo(), { exact: false }) != null,
      stealthDimmed: () => toggleProps().disabled === true,
      syncCardShown: () =>
        rendered.queryByText(lstrings.wallet_sync_blocked_title) != null,
      toggleStealth: () => {
        fireEvent.press(rendered.getByText(lstrings.stealth_swap_toggle))
      },
      unmount: () => {
        rendered.unmount()
        navigate.mockRestore()
      }
    }
  }

  beforeEach(() => {
    jest.mocked(showToast).mockClear()
    mockSetStealthSwapEnabled.mockReset()
  })

  it('quotes a Houdini-banned source when Stealth Swap is off', () => {
    const scene = renderScene({
      houdiniBans: { source: [{ pluginId: 'bitcoin' }], destination: [] }
    })
    scene.pressMax()
    expect(showToast).not.toHaveBeenCalled()
    expect(scene.navigate).toHaveBeenCalledWith(
      'swapProcessing',
      expect.anything()
    )
    scene.unmount()
  })

  it('dims a saved Stealth Swap off on a Houdini-banned source', () => {
    const scene = renderScene({
      houdiniBans: { source: [{ pluginId: 'bitcoin' }], destination: [] },
      stealthSwapEnabled: true
    })
    expect(scene.stealthDimmed()).toBe(true)
    expect(scene.stealthArmed()).toBe(false)
    expect(scene.reasonShown('BTC')).toBe(true)

    // A tap explains the block, and neither arms nor saves:
    scene.toggleStealth()
    expect(showToast).toHaveBeenCalledWith(
      sprintf(lstrings.stealth_asset_unsupported_1s, 'BTC')
    )
    expect(scene.stealthArmed()).toBe(false)
    expect(mockSetStealthSwapEnabled).not.toHaveBeenCalled()

    // The pair quotes as an ordinary swap:
    scene.pressMax()
    // The spy types its calls after navigate's last overload, an options
    // object, while the scene calls the (name, params) overload:
    const calls = scene.navigate.mock.calls as unknown as Array<
      [string, unknown]
    >
    const processingCall = calls.find(call => call[0] === 'swapProcessing')
    const processingParams = processingCall?.[1] as SwapProcessingParams
    expect(processingParams.swapRequest.privacy).toBeUndefined()
    scene.unmount()
  })

  it('dims Stealth Swap on a Houdini-banned destination', () => {
    const scene = renderScene({
      houdiniBans: { source: [], destination: [{ pluginId: 'ethereum' }] }
    })
    expect(scene.stealthDimmed()).toBe(true)
    expect(scene.reasonShown('ETH')).toBe(true)
    scene.toggleStealth()
    expect(showToast).toHaveBeenCalledWith(
      sprintf(lstrings.stealth_asset_unsupported_1s, 'ETH')
    )
    expect(scene.stealthArmed()).toBe(false)
    expect(mockSetStealthSwapEnabled).not.toHaveBeenCalled()
    scene.unmount()
  })

  it('dims Stealth Swap on a side Houdini does not serve', () => {
    const scene = renderScene({ toWalletId: 'ltc' })
    expect(scene.stealthDimmed()).toBe(true)
    expect(scene.reasonShown('LTC')).toBe(true)
    scene.toggleStealth()
    expect(showToast).toHaveBeenCalledWith(
      sprintf(lstrings.stealth_asset_unsupported_1s, 'LTC')
    )
    expect(mockSetStealthSwapEnabled).not.toHaveBeenCalled()
    scene.unmount()
  })

  it('returns to the saved choice once the pair can route', () => {
    const scene = renderScene({ stealthSwapEnabled: true, toWalletId: 'ltc' })
    expect(scene.stealthArmed()).toBe(false)
    expect(scene.reasonShown('LTC')).toBe(true)

    scene.pickPair('btc', 'eth')
    expect(scene.stealthDimmed()).toBe(false)
    expect(scene.stealthArmed()).toBe(true)
    expect(scene.reasonShown('LTC')).toBe(false)
    expect(mockSetStealthSwapEnabled).not.toHaveBeenCalled()
    scene.unmount()
  })

  it('leaves out of each Stealth picker what Houdini is banned for there', async () => {
    const scene = renderScene({
      houdiniBans: { source: [{ pluginId: 'ethereum' }], destination: [] },
      stealthSwapEnabled: true
    })
    expect(scene.stealthArmed()).toBe(true)

    // ETH may still be received, but picking it to send would only turn
    // Stealth off, so the sending picker does not offer it:
    const fromAssets = await scene.pickerAssets('from')
    const toAssets = await scene.pickerAssets('to')
    expect(fromAssets).toContainEqual({ pluginId: 'bitcoin', tokenId: null })
    expect(fromAssets).not.toContainEqual({
      pluginId: 'ethereum',
      tokenId: null
    })
    expect(toAssets).toContainEqual({ pluginId: 'ethereum', tokenId: null })
    scene.unmount()
  })

  it('holds a quote while the source wallet syncs', () => {
    zecSyncRatio = 0.5
    const scene = renderScene({})
    scene.pickPair('zec', 'eth')
    expect(scene.syncCardShown()).toBe(true)

    scene.pressMax()
    expect(scene.navigate).not.toHaveBeenCalledWith(
      'swapProcessing',
      expect.anything()
    )

    // The same scene quotes once the sync completes:
    zecSyncRatio = 1
    scene.pickPair('btc', 'eth')
    scene.pickPair('zec', 'eth')
    expect(scene.syncCardShown()).toBe(false)
    scene.pressMax()
    expect(scene.navigate).toHaveBeenCalledWith(
      'swapProcessing',
      expect.anything()
    )
    scene.unmount()
  })

  it('drops a not-spendable error once the sync card replaces it', () => {
    const setParams = jest.spyOn(fakeNavigation, 'setParams')
    const errorDisplayInfo = {
      title: lstrings.exchange_generic_error_title,
      message: lstrings.send_funds_not_spendable_error_message,
      error: new PendingFundsError('')
    }
    const dropped = [{ errorDisplayInfo: undefined }]

    // A synced wallet that refused keeps the error on screen:
    zecSyncRatio = 1
    const scene = renderScene({ errorDisplayInfo, fromWalletId: 'zec' })
    expect(setParams.mock.calls).not.toContainEqual(dropped)

    zecSyncRatio = 0.5
    scene.pickPair('zec', 'eth')
    expect(scene.syncCardShown()).toBe(true)
    expect(setParams.mock.calls).toContainEqual(dropped)
    setParams.mockRestore()
    scene.unmount()
  })

  it('offers no Next while the source wallet syncs', () => {
    zecSyncRatio = 0.5
    const scene = renderScene({})
    scene.pickPair('zec', 'eth')
    scene.typeSendAmount('50000000')
    expect(scene.nextShown()).toBe(false)
    expect(scene.quoteHint()).toBe('')
    // The amount card's keyboard can still ask for the quote:
    scene.pressKeyboardNext()
    expect(scene.navigate).not.toHaveBeenCalledWith(
      'swapProcessing',
      expect.anything()
    )

    // The typed amount quotes once the sync completes:
    zecSyncRatio = 1
    scene.pickPair('zec', 'eth')
    expect(scene.nextShown()).toBe(true)
    expect(scene.quoteHint()).toBe(lstrings.string_tap_next_for_quote)
    scene.pressKeyboardNext()
    expect(scene.navigate).toHaveBeenCalledWith(
      'swapProcessing',
      expect.anything()
    )
    scene.unmount()
  })

  it('quotes to a receiving wallet that is still syncing', () => {
    zecSyncRatio = 0.5
    const scene = renderScene({})
    scene.pickPair('btc', 'zec')
    scene.typeSendAmount('50000000')
    expect(scene.syncCardShown()).toBe(false)
    expect(scene.nextShown()).toBe(true)
    scene.pressKeyboardNext()
    expect(scene.navigate).toHaveBeenCalledWith(
      'swapProcessing',
      expect.anything()
    )
    scene.unmount()
  })

  it('quotes a syncing wallet on a chain without the sync hold', () => {
    zecSyncRatio = 0.5
    const scene = renderScene({})
    expect(scene.syncCardShown()).toBe(false)
    scene.pressMax()
    expect(scene.navigate).toHaveBeenCalledWith(
      'swapProcessing',
      expect.anything()
    )
    scene.unmount()
  })
})
