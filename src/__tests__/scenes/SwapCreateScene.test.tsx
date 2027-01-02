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
  lockEdgeCorePlugins,
  makeFakeEdgeWorld
} from 'edge-core-js'
import * as React from 'react'
import { sprintf } from 'sprintf-js'

import type { SwapConfirmationParams } from '../../components/scenes/SwapConfirmationScene'
import { SwapCreateScene } from '../../components/scenes/SwapCreateScene'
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
  const viewOnlyWatchers = new Set<() => void>()
  let canLtcSign = false
  const makeWallet = (
    id: string,
    currencyConfig: typeof btcConfig
  ): EdgeCurrencyWallet =>
    ({
      balanceMap: new Map([[null, '100000000']]),
      balances: { [currencyConfig.currencyInfo.currencyCode]: '100000000' },
      // The Litecoin wallet is view-only:
      get canSign() {
        return id !== 'ltc' || canLtcSign
      },
      currencyConfig,
      currencyInfo: currencyConfig.currencyInfo,
      enabledTokenIds: [],
      fiatCurrencyCode: 'iso:USD',
      id,
      name: id,
      type: currencyConfig.currencyInfo.walletType,
      watch: (name: string, callback: () => void) => {
        if (id === 'ltc' && name === 'canSign') viewOnlyWatchers.add(callback)
        return () => viewOnlyWatchers.delete(callback)
      }
    } as unknown as EdgeCurrencyWallet)

  interface PickerLimits {
    /** The assets it offers, or `undefined` for every asset. */
    allowedAssets?: EdgeAsset[]
    excludeWalletIds?: string[]
  }

  interface RenderedSwap {
    navigate: ReturnType<typeof jest.spyOn>
    pickPair: (fromWalletId: string, toWalletId: string) => void
    /** What a wallet picker may list. */
    pickerLimits: (side: 'from' | 'to') => Promise<PickerLimits>
    pressFlip: () => void
    /** The owner of the view-only wallet shares it again with spending. */
    shareSpending: () => void
    enterAmount: () => void
    pressNext: () => void
    shows: (text: string) => boolean
    pressMax: () => void
    reasonShown: (currencyCode: string) => boolean
    stealthArmed: () => boolean
    stealthDimmed: () => boolean
    toggleStealth: () => void
    unmount: () => void
  }

  const renderScene = (opts: {
    houdiniBans?: {
      source: Array<{ pluginId: string }>
      destination: Array<{ pluginId: string }>
    }
    fromWalletId?: string
    stealthSwapEnabled?: boolean
    toWalletId?: string
  }): RenderedSwap => {
    const {
      houdiniBans = { source: [], destination: [] },
      fromWalletId = 'btc',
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
            litecoin: ltcConfig
          },
          currencyWallets: {
            btc: makeWallet('btc', btcConfig),
            eth: makeWallet('eth', ethConfig),
            ltc: makeWallet('ltc', ltcConfig)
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
          {...fakeSwapTabSceneProps('swapCreate', { fromWalletId, toWalletId })}
        />
      </FakeProviders>
    )
    const navigate = jest.spyOn(fakeNavigation, 'navigate')
    const rendered = render(sceneElement(fromWalletId, toWalletId))
    const toggleProps = (): { disabled?: boolean } =>
      rendered.UNSAFE_getByProps({ label: lstrings.stealth_swap_toggle }).props
    return {
      navigate,
      pickPair: (fromWalletId, toWalletId) => {
        rendered.rerender(sceneElement(fromWalletId, toWalletId))
      },
      pickerLimits: async side => {
        let limits: PickerLimits = {}
        const show = jest
          .spyOn(Airship, 'show')
          .mockImplementationOnce(
            async (renderModal: (bridge: never) => React.ReactNode) => {
              const modal = renderModal(
                undefined as never
              ) as React.ReactElement<PickerLimits>
              limits = modal.props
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
        return limits
      },
      pressFlip: () => {
        act(() => {
          // The others flip the currencies inside each input:
          const [, flip] = rendered.UNSAFE_getAllByType(ButtonBox)
          flip.props.onPress()
        })
      },
      shareSpending: () => {
        act(() => {
          canLtcSign = true
          for (const callback of viewOnlyWatchers) callback()
        })
      },
      enterAmount: () => {
        act(() => {
          rendered.UNSAFE_getAllByType(SwapInput)[0].props.onAmountChanged({
            exchangeAmount: '0.1',
            fiatAmount: '100',
            nativeAmount: '10000000',
            fieldChanged: 'crypto'
          })
        })
      },
      pressNext: () => {
        // The button on the keyboard, which is there without the other one:
        act(() => {
          rendered.UNSAFE_getAllByType(SwapInput)[0].props.onNext()
        })
      },
      shows: text => rendered.queryByText(text) != null,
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
    canLtcSign = false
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

  it('offers a view-only wallet to receive a swap, and not to send one', async () => {
    const scene = renderScene({})
    expect((await scene.pickerLimits('from')).excludeWalletIds).toEqual(['ltc'])
    expect((await scene.pickerLimits('to')).excludeWalletIds).toBeUndefined()
    scene.unmount()
  })

  it('does not flip a view-only wallet into the source', () => {
    const setParams = jest.spyOn(fakeNavigation, 'setParams')
    const scene = renderScene({ toWalletId: 'ltc' })
    scene.pressFlip()
    expect(showToast).toHaveBeenCalledWith(lstrings.send_view_only_warning)
    expect(setParams).not.toHaveBeenCalled()

    scene.pickPair('ltc', 'btc')
    scene.pressFlip()
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(setParams).toHaveBeenCalledWith(
      expect.objectContaining({ fromWalletId: 'btc', toWalletId: 'ltc' })
    )
    scene.unmount()
    setParams.mockRestore()
  })

  it('does not swap from a view-only wallet it was opened with', () => {
    const scene = renderScene({ fromWalletId: 'ltc', toWalletId: 'btc' })
    scene.enterAmount()
    expect(scene.shows(lstrings.send_view_only_warning)).toBe(true)
    expect(scene.shows(lstrings.string_max_cap)).toBe(false)
    expect(scene.shows(lstrings.string_next_capitalized)).toBe(false)
    scene.pressNext()
    expect(scene.navigate).not.toHaveBeenCalled()

    // The owner shares it again, now with spending:
    scene.shareSpending()
    expect(scene.shows(lstrings.send_view_only_warning)).toBe(false)
    expect(scene.shows(lstrings.string_max_cap)).toBe(true)
    expect(scene.shows(lstrings.string_next_capitalized)).toBe(true)
    scene.pressNext()
    expect(scene.navigate).toHaveBeenCalledWith(
      'swapProcessing',
      expect.anything()
    )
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
    const { allowedAssets: fromAssets } = await scene.pickerLimits('from')
    const { allowedAssets: toAssets } = await scene.pickerLimits('to')
    expect(fromAssets).toContainEqual({ pluginId: 'bitcoin', tokenId: null })
    expect(fromAssets).not.toContainEqual({
      pluginId: 'ethereum',
      tokenId: null
    })
    expect(toAssets).toContainEqual({ pluginId: 'ethereum', tokenId: null })
    scene.unmount()
  })
})
