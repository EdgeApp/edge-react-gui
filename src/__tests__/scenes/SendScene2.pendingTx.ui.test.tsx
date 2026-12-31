import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import { asDate, asObject, asOptional, asString, asUnknown } from 'cleaners'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyWallet,
  type EdgeTokenId,
  type EdgeTransaction,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld,
  PendingFundsError
} from 'edge-core-js'
import * as React from 'react'

import { EdgeRow } from '../../components/rows/EdgeRow'
import { SendScene2 } from '../../components/scenes/SendScene2'
import { Airship } from '../../components/services/AirshipInstance'
import { AddressTile2 } from '../../components/tiles/AddressTile2'
import { lstrings } from '../../locales/strings'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'
import { asHoudiniChains } from '../../util/houdiniChains'

jest.useRealTimers()

const ADDRESS = '0xF0825Aec2c79189C6bB1FEe9293F9478103c9B9e'
const USDT = 'dac17f958d2ee523a2206206994597c13d831ec7'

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
let ethWallet: EdgeCurrencyWallet
let btcWallet: EdgeCurrencyWallet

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
  if (btcInfo == null || ethInfo == null) throw new Error('No wallet')
  btcWallet = await account.waitForCurrencyWallet(btcInfo.id)
  ethWallet = await account.waitForCurrencyWallet(ethInfo.id)
})

afterAll(async () => {
  await context?.close()
})

const houdiniChains = asHoudiniChains({
  ethereum: {
    memoNeeded: false,
    addressValidation: '^(0x)[0-9A-Za-z]{40}$',
    coin: { hasSelfPrivate: true },
    tokens: {}
  }
})

/** Stands in for the engine and the core, whose own objects are read-only */
interface Backend {
  readTokenHistory: () => Promise<Array<Partial<EdgeTransaction>>>
  /** Throws while a transaction blocks the wallet */
  checkSpend: () => void
  spendCount: number
  quoteCount: number
}

const pendingRow: Partial<EdgeTransaction> = {
  txid: 'usdt',
  date: 1,
  isSend: true,
  confirmations: 'unconfirmed'
}

const makeBlockedBackend = (): Backend => ({
  readTokenHistory: async () => [pendingRow],
  checkSpend: () => {
    throw new PendingFundsError('Unexpected pending transactions')
  },
  spendCount: 0,
  quoteCount: 0
})

const settle = (backend: Backend): void => {
  backend.readTokenHistory = async () => [
    { ...pendingRow, confirmations: 'dropped' }
  ]
  backend.checkSpend = () => {}
}

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 60))
  })
}

const renderSend = (
  backend: Backend,
  opts: { stealth: boolean }
): {
  changeTxs: () => Promise<void>
  enterAddress: () => Promise<void>
  isWarned: () => boolean
  pickBitcoin: () => Promise<void>
  unmount: () => void
} => {
  const listeners = new Set<(txs: EdgeTransaction[]) => void>()
  const fakeWallet: EdgeCurrencyWallet = Object.create(ethWallet, {
    enabledTokenIds: { value: [USDT] },
    getTransactions: {
      value: async (params: { tokenId: EdgeTokenId }) =>
        params.tokenId === USDT ? await backend.readTokenHistory() : []
    },
    makeSpend: {
      value: async () => {
        ++backend.spendCount
        backend.checkSpend()
        return { nativeAmount: '-1', networkFee: '1', networkFees: [] }
      }
    },
    on: {
      value: (name: string, listener: () => void) => {
        if (name !== 'transactionsChanged') return () => {}
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
  })
  const fakeAccount: EdgeAccount = Object.create(account ?? null, {
    currencyWallets: {
      value: { [ethWallet.id]: fakeWallet, [btcWallet.id]: btcWallet }
    },
    fetchSwapQuotes: {
      value: async () => {
        ++backend.quoteCount
        backend.checkSpend()
        return []
      }
    }
  })
  const state: FakeState = {
    ...fakeRootState,
    core: { account: fakeAccount },
    ui: {
      ...fakeRootState.ui,
      houdiniChains,
      settings: {
        ...fakeRootState.ui?.settings,
        stealthSendEnabled: opts.stealth
      }
    }
  }
  const rendered = render(
    <FakeProviders initialState={state}>
      <SendScene2
        {...fakeEdgeAppSceneProps('send2', {
          walletId: ethWallet.id,
          tokenId: null,
          doCheckAndShowGetCryptoModal: false,
          // A send that starts with an address cannot become a private one:
          spendInfo: opts.stealth
            ? undefined
            : {
                tokenId: null,
                spendTargets: [{ publicAddress: ADDRESS, nativeAmount: '1' }]
              }
        })}
      />
    </FakeProviders>
  )
  return {
    changeTxs: async () => {
      await act(async () => {
        for (const listener of listeners) listener([])
      })
      await flush()
    },
    enterAddress: async () => {
      await act(async () => {
        const tile = rendered.UNSAFE_getByType(AddressTile2)
        await tile.props.onChangeAddress({
          // Over the private send minimum:
          parsedUri: {
            publicAddress: ADDRESS,
            nativeAmount: '1000000000000000000'
          },
          addressEntryMethod: 'other'
        })
      })
      await flush()
    },
    isWarned: () =>
      rendered.queryByText(lstrings.pending_transaction_modal_title) != null,
    pickBitcoin: async () => {
      jest.spyOn(Airship, 'show').mockImplementation(async () => ({
        type: 'wallet',
        walletId: btcWallet.id,
        tokenId: null
      }))
      const row = rendered
        .UNSAFE_getAllByType(EdgeRow)
        .find(
          candidate =>
            candidate.props.title === lstrings.send_scene_send_from_wallet
        )
      if (row == null) throw new Error('No source wallet row')
      await act(async () => {
        row.props.onPress?.()
      })
      await flush()
    },
    unmount: () => {
      rendered.unmount()
    }
  }
}

describe('SendScene2 pending transaction', () => {
  beforeEach(() => {
    // Agrees to the private send sheet:
    jest.spyOn(Airship, 'show').mockImplementation(async () => true)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('warns until the whole wallet settles, then builds the send once', async () => {
    const backend = makeBlockedBackend()
    const scene = renderSend(backend, { stealth: false })
    await flush()
    expect(scene.isWarned()).toBe(true)
    expect(backend.spendCount).toBe(1)

    // An unrelated change leaves the warning up:
    await scene.changeTxs()
    expect(scene.isWarned()).toBe(true)
    expect(backend.spendCount).toBe(1)

    settle(backend)
    await scene.changeTxs()
    expect(scene.isWarned()).toBe(false)
    expect(backend.spendCount).toBe(2)
    scene.unmount()
  })

  it('keeps the warning when a history cannot be read', async () => {
    const backend = makeBlockedBackend()
    const scene = renderSend(backend, { stealth: false })
    await flush()

    backend.readTokenHistory = async () => {
      throw new Error('No history')
    }
    await scene.changeTxs()
    expect(scene.isWarned()).toBe(true)
    expect(backend.spendCount).toBe(1)
    scene.unmount()
  })

  it('folds events that arrive during a check into one more check', async () => {
    const backend = makeBlockedBackend()
    const scene = renderSend(backend, { stealth: false })
    await flush()

    let readCount = 0
    let finishRead = (): void => {}
    backend.readTokenHistory = async () => {
      ++readCount
      await new Promise<void>(resolve => {
        finishRead = resolve
      })
      return [pendingRow]
    }
    await scene.changeTxs()
    await scene.changeTxs()
    await scene.changeTxs()
    expect(readCount).toBe(1)
    finishRead()
    await flush()
    expect(readCount).toBe(2)
    finishRead()
    await flush()
    expect(readCount).toBe(2)
    scene.unmount()
  })

  it('drops the warning with the wallet it belongs to', async () => {
    const backend = makeBlockedBackend()
    const scene = renderSend(backend, { stealth: false })
    await flush()

    // The check of the first wallet is still running at the switch:
    let finishRead = (): void => {}
    backend.readTokenHistory = async () => {
      await new Promise<void>(resolve => {
        finishRead = resolve
      })
      return [pendingRow]
    }
    await scene.changeTxs()
    await scene.pickBitcoin()
    expect(scene.isWarned()).toBe(false)
    finishRead()
    await flush()
    expect(scene.isWarned()).toBe(false)
    scene.unmount()
  })

  it('quotes a private send again once the wallet settles', async () => {
    const backend = makeBlockedBackend()
    const scene = renderSend(backend, { stealth: true })
    await flush()
    await scene.enterAddress()
    expect(backend.quoteCount).toBe(1)
    expect(scene.isWarned()).toBe(true)

    settle(backend)
    await scene.changeTxs()
    expect(scene.isWarned()).toBe(false)
    expect(backend.quoteCount).toBe(2)
    scene.unmount()
  })
})
