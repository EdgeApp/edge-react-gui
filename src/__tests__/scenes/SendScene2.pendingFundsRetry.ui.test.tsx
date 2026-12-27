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
  InsufficientFundsError,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld,
  NoAmountSpecifiedError,
  PendingFundsError
} from 'edge-core-js'
import * as React from 'react'

import {
  SendScene2,
  type SendScene2Params
} from '../../components/scenes/SendScene2'
import { Airship } from '../../components/services/AirshipInstance'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { AddressTile2 } from '../../components/tiles/AddressTile2'
import { PENDING_FUNDS_RETRY_MS } from '../../hooks/usePendingFundsRetry'
import { lstrings } from '../../locales/strings'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'
import { zecCurrencyInfo } from '../../util/fake/fakeZecInfo'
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

const REFUSAL = 'Funds are not spendable yet'

/**
 * A Zcash engine that refuses as not yet spendable, as a wallet that has just
 * finished syncing can, and counts every build. Each test queues the messages
 * its refusals carry; an empty one asks the app for its own copy.
 */
let makeSpendCalls = 0
let makeSpendRefusals: string[] = []
let broadcastRefusals: string[] = []
/** Other errors the next broadcasts throw, in order. */
let broadcastErrors: Error[] = []
/** Other errors the next builds throw, in order. */
let makeSpendErrors: Error[] = []
/** The amount each build asked for. */
let builtAmounts: Array<string | undefined> = []
/** Holds the answer to each build until it resolves. */
let makeSpendGate: Promise<void> = Promise.resolve()
/** Holds the answer to a maximum-amount request until it resolves. */
let maxSpendableGate: Promise<void> = Promise.resolve()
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
      builtAmounts.push(spendInfo.spendTargets[0].nativeAmount)
      await makeSpendGate
      const refusal = makeSpendRefusals.shift()
      if (refusal != null) throw new PendingFundsError(refusal)
      const error = makeSpendErrors.shift()
      if (error != null) throw error
      return await makeSpend(spendInfo, opts)
    }
    const refusingBroadcastTx: EdgeCurrencyEngine['broadcastTx'] = async (
      transaction,
      opts
    ) => {
      const refusal = broadcastRefusals.shift()
      if (refusal != null) throw new PendingFundsError(refusal)
      const error = broadcastErrors.shift()
      if (error != null) throw error
      return await broadcastTx(transaction, opts)
    }
    return Object.assign(engine, {
      makeSpend: refusingMakeSpend,
      broadcastTx: refusingBroadcastTx,
      getMaxSpendable: async () => {
        await maxSpendableGate
        return '5000'
      }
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
function renderSend(
  params: Partial<SendScene2Params> = {}
): ReturnType<typeof render> {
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
          doCheckAndShowGetCryptoModal: false,
          ...params
        })}
      />
    </FakeProviders>
  )
}

interface AmountModalProps {
  onAmountsChanged: (amounts: {
    nativeAmount: string
    exchangeAmount: string
    fiatAmount: string
    fieldChanged: 'crypto' | 'fiat'
  }) => void
  onMaxSet: () => void
}

/** Presses the amount row, and returns the callbacks its modal receives. */
async function openAmountModal(
  rendered: ReturnType<typeof render>
): Promise<AmountModalProps> {
  let modalProps: AmountModalProps | undefined
  const show = jest
    .spyOn(Airship, 'show')
    .mockImplementationOnce(
      async (renderModal: (bridge: never) => React.ReactNode) => {
        const modal = renderModal(
          undefined as never
        ) as React.ReactElement<AmountModalProps>
        modalProps = modal.props
      }
    )
  const [amountRow] = rendered
    .UNSAFE_getAllByProps({ title: lstrings.fio_request_amount })
    .filter(node => typeof node.props.onPress === 'function')
  await act(async () => {
    amountRow.props.onPress()
  })
  show.mockRestore()
  if (modalProps == null) throw new Error('No amount modal')
  return modalProps
}

/** Waits for the slider to arm, and completes it. */
async function slideToSend(rendered: ReturnType<typeof render>): Promise<void> {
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

  it('keeps the expiry card up once the payment request expires', async () => {
    makeSpendCalls = 0
    makeSpendRefusals = [REFUSAL, REFUSAL]
    const expired = lstrings.send_address_expired_error_message
    const rendered = renderSend({
      isoExpireDate: new Date(Date.now() + 2000).toISOString()
    })
    await settleInAct(() => rendered.queryByText(REFUSAL) != null, 4000)
    await settleInAct(() => rendered.queryByText(expired) != null, 4000)
    expect(rendered.queryByText(expired)).not.toBe(null)

    // Past the time the refusal's retry was due:
    await settleInAct(() => makeSpendCalls > 1, PENDING_FUNDS_RETRY_MS + 500)
    expect(makeSpendCalls).toBe(1)
    expect(rendered.queryByText(expired)).not.toBe(null)
    rendered.unmount()
  }, 30000)

  it('keeps an amount typed while the maximum is still being worked out', async () => {
    makeSpendRefusals = []
    let openGate: () => void = () => {}
    maxSpendableGate = new Promise(resolve => {
      openGate = resolve
    })
    const rendered = renderSend()
    const { onAmountsChanged, onMaxSet } = await openAmountModal(rendered)

    builtAmounts = []
    await act(async () => {
      onMaxSet()
    })
    await act(async () => {
      onAmountsChanged({
        nativeAmount: '777',
        exchangeAmount: '',
        fiatAmount: '',
        fieldChanged: 'crypto'
      })
    })
    openGate()
    await settleInAct(() => builtAmounts.length > 0, 4000)
    expect(builtAmounts).toEqual(['777'])
    rendered.unmount()
  }, 30000)

  it('logs each new build failure once, without the RPC key', async () => {
    const rpcError = new Error('No reply from https://rpc.example.com/v2/KEY')
    const rpcLog = [
      'SendScene2 makeSpend failed (zcash): Error: No reply from https://rpc.example.com'
    ]
    const logActivity = jest
      .spyOn(logger, 'logActivity')
      .mockImplementation(() => undefined)
    const spendLogs = (): unknown[] =>
      logActivity.mock.calls.filter(
        ([message]) =>
          typeof message === 'string' &&
          message.startsWith('SendScene2 makeSpend failed')
      )
    makeSpendCalls = 0
    makeSpendRefusals = []
    makeSpendErrors = [rpcError]
    maxSpendableGate = Promise.resolve()
    const rendered = renderSend()
    await settleInAct(() => spendLogs().length > 0, 4000)
    expect(spendLogs()).toEqual([rpcLog])

    const { onAmountsChanged } = await openAmountModal(rendered)
    let typed = 1000
    /** Types a new amount, and waits until its build has settled. */
    const buildAgain = async (error?: Error): Promise<void> => {
      makeSpendErrors = error == null ? [] : [error]
      const calls = makeSpendCalls
      await act(async () => {
        onAmountsChanged({
          nativeAmount: String(++typed),
          exchangeAmount: '',
          fiatAmount: '',
          fieldChanged: 'crypto'
        })
      })
      await settleInAct(() => makeSpendCalls > calls, 4000)
      expect(makeSpendCalls).toBe(calls + 1)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
      })
    }

    // The same failure again adds nothing:
    await buildAgain(rpcError)
    expect(spendLogs()).toEqual([rpcLog])

    // A build that worked logs how often it failed, and it is news again:
    const repeatLog = [
      'SendScene2 makeSpend failed 2 times in all (zcash): Error: No reply from https://rpc.example.com'
    ]
    await buildAgain()
    expect(spendLogs()).toEqual([rpcLog, repeatLog])
    await buildAgain(rpcError)
    expect(spendLogs()).toEqual([rpcLog, repeatLog, rpcLog])

    // The scene explains these in full:
    await buildAgain(new InsufficientFundsError({ tokenId: null }))
    await buildAgain(new NoAmountSpecifiedError())
    await buildAgain(new Error('Unexpected pending transactions'))
    expect(spendLogs()).toEqual([rpcLog, repeatLog, rpcLog])

    // Leaving the scene logs the count of a failure still repeating:
    await buildAgain(rpcError)
    rendered.unmount()
    expect(spendLogs()).toEqual([rpcLog, repeatLog, rpcLog, repeatLog])
    logActivity.mockRestore()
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
    await slideToSend(rendered)

    await settleInAct(() => rendered.queryByText(notSpendable) != null, 2000)
    expect(rendered.queryByText(notSpendable)).not.toBe(null)
    expect(broadcastRefusals).toEqual([])
    rendered.unmount()
  }, 30000)

  it('keeps the RPC key out of the log of a failed broadcast', async () => {
    makeSpendRefusals = []
    makeSpendErrors = []
    broadcastRefusals = []
    broadcastErrors = [
      new Error('No reply from https://rpc.example.com/v2/KEY')
    ]
    const logActivity = jest
      .spyOn(logger, 'logActivity')
      .mockImplementation(() => undefined)
    const consoleLog = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined)
    const rendered = renderSend()
    await slideToSend(rendered)

    const logged = [...logActivity.mock.calls, ...consoleLog.mock.calls]
      .map(args => args.map(String).join(' '))
      .filter(line => line.includes('rpc.example.com'))
    expect(logged.length).toBe(1)
    expect(logged[0]).not.toContain('KEY')
    // The stack is what locates an unexpected failure:
    expect(logged[0]).toMatch(/\n\s+at /)
    consoleLog.mockRestore()
    logActivity.mockRestore()
    rendered.unmount()
  }, 30000)

  it('drops a refusal that arrives after the address is removed', async () => {
    makeSpendCalls = 0
    makeSpendRefusals = [REFUSAL]
    makeSpendErrors = []
    let openGate: () => void = () => {}
    makeSpendGate = new Promise(resolve => {
      openGate = resolve
    })
    const rendered = renderSend()
    await settleInAct(() => makeSpendCalls > 0, 4000)
    const tile = rendered.UNSAFE_getByType(AddressTile2)
    await act(async () => {
      tile.props.resetSendTransaction()
    })
    openGate()
    await settleInAct(() => rendered.queryByText(REFUSAL) != null, 500)

    expect(makeSpendRefusals).toEqual([])
    expect(rendered.queryByText(REFUSAL)).toBe(null)
    makeSpendGate = Promise.resolve()
    rendered.unmount()
  }, 30000)
})
