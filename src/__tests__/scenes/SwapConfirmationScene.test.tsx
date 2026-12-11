import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import { asDate, asObject, asOptional, asString, asUnknown } from 'cleaners'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyWallet,
  type EdgeSwapInfo,
  type EdgeSwapQuote,
  type EdgeTransaction,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld
} from 'edge-core-js'
import process from 'process'
import * as React from 'react'

import * as SwapVerifyTermsModal from '../../components/modals/SwapVerifyTermsModal'
import { CircleTimer } from '../../components/progress-indicators/CircleTimer'
import {
  pickBestQuote,
  pickBestQuoteWithPreference,
  SwapConfirmationScene
} from '../../components/scenes/SwapConfirmationScene'
import type { SwapProcessingParams } from '../../components/scenes/SwapProcessingScene'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { lstrings } from '../../locales/strings'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import {
  fakeNavigation,
  fakeSwapTabSceneProps
} from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'
import * as tracking from '../../util/tracking'

jest.useRealTimers()

// Whether the source wallet reads as still syncing on a chain that holds
// spends until its sync completes:
let mockSyncBlocked = false
const mockHooks = {
  useSyncBlockedSpend: (): boolean => mockSyncBlocked
}
jest.mock('../../hooks/useSyncBlockedSpend', () => ({
  useSyncBlockedSpend: () => mockHooks.useSyncBlockedSpend()
}))

const dummySwapInfo: EdgeSwapInfo = {
  pluginId: '',
  displayName: '',
  supportEmail: ''
}

let context: EdgeContext | undefined
let account: EdgeAccount | undefined

let btcWallet: EdgeCurrencyWallet | undefined
let ethWallet: EdgeCurrencyWallet | undefined

// For use later when we need tests that use EVM currencies
// let ethWallet: EdgeCurrencyWallet | undefined
// let avaxWallet: EdgeCurrencyWallet | undefined

const asFakeUser = asObject({
  username: asString,
  lastLogin: asOptional(asDate),
  loginId: asString,
  loginKey: asString,
  repos: asObject(asObject(asUnknown)),
  server: asUnknown
})

const asUserDump = asObject({
  loginKey: asString,
  data: asFakeUser
})

beforeAll(async () => {
  const dump = asUserDump(fakeUser)
  const loginKey = dump.loginKey
  const fakeUsers = [dump.data]

  const allPlugins = {
    bitcoin: makeFakePlugin(btcCurrencyInfo),
    ethereum: makeFakePlugin(ethCurrencyInfo)
  }

  addEdgeCorePlugins(allPlugins)
  lockEdgeCorePlugins()

  const world = await makeFakeEdgeWorld(fakeUsers, {})
  context = await world.makeEdgeContext({
    apiKey: '',
    appId: '',
    plugins: { bitcoin: true, ethereum: true }
  })
  account = await context.loginWithKey('bob', loginKey)
  const btcInfo = account.getFirstWalletInfo('wallet:bitcoin')
  const ethInfo = account.getFirstWalletInfo('wallet:ethereum')
  if (btcInfo == null || ethInfo == null) {
    console.error('Unable to get wallet infos')
    process.exit(-1)
  }
  btcWallet = await account.waitForCurrencyWallet(btcInfo.id)
  ethWallet = await account.waitForCurrencyWallet(ethInfo.id)
})

describe('SwapConfirmationScene', () => {
  it('should render with loading props', () => {
    if (btcWallet == null || ethWallet == null) return
    const rootState: FakeState = { ...fakeRootState, core: { account } }

    const fakeRequest: any = {
      fromWallet: btcWallet,
      toWallet: ethWallet
    }

    const quote: EdgeSwapQuote = {
      swapInfo: dummySwapInfo,
      request: fakeRequest,
      isEstimate: true,
      fromNativeAmount: '10000',
      toNativeAmount: '10000',
      networkFee: {
        currencyCode: 'BTC',
        nativeAmount: '1',
        tokenId: null
      },
      pluginId: 'bitcoin',
      approve: async () => {
        return {
          transaction: {
            blockHeight: 500000,
            currencyCode: 'BTC',
            date: 1524476980,
            deviceDescription: 'iphone12',
            isSend: false,
            memos: [],
            metadata: {
              name: 'Crazy Person',
              category: 'Income:Mo Money',
              notes: 'Hell yeah! Thanks for the fish <<&&>>',
              amountFiat: 12000.45
            },
            nativeAmount: '123000000',
            networkFee: '1000',
            networkFees: [],
            ourReceiveAddresses: ['receiveaddress1', 'receiveaddress2'],
            parentNetworkFee: '10002',
            signedTx: '298t983y4t983y4t93y4g98oeshfgi4t89w394t',
            tokenId: null,
            txid: 'txid1',
            walletId: ''
          }
        }
      },
      close: async () => {}
    }

    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SwapConfirmationScene
          {...fakeSwapTabSceneProps('swapConfirmation', {
            quotes: [quote],
            selectedQuote: quote,
            onApprove: () => undefined,
            swapRequest: quote.request,
            swapRequestOptions: {}
          })}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  describe('sliding on a quote that cannot be approved', () => {
    afterEach(() => {
      jest.restoreAllMocks()
    })

    const renderScene = (
      quote: EdgeSwapQuote
    ): {
      replace: jest.SpiedFunction<typeof fakeNavigation.replace>
      showToast: jest.SpiedFunction<typeof AirshipInstance.showToast>
      slide: () => Promise<void>
      unmount: () => void
    } => {
      const rootState: FakeState = { ...fakeRootState, core: { account } }
      const replace = jest
        .spyOn(fakeNavigation, 'replace')
        .mockImplementation(() => undefined)
      const showToast = jest
        .spyOn(AirshipInstance, 'showToast')
        .mockImplementation(() => undefined)
      const props = fakeSwapTabSceneProps('swapConfirmation', {
        quotes: [quote],
        selectedQuote: quote,
        onApprove: () => undefined,
        swapRequest: quote.request,
        swapRequestOptions: {}
      })
      const rendered = render(
        <FakeProviders initialState={rootState}>
          <SwapConfirmationScene {...props} />
        </FakeProviders>
      )
      const slide = async (): Promise<void> => {
        await act(async () => {
          await rendered
            .UNSAFE_getByType(SafeSlider)
            .props.onSlidingComplete(() => undefined)
        })
      }
      return { replace, showToast, slide, unmount: rendered.unmount }
    }

    const makeQuote = (
      approve: EdgeSwapQuote['approve'],
      expirationDate?: Date
    ): EdgeSwapQuote => {
      const fakeRequest: any = { fromWallet: btcWallet, toWallet: ethWallet }
      return {
        swapInfo: dummySwapInfo,
        request: fakeRequest,
        isEstimate: false,
        fromNativeAmount: '10000',
        toNativeAmount: '10000',
        networkFee: { currencyCode: 'BTC', nativeAmount: '1', tokenId: null },
        pluginId: 'bitcoin',
        expirationDate,
        approve,
        close: jest.fn(async () => {})
      }
    }

    it('requotes a retry after a failed approval', async () => {
      if (btcWallet == null || ethWallet == null) return
      const approve = jest.fn(async () => {
        throw new Error('Broadcast failed')
      })
      const quote = makeQuote(approve)
      const { replace, showToast, slide, unmount } = renderScene(quote)

      await slide()
      expect(approve).toHaveBeenCalledTimes(1)
      expect(quote.close).toHaveBeenCalledTimes(1)
      expect(replace).not.toHaveBeenCalled()
      expect(showToast).not.toHaveBeenCalled()

      await slide()
      expect(approve).toHaveBeenCalledTimes(1)
      expect(showToast).toHaveBeenCalledWith(lstrings.quote_requote_toast)
      expect(replace).toHaveBeenCalledWith(
        'swapProcessing',
        expect.objectContaining({ swapRequest: quote.request })
      )

      unmount()
      expect(quote.close).toHaveBeenCalledTimes(1)
    })

    it('logs the source and dest tokenIds on a failed approval', async () => {
      if (btcWallet == null || ethWallet == null) return
      const logEvent = jest
        .spyOn(tracking, 'logEvent')
        .mockImplementation(() => () => undefined)
      const approve = jest.fn(async () => {
        throw new Error('Broadcast failed')
      })
      const quote = makeQuote(approve)
      quote.request.fromTokenId = null
      quote.request.toTokenId = null
      const { slide, unmount } = renderScene(quote)

      await slide()
      const swapAttempt = {
        swapProviderId: 'bitcoin',
        sourcePluginId: 'bitcoin',
        sourceTokenId: null,
        destPluginId: 'ethereum',
        destTokenId: null
      }
      expect(logEvent).toHaveBeenCalledWith('Exchange_Shift_Start', swapAttempt)
      expect(logEvent).toHaveBeenCalledWith(
        'Exchange_Shift_Failed',
        expect.objectContaining(swapAttempt)
      )

      unmount()
    })

    it('logs the swap mode on a successful approval', async () => {
      if (btcWallet == null || ethWallet == null) return
      jest.spyOn(fakeNavigation, 'push').mockImplementation(() => undefined)
      const logEvent = jest
        .spyOn(tracking, 'logEvent')
        .mockImplementation(() => () => undefined)
      const cases: Array<['required' | undefined, tracking.SwapMode]> = [
        [undefined, 'swap'],
        ['required', 'stealthSwap']
      ]
      for (const [privacy, swapMode] of cases) {
        logEvent.mockClear()
        // The transaction only reaches the mocked navigation:
        const transaction: EdgeTransaction = {
          blockHeight: 0,
          currencyCode: 'BTC',
          date: 0,
          isSend: true,
          memos: [],
          nativeAmount: '-10000',
          networkFee: '1',
          networkFees: [],
          ourReceiveAddresses: [],
          signedTx: '',
          tokenId: null,
          txid: 'txid',
          walletId: btcWallet.id
        }
        const approve = jest.fn(async () => ({
          orderId: 'order-1',
          transaction
        }))
        const quote = makeQuote(approve)
        quote.request.fromTokenId = null
        quote.request.toTokenId = null
        quote.request.privacy = privacy
        const { slide, unmount } = renderScene(quote)

        await slide()
        expect(logEvent).toHaveBeenCalledWith(
          'Exchange_Shift_Success',
          expect.objectContaining({
            conversionValues: expect.objectContaining({
              orderId: 'order-1',
              swapProviderId: 'bitcoin',
              swapMode
            })
          })
        )

        unmount()
      }
    })

    it('holds the slider while the source wallet syncs', () => {
      if (btcWallet == null || ethWallet == null) return
      const quote = makeQuote(
        jest.fn(async () => {
          throw new Error('unreachable')
        })
      )
      const props = fakeSwapTabSceneProps('swapConfirmation', {
        quotes: [quote],
        selectedQuote: quote,
        onApprove: () => undefined,
        swapRequest: quote.request,
        swapRequestOptions: {}
      })
      const scene = (): React.JSX.Element => (
        <FakeProviders initialState={{ ...fakeRootState, core: { account } }}>
          <SwapConfirmationScene {...props} />
        </FakeProviders>
      )

      mockSyncBlocked = true
      const rendered = render(scene())
      const slider = (): { disabled?: boolean; disabledText?: string } =>
        rendered.UNSAFE_getByType(SafeSlider).props
      expect(slider().disabled).toBe(true)
      expect(slider().disabledText).toBe(lstrings.wallet_sync_blocked_slider)
      expect(rendered.queryByText(lstrings.wallet_sync_blocked_title)).not.toBe(
        null
      )

      // The slider re-arms in place once the sync completes:
      mockSyncBlocked = false
      rendered.rerender(scene())
      expect(slider().disabled).toBe(false)
      expect(rendered.queryByText(lstrings.wallet_sync_blocked_title)).toBe(
        null
      )
      rendered.unmount()
    })

    it('waits for the sync before it replaces an expired quote', async () => {
      if (btcWallet == null || ethWallet == null) return
      const replace = jest
        .spyOn(fakeNavigation, 'replace')
        .mockImplementation(() => undefined)
      const quote = makeQuote(
        jest.fn(async () => {
          throw new Error('unreachable')
        }),
        // Expiry comes from the call below, never from the timer's own tick.
        new Date(Date.now() + 600000)
      )
      const props = fakeSwapTabSceneProps('swapConfirmation', {
        quotes: [quote],
        selectedQuote: quote,
        onApprove: () => undefined,
        swapRequest: quote.request,
        swapRequestOptions: {}
      })
      const scene = (): React.JSX.Element => (
        <FakeProviders initialState={{ ...fakeRootState, core: { account } }}>
          <SwapConfirmationScene {...props} />
        </FakeProviders>
      )

      mockSyncBlocked = true
      const rendered = render(scene())
      await act(async () => {
        rendered.UNSAFE_getByType(CircleTimer).props.timeExpired()
      })
      expect(rendered.UNSAFE_getByType(SafeSlider).props.disabled).toBe(true)
      expect(replace).not.toHaveBeenCalled()

      mockSyncBlocked = false
      await act(async () => {
        rendered.rerender(scene())
      })
      expect(replace.mock.calls).toEqual([
        [
          'swapProcessing',
          expect.objectContaining({ swapRequest: quote.request })
        ]
      ])
      rendered.unmount()
    })

    it('requotes an expired quote without approving it', async () => {
      if (btcWallet == null || ethWallet == null) return
      const approve = jest.fn(async () => {
        throw new Error('unreachable')
      })
      const quote = makeQuote(approve, new Date(Date.now() - 1000))
      const { replace, showToast, slide, unmount } = renderScene(quote)

      await slide()
      expect(approve).not.toHaveBeenCalled()
      expect(showToast).toHaveBeenCalledWith(lstrings.quote_requote_toast)
      expect(replace).toHaveBeenCalledWith(
        'swapProcessing',
        expect.objectContaining({ swapRequest: quote.request })
      )

      unmount()
      expect(quote.close).toHaveBeenCalledTimes(1)
    })
  })

  describe('declining the provider terms', () => {
    afterEach(() => {
      jest.restoreAllMocks()
    })

    const renderDeclined = async (
      privacy?: 'required'
    ): Promise<{
      navigate: jest.SpiedFunction<typeof fakeNavigation.navigate>
      onStealthTermsDeclined: jest.Mock<() => void>
      replace: jest.SpiedFunction<typeof fakeNavigation.replace>
      verifyTerms: jest.SpiedFunction<
        typeof SwapVerifyTermsModal.swapVerifyTerms
      >
      unmount: () => void
    }> => {
      const rootState: FakeState = { ...fakeRootState, core: { account } }
      const navigate = jest
        .spyOn(fakeNavigation, 'navigate')
        .mockImplementation(() => undefined)
      const replace = jest
        .spyOn(fakeNavigation, 'replace')
        .mockImplementation(() => undefined)
      const verifyTerms = jest
        .spyOn(SwapVerifyTermsModal, 'swapVerifyTerms')
        .mockImplementation(async () => false)
      const onStealthTermsDeclined = jest.fn<() => void>()
      const fakeRequest: any = {
        fromWallet: btcWallet,
        fromTokenId: null,
        toWallet: ethWallet,
        toTokenId: null,
        privacy
      }
      const quote: EdgeSwapQuote = {
        swapInfo: dummySwapInfo,
        request: fakeRequest,
        isEstimate: false,
        fromNativeAmount: '10000',
        toNativeAmount: '10000',
        networkFee: { currencyCode: 'BTC', nativeAmount: '1', tokenId: null },
        pluginId: 'bitcoin',
        approve: async () => {
          throw new Error('unreachable')
        },
        close: async () => {}
      }
      const rendered = render(
        <FakeProviders initialState={rootState}>
          <SwapConfirmationScene
            {...fakeSwapTabSceneProps('swapConfirmation', {
              quotes: [quote],
              selectedQuote: quote,
              onApprove: () => undefined,
              onStealthTermsDeclined,
              swapRequest: quote.request,
              swapRequestOptions: {}
            })}
          />
        </FakeProviders>
      )
      // Let the mount-time terms check settle:
      await act(async () => {})
      return {
        navigate,
        onStealthTermsDeclined,
        replace,
        verifyTerms,
        unmount: rendered.unmount
      }
    }

    it('backs out of a Stealth Swap with the toggle off', async () => {
      if (btcWallet == null || ethWallet == null) return
      const {
        navigate,
        onStealthTermsDeclined,
        replace,
        verifyTerms,
        unmount
      } = await renderDeclined('required')

      // A requote would return the one stealth provider again and reopen the
      // modal, so the decline has to end the attempt:
      expect(verifyTerms).toHaveBeenCalledTimes(1)
      expect(verifyTerms.mock.calls[0][1]).toEqual({
        declineIsCancelOnly: true
      })
      expect(onStealthTermsDeclined).toHaveBeenCalledTimes(1)
      // The create scene takes its pair from these params, and a navigate
      // without them would clear the selection:
      expect(navigate.mock.calls).toEqual([
        [
          'swapTab',
          {
            screen: 'swapCreate',
            params: {
              fromWalletId: btcWallet.id,
              fromTokenId: null,
              toWalletId: ethWallet.id,
              toTokenId: null
            }
          }
        ]
      ])
      expect(replace).not.toHaveBeenCalled()

      unmount()
    })

    it('requotes a swap with Stealth off', async () => {
      if (btcWallet == null || ethWallet == null) return
      const {
        navigate,
        onStealthTermsDeclined,
        replace,
        verifyTerms,
        unmount
      } = await renderDeclined()

      expect(verifyTerms.mock.calls[0][1]).toEqual({
        declineIsCancelOnly: false
      })
      expect(replace).toHaveBeenCalledWith(
        'swapProcessing',
        expect.objectContaining({ swapRequestOptions: {} })
      )
      expect(navigate).not.toHaveBeenCalled()
      expect(onStealthTermsDeclined).not.toHaveBeenCalled()

      unmount()
    })

    it('hands the decline callback to the requoted confirmation', async () => {
      if (btcWallet == null || ethWallet == null) return
      const { onStealthTermsDeclined, replace, unmount } =
        await renderDeclined()

      // A requote rebuilds this scene from the processing scene's quotes, and
      // the rebuilt scene still has to switch the create scene's toggle off:
      const processingCall = replace.mock.calls.find(
        call => call[0] === 'swapProcessing'
      )
      const processingParams = processingCall?.[1] as SwapProcessingParams
      processingParams.onDone([])
      expect(replace).toHaveBeenCalledWith(
        'swapConfirmation',
        expect.objectContaining({ onStealthTermsDeclined })
      )

      unmount()
    })
  })

  let quotes: TestSwapQuote[]
  let bestQuote: EdgeSwapQuote

  it('pickBestQuote fixed', () => {
    quotes = [
      {
        swapInfo: { isDex: false },
        isEstimate: false,
        fromNativeAmount: '100',
        toNativeAmount: '10000'
      },
      {
        swapInfo: { isDex: false },
        isEstimate: false,
        fromNativeAmount: '100',
        toNativeAmount: '11000'
      }
    ]
    bestQuote = pickBestQuote(quotes as any)
    expect(bestQuote).toEqual(quotes[1])
  })
  it('pickBestQuote prefer DEX first in list', () => {
    quotes = [
      {
        swapInfo: { isDex: true },
        isEstimate: true,
        fromNativeAmount: '100',
        toNativeAmount: '11000'
      },
      {
        swapInfo: { isDex: false },
        isEstimate: false,
        fromNativeAmount: '100',
        toNativeAmount: '10000'
      }
    ]
    bestQuote = pickBestQuote(quotes as any)
    expect(bestQuote).toEqual(quotes[0])
  })

  it('pickBestQuote prefer DEX second in list', () => {
    quotes = [
      {
        swapInfo: { isDex: false },
        isEstimate: false,
        fromNativeAmount: '100',
        toNativeAmount: '10000'
      },
      {
        swapInfo: { isDex: true },
        isEstimate: true,
        fromNativeAmount: '100',
        toNativeAmount: '11000'
      }
    ]
    bestQuote = pickBestQuote(quotes as any)
    expect(bestQuote).toEqual(quotes[1])
  })
  it('pickBestQuote prefer CEX', () => {
    quotes = [
      {
        swapInfo: { isDex: false },
        isEstimate: false,
        fromNativeAmount: '100',
        toNativeAmount: '10000'
      },
      {
        swapInfo: { isDex: true },
        isEstimate: true,
        fromNativeAmount: '100',
        toNativeAmount: '9000'
      }
    ]
    bestQuote = pickBestQuote(quotes as any)
    expect(bestQuote).toEqual(quotes[0])
  })
  it('pickBestQuote prefer fixed', () => {
    quotes = [
      {
        swapInfo: { isDex: false },
        isEstimate: true,
        fromNativeAmount: '100',
        toNativeAmount: '10000'
      },
      {
        swapInfo: { isDex: false },
        isEstimate: false,
        fromNativeAmount: '100',
        toNativeAmount: '9000'
      }
    ]
    bestQuote = pickBestQuote(quotes as any)
    expect(bestQuote).toEqual(quotes[1])
  })

  describe('pickBestQuoteWithPreference', () => {
    const cheaper: TestSwapQuote = {
      pluginId: 'cheapswap',
      swapInfo: { isDex: false },
      isEstimate: false,
      fromNativeAmount: '1000',
      toNativeAmount: '11000'
    }
    const pinned: TestSwapQuote = {
      pluginId: 'changenow',
      swapInfo: { isDex: false },
      isEstimate: false,
      fromNativeAmount: '1000',
      toNativeAmount: '10000'
    }
    const dex: TestSwapQuote = {
      pluginId: 'thorchain',
      swapInfo: { isDex: true },
      isEstimate: true,
      fromNativeAmount: '1000',
      toNativeAmount: '9000'
    }

    it('selects the preferred provider over a better rate', () => {
      expect(
        pickBestQuoteWithPreference([cheaper, pinned] as any, {
          preferPluginId: 'changenow'
        })
      ).toEqual(pinned)
    })

    it('ranks the preferred provider above the DEX/CEX preference', () => {
      expect(
        pickBestQuoteWithPreference([cheaper, pinned, dex] as any, {
          preferPluginId: 'changenow',
          preferType: 'DEX'
        })
      ).toEqual(pinned)
    })

    it('falls back to the best rate when the preferred provider has no quote', () => {
      expect(
        pickBestQuoteWithPreference([cheaper, pinned] as any, {
          preferPluginId: 'godex'
        })
      ).toEqual(cheaper)
    })

    it('keeps honoring the DEX/CEX preference without a preferred provider', () => {
      expect(
        pickBestQuoteWithPreference([cheaper, pinned, dex] as any, {
          preferType: 'DEX'
        })
      ).toEqual(dex)
    })

    it('picks the best rate with no preferences at all', () => {
      expect(
        pickBestQuoteWithPreference([cheaper, pinned, dex] as any, {})
      ).toEqual(cheaper)
    })
  })
})

afterAll(async () => {
  await context?.close()
})

interface TestSwapQuote {
  pluginId?: string
  swapInfo: { isDex: boolean }
  isEstimate: boolean
  fromNativeAmount: string
  toNativeAmount: string
}
