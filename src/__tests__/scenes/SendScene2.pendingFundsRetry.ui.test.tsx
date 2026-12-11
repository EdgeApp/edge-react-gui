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
  makeFakeEdgeWorld,
  PendingFundsError
} from 'edge-core-js'
import * as React from 'react'

import {
  SendScene2,
  type SendScene2Params
} from '../../components/scenes/SendScene2'
import { Airship } from '../../components/services/AirshipInstance'
import { PENDING_FUNDS_RETRY_MS } from '../../hooks/usePendingFundsRetry'
import { lstrings } from '../../locales/strings'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'
import { zecCurrencyInfo } from '../../util/fake/fakeZecInfo'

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
 * its refusals carry.
 */
let makeSpendCalls = 0
let makeSpendRefusals: string[] = []
/** The amount each build asked for. */
let builtAmounts: Array<string | undefined> = []
/** Holds the answer to a maximum-amount request until it resolves. */
let maxSpendableGate: Promise<void> = Promise.resolve()
const basePlugin = makeFakePlugin(zecCurrencyInfo)
const refusingPlugin: EdgeCurrencyPlugin = {
  ...basePlugin,
  async makeCurrencyEngine(walletInfo, opts) {
    const engine = await basePlugin.makeCurrencyEngine(walletInfo, opts)
    const makeSpend = engine.makeSpend.bind(engine)
    const refusingMakeSpend: EdgeCurrencyEngine['makeSpend'] = async (
      spendInfo,
      opts
    ) => {
      ++makeSpendCalls
      builtAmounts.push(spendInfo.spendTargets[0].nativeAmount)
      const refusal = makeSpendRefusals.shift()
      if (refusal != null) throw new PendingFundsError(refusal)
      return await makeSpend(spendInfo, opts)
    }
    return Object.assign(engine, {
      makeSpend: refusingMakeSpend,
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

describe('SendScene2 after a wallet finishes syncing', () => {
  it('builds again on its own when the engine refuses as not yet spendable', async () => {
    makeSpendCalls = 0
    makeSpendRefusals = [REFUSAL]
    const rendered = renderSend()

    await settleInAct(() => makeSpendCalls > 0, 4000)
    await settleInAct(() => rendered.queryByText(REFUSAL) != null, 2000)
    expect(rendered.queryByText(REFUSAL)).not.toBe(null)

    // No edit from the user: the scene asks the engine again by itself.
    await settleInAct(() => makeSpendCalls > 1, 8000)
    expect(makeSpendCalls).toBe(2)
    await settleInAct(() => rendered.queryByText(REFUSAL) == null, 2000)
    expect(rendered.queryByText(REFUSAL)).toBe(null)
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
})
