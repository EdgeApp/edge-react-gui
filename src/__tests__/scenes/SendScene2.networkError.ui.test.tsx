import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import {
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyEngine,
  type EdgeCurrencyPlugin,
  type EdgeCurrencyWallet,
  NetworkError
} from 'edge-core-js'
import * as React from 'react'
import { sprintf } from 'sprintf-js'

import { ErrorCard } from '../../components/cards/ErrorCard'
import type { FlipInputModal2 } from '../../components/modals/FlipInputModal2'
import { EdgeRow } from '../../components/rows/EdgeRow'
import { SendScene2 } from '../../components/scenes/SendScene2'
import { Airship } from '../../components/services/AirshipInstance'
import type { ExchangedFlipInputAmounts } from '../../components/themed/ExchangedFlipInput2'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { AddressTile2 } from '../../components/tiles/AddressTile2'
import { EditableAmountTile } from '../../components/tiles/EditableAmountTile'
import { lstrings } from '../../locales/strings'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import { loginFakeUser } from '../../util/fake/loginFakeUser'
import { settleInAct } from '../../util/fake/settleInAct'
import { asHoudiniChains } from '../../util/houdiniChains'
import type * as Logger from '../../util/logger'
import { logActivity } from '../../util/logger'

jest.mock('../../util/logger', () => ({
  ...jest.requireActual<typeof Logger>('../../util/logger'),
  logActivity: jest.fn()
}))

jest.useRealTimers()

const BTC_ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'

/** The engine's own text, which the scene replaces with a localized one. */
const ENGINE_MESSAGE =
  'Unable to connect to the Bitcoin network. Check back, then try again.'
const UNREACHABLE = sprintf(
  lstrings.send_network_unreachable_1s,
  btcCurrencyInfo.chainDisplayName
)
const BROADCAST_LOST = sprintf(
  lstrings.send_broadcast_failure_message_s,
  sprintf(lstrings.send_network_lost_1s, btcCurrencyInfo.chainDisplayName)
)

/** What the amount modal reports for a typed amount. */
const TYPED_AMOUNTS: ExchangedFlipInputAmounts = {
  exchangeAmount: '0.00002',
  fiatAmount: '0',
  nativeAmount: '2000',
  fieldChanged: 'crypto'
}

type ModalProps = React.ComponentProps<typeof FlipInputModal2>
type SpendStep = 'getMaxSpendable' | 'makeSpend' | 'signTx' | 'broadcastTx'

/** The engine steps that fail as if the wallet had no node connection. */
const unreachable = new Set<SpendStep>()

/** The steps the engine has been asked for, in order. */
const calls: SpendStep[] = []

/** What each step waits for before it answers. */
const holds = new Map<SpendStep, Promise<void>>()

/** Makes a step wait. Returns the function that lets it go on. */
const hold = (step: SpendStep): (() => void) => {
  let release = (): void => {}
  holds.set(
    step,
    new Promise(resolve => {
      release = () => {
        holds.delete(step)
        resolve()
      }
    })
  )
  return release
}

const countCalls = (step: SpendStep): number =>
  calls.filter(call => call === step).length

/** The outage lines the scene has logged. */
const outageLogs = (): string[] =>
  jest
    .mocked(logActivity)
    .mock.calls.map(([line]) => (typeof line === 'string' ? line : ''))
    .filter(line => line.startsWith('Send '))

const makeUnreachablePlugin = (): EdgeCurrencyPlugin => {
  const plugin = makeFakePlugin(btcCurrencyInfo)
  return {
    ...plugin,
    async makeCurrencyEngine(walletInfo, opts): Promise<EdgeCurrencyEngine> {
      const engine = await plugin.makeCurrencyEngine(walletInfo, opts)
      const { makeSpend, signTx, broadcastTx } = engine
      const check = async (step: SpendStep): Promise<void> => {
        calls.push(step)
        await holds.get(step)
        if (unreachable.has(step)) throw new NetworkError(ENGINE_MESSAGE)
      }
      return Object.assign(engine, {
        getMaxSpendable: async () => {
          await check('getMaxSpendable')
          return '9000'
        },
        makeSpend: async (...args: Parameters<typeof makeSpend>) => {
          await check('makeSpend')
          return await makeSpend.apply(engine, args)
        },
        signTx: async (...args: Parameters<typeof signTx>) => {
          await check('signTx')
          return await signTx.apply(engine, args)
        },
        broadcastTx: async (...args: Parameters<typeof broadcastTx>) => {
          await check('broadcastTx')
          return await broadcastTx.apply(engine, args)
        }
      })
    }
  }
}

let context: EdgeContext | undefined
let account: EdgeAccount | undefined
let btcWallet: EdgeCurrencyWallet | undefined
let otherBtcWallet: EdgeCurrencyWallet | undefined

beforeAll(async () => {
  const login = await loginFakeUser({ bitcoin: makeUnreachablePlugin() })
  context = login.context
  account = login.account
  const btcInfo = account.getFirstWalletInfo('wallet:bitcoin')
  if (btcInfo == null) throw new Error('Unable to get wallet info')
  btcWallet = await account.waitForCurrencyWallet(btcInfo.id)
  otherBtcWallet = await account.createCurrencyWallet('wallet:bitcoin', {
    fiatCurrencyCode: 'iso:USD'
  })
})

afterAll(async () => {
  await context?.close()
})

describe('SendScene2 with an unreachable network', () => {
  beforeEach(() => {
    unreachable.clear()
    holds.clear()
    calls.length = 0
    jest.mocked(logActivity).mockClear()
  })

  /** Renders a plain send with the address and amount already filled in. */
  const renderSend = (
    isoExpireDate?: string
  ): {
    /** Removes the recipient, as the address tile's delete button does. */
    clearAddress: () => Promise<void>
    /** Enters another recipient address, with an amount. */
    changeAddress: (publicAddress: string) => Promise<void>
    /** Picks another wallet to send from. */
    pickWallet: (wallet: EdgeCurrencyWallet | undefined) => Promise<void>
    /** Opens the amount modal, resolving with the props it was given. */
    openAmountModal: () => Promise<ModalProps>
    shows: (text: string) => boolean
    errorCards: () => number
    sliderLive: () => boolean
    /** Whether the slider shows locked, as after a broadcast attempt. */
    sliderLocked: () => boolean
    /** Slides to send, resolving with the reset the scene was handed. */
    slide: () => Promise<jest.Mock>
    unmount: () => void
  } => {
    if (btcWallet == null) throw new Error('No wallet')
    const rootState: FakeState = {
      ...fakeRootState,
      core: { account },
      ui: { ...fakeRootState.ui, houdiniChains: asHoudiniChains({}) }
    }
    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SendScene2
          {...fakeEdgeAppSceneProps('send2', {
            walletId: btcWallet.id,
            tokenId: null,
            spendInfo: {
              tokenId: null,
              spendTargets: [
                { publicAddress: BTC_ADDRESS, nativeAmount: '1000' }
              ]
            },
            isoExpireDate,
            doCheckAndShowGetCryptoModal: false
          })}
        />
      </FakeProviders>
    )
    const liveSlider = (): typeof rendered.root | undefined =>
      rendered
        .UNSAFE_queryAllByType(SafeSlider)
        .find(slider => slider.props.disabled !== true)
    return {
      clearAddress: async () => {
        const tile = rendered.UNSAFE_getByType(AddressTile2)
        await act(async () => {
          tile.props.resetSendTransaction()
        })
      },
      changeAddress: async publicAddress => {
        await act(async () => {
          await rendered.UNSAFE_getByType(AddressTile2).props.onChangeAddress({
            parsedUri: { publicAddress, nativeAmount: '2000' },
            addressEntryMethod: 'other'
          })
        })
      },
      pickWallet: async wallet => {
        if (wallet == null) throw new Error('No wallet')
        const show = jest.spyOn(Airship, 'show').mockResolvedValueOnce({
          type: 'wallet',
          walletId: wallet.id,
          tokenId: null
        })
        const row = rendered
          .UNSAFE_getAllByType(EdgeRow)
          .find(
            candidate =>
              candidate.props.title === lstrings.send_scene_send_from_wallet
          )
        await act(async () => {
          row?.props.onPress?.()
        })
        show.mockRestore()
      },
      openAmountModal: async () => {
        let props: ModalProps | undefined
        const show = jest
          .spyOn(Airship, 'show')
          .mockImplementationOnce(
            async (renderModal: (bridge: never) => React.ReactNode) => {
              const modal = renderModal(undefined as never)
              if (React.isValidElement<ModalProps>(modal)) props = modal.props
            }
          )
        const row = rendered.UNSAFE_getByType(EditableAmountTile)
        await act(async () => {
          row.props.onPress()
        })
        show.mockRestore()
        if (props == null) throw new Error('No amount modal')
        return props
      },
      shows: text =>
        JSON.stringify(rendered.toJSON()).includes(JSON.stringify(text)),
      errorCards: () => rendered.UNSAFE_queryAllByType(ErrorCard).length,
      sliderLive: () => liveSlider() != null,
      sliderLocked: () =>
        rendered
          .UNSAFE_queryAllByType(SafeSlider)
          .some(slider => slider.props.lockedText != null),
      slide: async () => {
        const slider = liveSlider()
        if (slider == null) throw new Error('No live slider')
        const resetSlider = jest.fn()
        await act(async () => {
          await slider.props.onSlidingComplete(resetSlider)
        })
        return resetSlider
      },
      unmount: () => {
        rendered.unmount()
      }
    }
  }

  it('names the network when the fee estimate cannot reach it', async () => {
    unreachable.add('makeSpend')
    const scene = renderSend()
    await settleInAct(() => scene.errorCards() > 0)

    expect(scene.shows(UNREACHABLE)).toBe(true)
    expect(scene.shows(lstrings.transaction_failure)).toBe(true)
    expect(scene.shows(ENGINE_MESSAGE)).toBe(false)
    expect(scene.sliderLive()).toBe(false)

    // The card replaces the engine's error, so the log keeps it:
    expect(outageLogs()).toEqual([
      `Send cannot reach bitcoin: NetworkError: ${ENGINE_MESSAGE}`
    ])
    scene.unmount()
  })

  it('recovers by itself, logging the outage once', async () => {
    unreachable.add('makeSpend')
    const scene = renderSend()
    await settleInAct(() => scene.errorCards() > 0)
    expect(scene.sliderLive()).toBe(false)
    await settleInAct(() => countCalls('makeSpend') > 1, 10000)
    expect(outageLogs()).toHaveLength(1)

    // The retry runs behind the card, without a new "calculating" fee row:
    const release = hold('makeSpend')
    await settleInAct(() => countCalls('makeSpend') > 2, 10000)
    expect(scene.shows(lstrings.send_confirmation_calculating_fee)).toBe(false)
    expect(scene.shows(UNREACHABLE)).toBe(true)

    unreachable.clear()
    release()
    await settleInAct(scene.sliderLive, 10000)
    expect(scene.sliderLive()).toBe(true)
    expect(scene.errorCards()).toBe(0)
    expect(outageLogs().slice(1)).toEqual(['Send reached bitcoin again'])
    scene.unmount()
  }, 30000)

  it('keeps the expiry card and stops asking for an expired request', async () => {
    unreachable.add('makeSpend')
    const release = hold('makeSpend')
    const scene = renderSend(new Date(Date.now() + 1000).toISOString())
    const expired = lstrings.send_address_expired_error_message
    await settleInAct(() => scene.shows(expired))
    expect(scene.shows(expired)).toBe(true)

    // The failure lands after the expiry, and its retry comes due:
    const asked = countCalls('makeSpend')
    release()
    await settleInAct(
      () => scene.shows(UNREACHABLE) || countCalls('makeSpend') > asked,
      4000
    )
    expect(scene.shows(UNREACHABLE)).toBe(false)
    expect(countCalls('makeSpend')).toBe(asked)
    expect(scene.shows(expired)).toBe(true)
    scene.unmount()
  }, 20000)

  it('drops a failure that lands after the address was removed', async () => {
    unreachable.add('makeSpend')
    const release = hold('makeSpend')
    const scene = renderSend()
    await settleInAct(() => countCalls('makeSpend') > 0)
    await scene.clearAddress()
    release()
    await settleInAct(() => scene.errorCards() > 0, 1000)
    expect(scene.errorCards()).toBe(0)
    expect(outageLogs()).toEqual([])
    scene.unmount()
  })

  it('drops a failure that lands after a switch to another wallet', async () => {
    unreachable.add('makeSpend')
    const release = hold('makeSpend')
    const scene = renderSend()
    await settleInAct(() => countCalls('makeSpend') > 0)
    await scene.pickWallet(otherBtcWallet)
    release()
    await settleInAct(() => scene.errorCards() > 0)
    expect(countCalls('makeSpend')).toBe(2)

    // Only the wallet on screen reports its outage:
    expect(outageLogs()).toHaveLength(1)
    scene.unmount()
  })

  it('shows a new fee calculation when the address changes in an outage', async () => {
    unreachable.add('makeSpend')
    const scene = renderSend()
    await settleInAct(() => scene.errorCards() > 0)
    const release = hold('makeSpend')
    await scene.changeAddress('another-address')
    const isCalculating = (): boolean =>
      scene.shows(lstrings.send_confirmation_calculating_fee)
    await settleInAct(isCalculating)
    expect(isCalculating()).toBe(true)
    release()
    scene.unmount()
  })

  it('keeps an amount typed while the maximum loads', async () => {
    const scene = renderSend()
    await settleInAct(scene.sliderLive)
    const modal = await scene.openAmountModal()
    const release = hold('getMaxSpendable')
    await act(async () => {
      modal.onMaxSet?.()
    })
    await settleInAct(() => countCalls('getMaxSpendable') > 0)
    await act(async () => {
      modal.onAmountsChanged?.(TYPED_AMOUNTS)
    })
    release()
    await settleInAct(scene.sliderLive)
    expect((await scene.openAmountModal()).startNativeAmount).toBe('2000')
    scene.unmount()
  })

  it('names the network and re-arms the slider when signing cannot reach it', async () => {
    const scene = renderSend()
    await settleInAct(scene.sliderLive)
    expect(scene.sliderLive()).toBe(true)

    unreachable.add('signTx')
    const resetSlider = await scene.slide()
    await settleInAct(() => scene.errorCards() > 0)

    expect(scene.shows(UNREACHABLE)).toBe(true)
    expect(scene.shows(lstrings.send_broadcast_failure_title)).toBe(false)
    expect(resetSlider).toHaveBeenCalledTimes(1)
    expect(scene.sliderLive()).toBe(true)
    expect(scene.sliderLocked()).toBe(false)
    scene.unmount()
  })

  it('keeps the status-unknown card when the broadcast cannot reach it', async () => {
    const scene = renderSend()
    await settleInAct(scene.sliderLive)
    expect(scene.sliderLive()).toBe(true)

    unreachable.add('broadcastTx')
    const resetSlider = await scene.slide()
    await settleInAct(() => scene.errorCards() > 0)

    // Anything can have happened once the broadcast started, so the
    // slider stays locked under the status-unknown card:
    expect(scene.shows(lstrings.send_broadcast_failure_title)).toBe(true)
    // It warns against sending again, so it leaves out the engine's advice:
    expect(scene.shows(BROADCAST_LOST)).toBe(true)
    expect(resetSlider).not.toHaveBeenCalled()
    expect(scene.sliderLocked()).toBe(true)
    scene.unmount()
  })
})
