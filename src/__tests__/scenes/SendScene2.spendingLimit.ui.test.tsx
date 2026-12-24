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
import { act, render } from '@testing-library/react-native'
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

import type { FlipInputModal2 } from '../../components/modals/FlipInputModal2'
import { SendScene2 } from '../../components/scenes/SendScene2'
import { Airship } from '../../components/services/AirshipInstance'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { AddressTile2 } from '../../components/tiles/AddressTile2'
import { EditableAmountTile } from '../../components/tiles/EditableAmountTile'
import { lstrings } from '../../locales/strings'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'

jest.useRealTimers()

const BTC_ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'
const CORRECT_PIN = '1234'
const WRONG_PIN = '9999'

// At the fake state's rate (about 18,000 EUR per BTC), one amount is worth
// about 1.80 EUR and the other about 18,000 EUR:
const SPENDING_LIMIT = 10
const UNDER_LIMIT = '10000'
const OVER_LIMIT = '100000000'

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

type FlipInputModalProps = React.ComponentProps<typeof FlipInputModal2>

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: Error) => void
}

function makeDeferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<T>((_resolve, _reject) => {
    resolve = _resolve
    reject = _reject
  })
  return { promise, resolve, reject }
}

const getMaxSpendable = jest.fn<EdgeCurrencyWallet['getMaxSpendable']>()
const makeSpend = jest.fn<EdgeCurrencyWallet['makeSpend']>()
const signTx = jest.fn<EdgeCurrencyWallet['signTx']>()
const broadcastTx = jest.fn<EdgeCurrencyWallet['broadcastTx']>()
const checkPin = jest.fn<EdgeAccount['checkPin']>()

let context: EdgeContext | undefined
let coreWallet: EdgeCurrencyWallet

// The core's own objects have read-only methods, so the scene gets objects
// derived from them that carry the mocks:
let account: EdgeAccount
let wallet: EdgeCurrencyWallet

beforeAll(async () => {
  const dump = asUserDump(fakeUser)
  addEdgeCorePlugins({ bitcoin: makeFakePlugin(btcCurrencyInfo) })
  lockEdgeCorePlugins()

  const world = await makeFakeEdgeWorld([dump.data], {})
  context = await world.makeEdgeContext({
    apiKey: '',
    appId: '',
    plugins: { bitcoin: true }
  })
  const coreAccount = await context.loginWithKey('bob', dump.loginKey)
  const btcInfo = coreAccount.getFirstWalletInfo('wallet:bitcoin')
  if (btcInfo == null) throw new Error('Unable to get wallet info')
  coreWallet = await coreAccount.waitForCurrencyWallet(btcInfo.id)
  wallet = Object.create(coreWallet, {
    getMaxSpendable: { value: getMaxSpendable },
    makeSpend: { value: makeSpend },
    signTx: { value: signTx },
    broadcastTx: { value: broadcastTx },
    saveTx: { value: async () => {} }
  })
  account = Object.create(coreAccount, {
    currencyWallets: {
      value: { ...coreAccount.currencyWallets, [wallet.id]: wallet }
    },
    checkPin: { value: checkPin }
  })
})

afterAll(async () => {
  await context?.close()
})

/** Waits in act scopes, for up to four seconds, until `done` holds. */
async function settleInAct(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 4000
  while (!done() && Date.now() < deadline) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
}

describe('SendScene2 spending limit', () => {
  let amountModal: FlipInputModalProps | undefined
  /** The amount each `makeSpend` call was given, read at call time. */
  let spentAmounts: Array<string | undefined>

  beforeEach(() => {
    amountModal = undefined
    spentAmounts = []
    jest
      .spyOn(Airship, 'show')
      .mockImplementation(
        async (renderModal: (bridge: never) => React.ReactNode) => {
          const modal = renderModal(
            undefined as never
          ) as React.ReactElement<FlipInputModalProps>
          if (modal.props.onMaxSet != null) amountModal = modal.props
          return undefined
        }
      )

    getMaxSpendable.mockReset().mockImplementation(async () => OVER_LIMIT)
    makeSpend.mockReset().mockImplementation(async spendInfo => {
      spentAmounts.push(spendInfo.spendTargets[0].nativeAmount)
      return await coreWallet.makeSpend(spendInfo)
    })
    signTx.mockReset().mockImplementation(async tx => tx)
    broadcastTx.mockReset().mockImplementation(async tx => tx)
    checkPin.mockReset().mockImplementation(async pin => pin === CORRECT_PIN)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const renderSend = async (
    exchangeRates = fakeRootState.exchangeRates
  ): Promise<{
    amount: () => string
    slider: () => React.ComponentProps<typeof SafeSlider>
    asksForPin: () => boolean
    tapMax: () => Promise<void>
    typeAmount: (nativeAmount: string) => Promise<void>
    typePin: (pin: string) => Promise<void>
    slide: () => Promise<jest.Mock>
    unmount: () => void
  }> => {
    const state: FakeState = {
      ...fakeRootState,
      core: { account },
      exchangeRates,
      ui: {
        ...fakeRootState.ui,
        settings: {
          ...fakeRootState.ui?.settings,
          spendingLimits: {
            transaction: { isEnabled: true, amount: SPENDING_LIMIT }
          }
        }
      }
    }
    const rendered = render(
      <FakeProviders initialState={state}>
        <SendScene2
          {...fakeEdgeAppSceneProps('send2', {
            walletId: wallet.id,
            tokenId: null,
            doCheckAndShowGetCryptoModal: false
          })}
        />
      </FakeProviders>
    )
    await act(async () => {
      await rendered.UNSAFE_getByType(AddressTile2).props.onChangeAddress({
        parsedUri: { publicAddress: BTC_ADDRESS },
        addressEntryMethod: 'other'
      })
    })

    const openAmountModal = async (): Promise<FlipInputModalProps> => {
      amountModal = undefined
      await act(async () => {
        rendered.UNSAFE_getByType(EditableAmountTile).props.onPress()
      })
      if (amountModal == null) throw new Error('No amount modal')
      return amountModal
    }
    const slider = (): React.ComponentProps<typeof SafeSlider> =>
      rendered.UNSAFE_getByType(SafeSlider).props as React.ComponentProps<
        typeof SafeSlider
      >

    return {
      amount: () =>
        rendered.UNSAFE_getByType(EditableAmountTile).props.nativeAmount,
      slider,
      asksForPin: () =>
        rendered.queryByPlaceholderText(lstrings.spending_limits_enter_pin) !=
        null,
      tapMax: async () => {
        const modal = await openAmountModal()
        await act(async () => {
          modal.onMaxSet?.()
        })
      },
      typeAmount: async nativeAmount => {
        const modal = await openAmountModal()
        await act(async () => {
          modal.onAmountsChanged?.({
            exchangeAmount: '',
            fiatAmount: '',
            fieldChanged: 'crypto',
            nativeAmount
          })
        })
      },
      typePin: async pin => {
        await act(async () => {
          rendered
            .getByPlaceholderText(lstrings.spending_limits_enter_pin)
            .props.onChangeText(pin)
        })
      },
      slide: async () => {
        const reset = jest.fn()
        await act(async () => {
          await slider().onSlidingComplete(reset)
        })
        return reset
      },
      unmount: () => {
        rendered.unmount()
      }
    }
  }

  it.each([
    [
      'Max',
      async (scene: Awaited<ReturnType<typeof renderSend>>) => {
        await scene.tapMax()
      }
    ],
    [
      'typed',
      async (scene: Awaited<ReturnType<typeof renderSend>>) => {
        await scene.typeAmount(OVER_LIMIT)
      }
    ]
  ])(
    'holds an over-limit %s amount until the right PIN is entered',
    async (_name, enterAmount) => {
      const scene = await renderSend()
      await enterAmount(scene)
      await settleInAct(() => spentAmounts.includes(OVER_LIMIT))
      await settleInAct(() => scene.slider().disabledText != null)

      expect(scene.asksForPin()).toBe(true)
      expect(scene.slider().disabled).toBe(true)
      expect(scene.slider().disabledText).toBe(
        lstrings.spending_limits_enter_pin
      )

      // A slide with no PIN at all is refused by the submit handler too:
      await scene.slide()
      expect(checkPin).toHaveBeenLastCalledWith('')
      expect(signTx).not.toHaveBeenCalled()

      await scene.typePin(WRONG_PIN)
      await settleInAct(() => !scene.slider().disabled)
      expect(scene.slider().disabled).toBe(false)
      const reset = await scene.slide()
      expect(checkPin).toHaveBeenLastCalledWith(WRONG_PIN)
      expect(reset).toHaveBeenCalledTimes(1)
      expect(signTx).not.toHaveBeenCalled()
      expect(broadcastTx).not.toHaveBeenCalled()

      await scene.typePin(CORRECT_PIN)
      await settleInAct(() => !scene.slider().disabled)
      await scene.slide()
      expect(checkPin).toHaveBeenLastCalledWith(CORRECT_PIN)
      expect(signTx).toHaveBeenCalledTimes(1)
      expect(broadcastTx).toHaveBeenCalledTimes(1)
      scene.unmount()
    }
  )

  it.each([
    [
      'Max',
      async (scene: Awaited<ReturnType<typeof renderSend>>) => {
        await scene.tapMax()
      }
    ],
    [
      'typed',
      async (scene: Awaited<ReturnType<typeof renderSend>>) => {
        await scene.typeAmount(UNDER_LIMIT)
      }
    ]
  ])(
    'holds any %s amount until the right PIN is entered when there is no exchange rate',
    async (_name, enterAmount) => {
      getMaxSpendable.mockImplementation(async () => UNDER_LIMIT)
      const scene = await renderSend({ crypto: {}, fiat: {} })
      expect(scene.asksForPin()).toBe(false)

      await enterAmount(scene)
      await settleInAct(() => spentAmounts.includes(UNDER_LIMIT))
      await settleInAct(() => scene.slider().disabledText != null)
      expect(scene.asksForPin()).toBe(true)
      expect(scene.slider().disabled).toBe(true)
      expect(scene.slider().disabledText).toBe(
        lstrings.spending_limits_enter_pin
      )

      await scene.typePin(WRONG_PIN)
      await settleInAct(() => !scene.slider().disabled)
      await scene.slide()
      expect(checkPin).toHaveBeenLastCalledWith(WRONG_PIN)
      expect(signTx).not.toHaveBeenCalled()
      expect(broadcastTx).not.toHaveBeenCalled()

      await scene.typePin(CORRECT_PIN)
      await settleInAct(() => !scene.slider().disabled)
      await scene.slide()
      expect(checkPin).toHaveBeenLastCalledWith(CORRECT_PIN)
      expect(signTx).toHaveBeenCalledTimes(1)
      expect(broadcastTx).toHaveBeenCalledTimes(1)
      scene.unmount()
    }
  )

  it('sends a Max amount under the limit without a PIN', async () => {
    getMaxSpendable.mockImplementation(async () => UNDER_LIMIT)
    const scene = await renderSend()
    await scene.tapMax()
    await settleInAct(() => !scene.slider().disabled)

    expect(scene.amount()).toBe(UNDER_LIMIT)
    expect(scene.asksForPin()).toBe(false)
    expect(scene.slider().disabled).toBe(false)
    await scene.slide()
    expect(checkPin).not.toHaveBeenCalled()
    expect(signTx).toHaveBeenCalledTimes(1)
    scene.unmount()
  })

  it('asks for the PIN as soon as Max is known, before the transaction is built', async () => {
    const transaction = makeDeferred<never>()
    makeSpend.mockImplementation(async spendInfo =>
      spendInfo.spendTargets[0].nativeAmount === OVER_LIMIT
        ? await transaction.promise
        : await coreWallet.makeSpend(spendInfo)
    )
    const scene = await renderSend()
    await scene.tapMax()
    await settleInAct(() => scene.asksForPin())

    expect(scene.amount()).toBe(OVER_LIMIT)
    expect(scene.asksForPin()).toBe(true)
    expect(scene.slider().disabled).toBe(true)
    scene.unmount()
  })

  it('keeps the PIN row while Max is worked out again for each digit', async () => {
    const scene = await renderSend()
    await scene.tapMax()
    await settleInAct(() => scene.slider().disabledText != null)

    const recalculation = makeDeferred<string>()
    getMaxSpendable.mockImplementation(async () => await recalculation.promise)
    const callsBefore = getMaxSpendable.mock.calls.length
    await scene.typePin('1')
    await settleInAct(() => getMaxSpendable.mock.calls.length > callsBefore)
    expect(scene.asksForPin()).toBe(true)
    await scene.typePin('12')
    expect(scene.asksForPin()).toBe(true)
    expect(scene.amount()).toBe(OVER_LIMIT)

    await act(async () => {
      recalculation.resolve(OVER_LIMIT)
    })
    await scene.typePin(CORRECT_PIN)
    await settleInAct(() => !scene.slider().disabled)
    expect(scene.asksForPin()).toBe(true)
    expect(scene.slider().disabled).toBe(false)
    scene.unmount()
  })

  it('leaves nothing to send when Max cannot be worked out', async () => {
    getMaxSpendable.mockImplementation(async () => {
      throw new Error('No max')
    })
    const scene = await renderSend()
    await scene.typeAmount(UNDER_LIMIT)
    await settleInAct(() => !scene.slider().disabled)
    await scene.tapMax()
    await settleInAct(() => scene.slider().disabled)

    expect(scene.amount()).toBe('0')
    expect(scene.slider().disabled).toBe(true)
    scene.unmount()
  })

  it.each([
    [
      'resolves',
      (max: Deferred<string>) => {
        max.resolve(UNDER_LIMIT)
      }
    ],
    [
      'rejects',
      (max: Deferred<string>) => {
        max.reject(new Error('No max'))
      }
    ]
  ])(
    'keeps an amount typed while Max is pending when Max then %s',
    async (_name, finishMax) => {
      const max = makeDeferred<string>()
      getMaxSpendable.mockImplementation(async () => await max.promise)
      const scene = await renderSend()
      await scene.tapMax()
      await settleInAct(() => getMaxSpendable.mock.calls.length > 0)
      await scene.typeAmount(OVER_LIMIT)
      await act(async () => {
        finishMax(max)
      })
      await settleInAct(() => scene.slider().disabledText != null)

      expect(scene.amount()).toBe(OVER_LIMIT)
      expect(spentAmounts[spentAmounts.length - 1]).toBe(OVER_LIMIT)
      expect(spentAmounts).not.toContain(UNDER_LIMIT)
      expect(scene.asksForPin()).toBe(true)
      expect(scene.slider().disabled).toBe(true)
      scene.unmount()
    }
  )
})
