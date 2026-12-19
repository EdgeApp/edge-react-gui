import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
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
  makeFakeEdgeWorld
} from 'edge-core-js'
import * as React from 'react'

import { SendScene2 } from '../../components/scenes/SendScene2'
import { lstrings } from '../../locales/strings'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'

jest.useRealTimers()

/**
 * Stands in for the sync gate, so a test decides when the wallet finishes
 * syncing. Flipping `mockSyncBlocked` and calling `mockNotify` re-renders
 * every mounted reader, as a sync status change does.
 */
let mockSyncBlocked = true
const mockListeners = new Set<() => void>()
const mockNotify = (): void => {
  for (const listener of mockListeners) listener()
}
const mockHooks = {
  useSyncBlockedSpend(): boolean {
    const [, rerender] = React.useState([])
    React.useEffect(() => {
      const listener = (): void => {
        rerender([])
      }
      mockListeners.add(listener)
      return () => {
        mockListeners.delete(listener)
      }
    }, [])
    return mockSyncBlocked
  }
}
jest.mock('../../hooks/useSyncBlockedSpend', () => ({
  useSyncBlockedSpend: () => mockHooks.useSyncBlockedSpend()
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

/**
 * The fake Bitcoin plugin, counting the transactions its engine is asked to
 * build. Core wallets are frozen, so the count lives on the engine.
 */
let makeSpendCalls = 0
const basePlugin = makeFakePlugin(btcCurrencyInfo)
const countingPlugin: EdgeCurrencyPlugin = {
  ...basePlugin,
  async makeCurrencyEngine(walletInfo, opts) {
    const engine = await basePlugin.makeCurrencyEngine(walletInfo, opts)
    const makeSpend = engine.makeSpend.bind(engine)
    const countedMakeSpend: EdgeCurrencyEngine['makeSpend'] = async (
      spendInfo,
      opts
    ) => {
      ++makeSpendCalls
      return await makeSpend(spendInfo, opts)
    }
    return Object.assign(engine, { makeSpend: countedMakeSpend })
  }
}

let context: EdgeContext | undefined
let account: EdgeAccount | undefined
let btcWallet: EdgeCurrencyWallet | undefined

beforeAll(async () => {
  const dump = asUserDump(fakeUser)
  addEdgeCorePlugins({ bitcoin: countingPlugin })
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

describe('SendScene2 while the wallet syncs', () => {
  it('holds the send until the sync completes, then re-arms in place', async () => {
    if (btcWallet == null) throw new Error('No wallet')

    const rootState: FakeState = {
      ...fakeRootState,
      core: { account }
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
                { publicAddress: 'some pub address', nativeAmount: '1234' }
              ]
            },
            doCheckAndShowGetCryptoModal: false
          })}
        />
      </FakeProviders>
    )
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
    })

    expect(rendered.queryByText(lstrings.wallet_sync_blocked_title)).not.toBe(
      null
    )
    expect(rendered.queryByText(lstrings.wallet_sync_blocked_slider)).not.toBe(
      null
    )
    expect(makeSpendCalls).toBe(0)

    mockSyncBlocked = false
    act(() => {
      mockNotify()
    })
    // The fake core answers makeSpend on its own promise chain, and only an
    // act scope that closes over it delivers the result:
    const deadline = Date.now() + 4000
    const hasBuilt = (): boolean => makeSpendCalls > 0
    while (!hasBuilt() && Date.now() < deadline) {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    }

    expect(rendered.queryByText(lstrings.wallet_sync_blocked_title)).toBe(null)
    expect(rendered.queryByText(lstrings.wallet_sync_blocked_slider)).toBe(null)
    expect(makeSpendCalls).toBeGreaterThan(0)
    rendered.unmount()
  })
})
