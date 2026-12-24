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
import { asDate, asObject, asOptional, asString, asUnknown } from 'cleaners'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyEngine,
  type EdgeCurrencyPlugin,
  type EdgeCurrencyWallet,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld,
  NetworkError
} from 'edge-core-js'
import * as React from 'react'
import { sprintf } from 'sprintf-js'

import { ErrorCard } from '../../components/cards/ErrorCard'
import { SendScene2 } from '../../components/scenes/SendScene2'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { lstrings } from '../../locales/strings'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'
import { asHoudiniChains } from '../../util/houdiniChains'

jest.useRealTimers()

const BTC_ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'

/** The engine's own text, which the scene replaces with a localized one. */
const ENGINE_MESSAGE = 'Unable to connect to the Bitcoin network.'
const UNREACHABLE = sprintf(
  lstrings.send_network_unreachable_1s,
  btcCurrencyInfo.chainDisplayName
)

type SpendStep = 'makeSpend' | 'signTx' | 'broadcastTx'

/** The engine steps that fail as if the wallet had no node connection. */
const unreachable = new Set<SpendStep>()

const makeUnreachablePlugin = (): EdgeCurrencyPlugin => {
  const plugin = makeFakePlugin(btcCurrencyInfo)
  return {
    ...plugin,
    async makeCurrencyEngine(walletInfo, opts): Promise<EdgeCurrencyEngine> {
      const engine = await plugin.makeCurrencyEngine(walletInfo, opts)
      const { makeSpend, signTx, broadcastTx } = engine
      const check = (step: SpendStep): void => {
        if (unreachable.has(step)) throw new NetworkError(ENGINE_MESSAGE)
      }
      return Object.assign(engine, {
        makeSpend: async (...args: Parameters<typeof makeSpend>) => {
          check('makeSpend')
          return await makeSpend.apply(engine, args)
        },
        signTx: async (...args: Parameters<typeof signTx>) => {
          check('signTx')
          return await signTx.apply(engine, args)
        },
        broadcastTx: async (...args: Parameters<typeof broadcastTx>) => {
          check('broadcastTx')
          return await broadcastTx.apply(engine, args)
        }
      })
    }
  }
}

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

let context: EdgeContext | undefined
let account: EdgeAccount | undefined
let btcWallet: EdgeCurrencyWallet | undefined

beforeAll(async () => {
  const dump = asUserDump(fakeUser)
  addEdgeCorePlugins({ bitcoin: makeUnreachablePlugin() })
  lockEdgeCorePlugins()

  const world = await makeFakeEdgeWorld([dump.data], {})
  context = await world.makeEdgeContext({
    apiKey: '',
    appId: '',
    plugins: { bitcoin: true }
  })
  account = await context.loginWithKey('bob', dump.loginKey)
  const btcInfo = account.getFirstWalletInfo('wallet:bitcoin')
  if (btcInfo == null) throw new Error('Unable to get wallet info')
  btcWallet = await account.waitForCurrencyWallet(btcInfo.id)
})

afterAll(async () => {
  await context?.close()
})

/**
 * Waits in act scopes, for up to four seconds, until `done` holds. The
 * scene's spend runs on its own promise chain, and only an act scope that
 * closes over it delivers the result.
 */
async function settleInAct(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 4000
  while (!done() && Date.now() < deadline) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
}

describe('SendScene2 with an unreachable network', () => {
  beforeEach(() => {
    unreachable.clear()
  })

  /** Renders a plain send with the address and amount already filled in. */
  const renderSend = (): {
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
            doCheckAndShowGetCryptoModal: false
          })}
        />
      </FakeProviders>
    )
    const liveSlider = (): ReturnType<typeof rendered.UNSAFE_getByType> =>
      rendered
        .UNSAFE_queryAllByType(SafeSlider)
        .find(slider => slider.props.disabled !== true) ??
      (() => {
        throw new Error('No live slider')
      })()
    return {
      shows: text =>
        JSON.stringify(rendered.toJSON()).includes(JSON.stringify(text)),
      errorCards: () => rendered.UNSAFE_queryAllByType(ErrorCard).length,
      sliderLive: () =>
        rendered
          .UNSAFE_queryAllByType(SafeSlider)
          .some(slider => slider.props.disabled !== true),
      sliderLocked: () =>
        rendered
          .UNSAFE_queryAllByType(SafeSlider)
          .some(slider => slider.props.lockedText != null),
      slide: async () => {
        const slider = liveSlider()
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
    expect(resetSlider).not.toHaveBeenCalled()
    expect(scene.sliderLocked()).toBe(true)
    scene.unmount()
  })
})
