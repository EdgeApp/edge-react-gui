import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import {
  type EdgeAccount,
  type EdgeContext,
  type EdgeCorePlugins,
  type EdgeCurrencyEngine,
  PendingFundsError
} from 'edge-core-js'
import * as React from 'react'

import { AlertCardUi4 } from '../../components/cards/AlertCard'
import { SendScene2 } from '../../components/scenes/SendScene2'
import { lstrings } from '../../locales/strings'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { loginFakeUser } from '../../util/fake/fakeLogin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

jest.useRealTimers()

let context: EdgeContext | undefined
let account: EdgeAccount | undefined
let walletId = ''

/** Holds back the engine's `makeSpend` reply. */
let openSpendGate = (): void => {}
const spendGate = new Promise<void>(resolve => {
  openSpendGate = resolve
})

beforeAll(async () => {
  const plugin = makeFakePlugin(ethCurrencyInfo)
  const plugins: EdgeCorePlugins = {
    ethereum: {
      ...plugin,
      async makeCurrencyEngine(walletInfo, opts): Promise<EdgeCurrencyEngine> {
        const engine = await plugin.makeCurrencyEngine(walletInfo, opts)
        return Object.assign(engine, {
          makeSpend: async () => {
            await spendGate
            throw new PendingFundsError('Unexpected pending transactions')
          }
        })
      }
    }
  }
  const login = await loginFakeUser(plugins, 'wallet:ethereum')
  account = login.account
  context = login.context
  walletId = login.walletId
})

afterAll(async () => {
  await context?.close()
})

/** Lets timers and promise chains run for a while inside an act scope. */
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

describe('SendScene2 pending transaction warning', () => {
  it('names the Full Resync menu item', async () => {
    const state: FakeState = { ...fakeRootState, core: { account } }
    const rendered = render(
      <FakeProviders initialState={state}>
        <SendScene2
          {...fakeEdgeAppSceneProps('send2', {
            walletId,
            tokenId: null,
            spendInfo: {
              tokenId: null,
              spendTargets: [
                {
                  publicAddress: '0xF0825Aec2c79189C6bB1FEe9293F9478103c9B9e',
                  nativeAmount: '1234'
                }
              ]
            },
            doCheckAndShowGetCryptoModal: false
          })}
        />
      </FakeProviders>
    )
    const findMessage = (): unknown =>
      rendered
        .UNSAFE_queryAllByType(AlertCardUi4)
        .find(
          card => card.props.title === lstrings.pending_transaction_modal_title
        )?.props.body

    // On opening, the scene also looks for pending rows in the transaction
    // list, which is empty here. Let that finish before the send fails:
    await wait(100)
    expect(findMessage()).toBe(undefined)
    openSpendGate()

    const deadline = Date.now() + 4000
    while (findMessage() == null && Date.now() < deadline) {
      await wait(20)
    }

    const message = String(findMessage())
    process.stdout.write(`Send scene warning card: ${message}\n`)
    expect(rendered.queryByText(message)).not.toBeNull()
    expect(message).toContain("use Full Resync from the wallet's menu")
    rendered.unmount()
  })
})
