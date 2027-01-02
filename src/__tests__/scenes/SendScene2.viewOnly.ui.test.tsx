import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyWallet,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld
} from 'edge-core-js'
import * as React from 'react'

import { EdgeAnim } from '../../components/common/EdgeAnim'
import { SendScene2 } from '../../components/scenes/SendScene2'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { lstrings } from '../../locales/strings'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

jest.useRealTimers()
// Core runs for real here, and `settleInAct` alone may wait ten seconds:
jest.setTimeout(30000)

let contexts: EdgeContext[] = []
let sharer: EdgeAccount
let receiver: EdgeAccount
let fullWallet: EdgeCurrencyWallet

beforeAll(async () => {
  addEdgeCorePlugins({ bitcoin: makeFakePlugin(btcCurrencyInfo) })
  lockEdgeCorePlugins()

  const world = await makeFakeEdgeWorld([], {})
  const makeAccount = async (username: string): Promise<EdgeAccount> => {
    const context = await world.makeEdgeContext({
      apiKey: '',
      appId: '',
      plugins: { bitcoin: true }
    })
    contexts.push(context)
    return await context.createAccount({ username, pin: '1234' })
  }
  sharer = await makeAccount('sharer')
  receiver = await makeAccount('receiver')
  fullWallet = await sharer.createCurrencyWallet('wallet:bitcoin')
})

afterAll(async () => {
  await Promise.all(
    contexts.map(async context => {
      await context.close()
    })
  )
  contexts = []
})

/** Sends the full wallet to the other account, like the share flow does. */
async function share(mode: 'viewOnly' | 'spend'): Promise<void> {
  const pending = await receiver.requestWalletShare()
  const done = new Promise<void>((resolve, reject) => {
    pending.watch('state', state => {
      if (state === 'done') resolve()
      if (state === 'error') reject(pending.error as Error)
    })
  })
  await sharer.approveWalletShare(pending.id, [
    { walletId: fullWallet.id, mode }
  ])
  await done
}

/** Waits in act scopes, for up to ten seconds, until `done` holds. */
async function settleInAct(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 10000
  while (!done() && Date.now() < deadline) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
  expect(done()).toBe(true)
}

interface RenderedSend {
  /** Whether the warning comes before the recipient, clear of the slider. */
  warnsFirst: () => boolean
  showsWarning: () => boolean
  slider: () => React.ComponentProps<typeof SafeSlider>
  /** The animations of the warning. */
  warningAnims: () => unknown[]
  unmount: () => void
}

function renderSend(account: EdgeAccount): RenderedSend {
  const state: FakeState = { ...fakeRootState, core: { account } }
  const rendered = render(
    <FakeProviders initialState={state}>
      <SendScene2
        {...fakeEdgeAppSceneProps('send2', {
          walletId: fullWallet.id,
          tokenId: null,
          spendInfo: {
            tokenId: null,
            spendTargets: [{ publicAddress: 'somewhere', nativeAmount: '1234' }]
          },
          doCheckAndShowGetCryptoModal: false
        })}
      />
    </FakeProviders>
  )
  return {
    warnsFirst: () => {
      const text = JSON.stringify(rendered.toJSON())
      const warning = text.indexOf(lstrings.send_view_only_warning)
      return warning >= 0 && warning < text.indexOf('somewhere')
    },
    showsWarning: () =>
      rendered.queryByText(lstrings.send_view_only_warning) != null,
    slider: () =>
      rendered.UNSAFE_getByType(SafeSlider).props as React.ComponentProps<
        typeof SafeSlider
      >,
    warningAnims: () => {
      const card = rendered
        .UNSAFE_getAllByType(EdgeAnim)
        .map(anim => anim.props)
        .find(
          ({ children }) =>
            children?.props?.body === lstrings.send_view_only_warning
        )
      return [card?.enter, card?.exit]
    },
    unmount: () => {
      rendered.unmount()
    }
  }
}

describe('SendScene2 with a view-only wallet', () => {
  it('shows no warning when the wallet can sign', async () => {
    const scene = renderSend(sharer)
    await settleInAct(() => !scene.slider().disabled)

    expect(scene.showsWarning()).toBe(false)
    expect(scene.slider().disabledText).toBeUndefined()
    scene.unmount()
  })

  it('warns and disables the slider until the wallet can sign', async () => {
    await share('viewOnly')
    const wallet = await receiver.waitForCurrencyWallet(fullWallet.id)
    expect(wallet.canSign).toBe(false)

    const scene = renderSend(receiver)
    expect(scene.showsWarning()).toBe(true)
    expect(scene.warnsFirst()).toBe(true)
    const anims = scene.warningAnims()

    // The same transaction leaves the other account's slider enabled:
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 1500))
    })
    expect(scene.showsWarning()).toBe(true)
    expect(scene.slider().disabled).toBe(true)
    // Another object here would build a new animation for each render:
    scene.warningAnims().forEach((anim, i) => {
      expect(anim).toBe(anims[i])
    })
    expect(scene.slider().disabledText).toBe(
      lstrings.wallet_share_mode_view_only
    )

    // The owner shares it again with spending while the scene is open:
    await act(async () => {
      await share('spend')
    })
    await settleInAct(() => !scene.showsWarning() && !scene.slider().disabled)
    expect(scene.slider().disabledText).toBeUndefined()
    scene.unmount()
  })
})
