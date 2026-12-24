import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import { asDate, asObject, asOptional, asString, asUnknown } from 'cleaners'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyEngine,
  type EdgeCurrencyInfo,
  type EdgeCurrencyPlugin,
  type EdgeCurrencyWallet,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld,
  PendingFundsError
} from 'edge-core-js'
import * as React from 'react'

import { SendScene2 } from '../../components/scenes/SendScene2'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { lstrings } from '../../locales/strings'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'
import * as logger from '../../util/logger'

jest.useRealTimers()

// The wallet reads as synced, so only the engine's refusal holds the send:
jest.mock('../../hooks/useSyncBlockedSpend', () => ({
  useSyncBlockedSpend: () => false
}))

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

const zecCurrencyInfo: EdgeCurrencyInfo = {
  ...btcCurrencyInfo,
  assetDisplayName: 'Zcash',
  chainDisplayName: 'Zcash',
  currencyCode: 'ZEC',
  displayName: 'Zcash',
  pluginId: 'zcash',
  walletType: 'wallet:zcash',
  denominations: [{ name: 'ZEC', multiplier: '100000000', symbol: 'Z' }],
  defaultSettings: {
    customFeeSettings: [],
    publicAddress: 't1Zcash111111111111111111111111111',
    networkFee: '400',
    parentNetworkFee: '',
    balances: { ZEC: '10' }
  },
  metaTokens: []
}

const REFUSAL = 'Funds are not spendable yet'

/**
 * A Zcash engine that refuses as not yet spendable, as a wallet that has just
 * finished syncing can, and counts every build. Each test queues the messages
 * its refusals carry; an empty one asks the app for its own copy.
 */
let makeSpendCalls = 0
let makeSpendRefusals: string[] = []
let broadcastRefusals: string[] = []
const basePlugin = makeFakePlugin(zecCurrencyInfo)
const refusingPlugin: EdgeCurrencyPlugin = {
  ...basePlugin,
  async makeCurrencyEngine(walletInfo, opts) {
    const engine = await basePlugin.makeCurrencyEngine(walletInfo, opts)
    const makeSpend = engine.makeSpend.bind(engine)
    const broadcastTx = engine.broadcastTx.bind(engine)
    const refusingMakeSpend: EdgeCurrencyEngine['makeSpend'] = async (
      spendInfo,
      opts
    ) => {
      ++makeSpendCalls
      const refusal = makeSpendRefusals.shift()
      if (refusal != null) throw new PendingFundsError(refusal)
      return await makeSpend(spendInfo, opts)
    }
    const refusingBroadcastTx: EdgeCurrencyEngine['broadcastTx'] = async (
      transaction,
      opts
    ) => {
      const refusal = broadcastRefusals.shift()
      if (refusal != null) throw new PendingFundsError(refusal)
      return await broadcastTx(transaction, opts)
    }
    return Object.assign(engine, {
      makeSpend: refusingMakeSpend,
      broadcastTx: refusingBroadcastTx
    })
  }
}

let context: EdgeContext | undefined
let account: EdgeAccount | undefined
let zecWallet: EdgeCurrencyWallet | undefined

beforeAll(async () => {
  const dump = asUserDump(fakeUser)
  addEdgeCorePlugins({ zcash: refusingPlugin })
  lockEdgeCorePlugins()

  const world = await makeFakeEdgeWorld([dump.data], {})
  context = await world.makeEdgeContext({
    apiKey: '',
    appId: '',
    plugins: { zcash: true }
  })
  account = await context.loginWithKey('bob', dump.loginKey)
  zecWallet = await account.createCurrencyWallet('wallet:zcash', {
    fiatCurrencyCode: 'iso:USD'
  })
})

afterAll(async () => {
  await context?.close()
})

/** Waits in act scopes, up to `ms`, until `done` holds. */
async function settleInAct(done: () => boolean, ms: number): Promise<void> {
  const deadline = Date.now() + ms
  while (!done() && Date.now() < deadline) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
}

/** Renders a 1234-zatoshi send from the Zcash wallet. */
function renderSend(): ReturnType<typeof render> {
  if (zecWallet == null) throw new Error('No wallet')
  const rootState: FakeState = {
    ...fakeRootState,
    core: { account }
  }
  return render(
    <FakeProviders initialState={rootState}>
      <SendScene2
        {...fakeEdgeAppSceneProps('send2', {
          walletId: zecWallet.id,
          tokenId: null,
          spendInfo: {
            tokenId: null,
            spendTargets: [
              { publicAddress: 'some pub address', nativeAmount: '1234' }
            ]
          },
          doCheckAndShowGetCryptoModal: false
        })}
      />
    </FakeProviders>
  )
}

describe('SendScene2 after a wallet finishes syncing', () => {
  it('builds again on its own when the engine refuses as not yet spendable', async () => {
    makeSpendCalls = 0
    makeSpendRefusals = [REFUSAL]
    const logActivity = jest
      .spyOn(logger, 'logActivity')
      .mockImplementation(() => undefined)
    const rendered = renderSend()

    await settleInAct(() => makeSpendCalls > 0, 4000)
    await settleInAct(() => rendered.queryByText(REFUSAL) != null, 2000)
    expect(rendered.queryByText(REFUSAL)).not.toBe(null)

    // No edit from the user: the scene asks the engine again by itself.
    await settleInAct(() => makeSpendCalls > 1, 8000)
    expect(makeSpendCalls).toBe(2)
    await settleInAct(() => rendered.queryByText(REFUSAL) == null, 2000)
    expect(rendered.queryByText(REFUSAL)).toBe(null)

    // The refusal reaches the log once, with the chain and the error name:
    const spendLogs = logActivity.mock.calls.filter(
      ([message]) =>
        typeof message === 'string' &&
        message.startsWith('SendScene2 makeSpend failed')
    )
    expect(spendLogs).toEqual([
      [`SendScene2 makeSpend failed (zcash): PendingFundsError: ${REFUSAL}`]
    ])
    logActivity.mockRestore()
    rendered.unmount()
  }, 30000)

  it('shows the not-spendable copy for a build refused without a message', async () => {
    makeSpendCalls = 0
    makeSpendRefusals = ['']
    const notSpendable = lstrings.send_funds_not_spendable_error_message
    const rendered = renderSend()

    await settleInAct(() => rendered.queryByText(notSpendable) != null, 4000)
    expect(rendered.queryByText(notSpendable)).not.toBe(null)
    rendered.unmount()
  }, 30000)

  it('shows the not-spendable copy for a broadcast refused without a message', async () => {
    makeSpendCalls = 0
    makeSpendRefusals = []
    broadcastRefusals = ['']
    const notSpendable = lstrings.send_funds_not_spendable_error_message
    const rendered = renderSend()
    const liveSlider = ():
      | ReturnType<typeof rendered.UNSAFE_getByType>
      | undefined =>
      rendered
        .UNSAFE_queryAllByType(SafeSlider)
        .find(slider => slider.props.disabled !== true)

    await settleInAct(() => liveSlider() != null, 4000)
    const slider = liveSlider()
    if (slider == null) throw new Error('No live slider')
    await act(async () => {
      await slider.props.onSlidingComplete(() => {})
    })

    await settleInAct(() => rendered.queryByText(notSpendable) != null, 2000)
    expect(rendered.queryByText(notSpendable)).not.toBe(null)
    expect(broadcastRefusals).toEqual([])
    rendered.unmount()
  }, 30000)
})
