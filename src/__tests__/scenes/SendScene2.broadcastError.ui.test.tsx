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
import { act, fireEvent, render } from '@testing-library/react-native'
import { asDate, asObject, asOptional, asString, asUnknown } from 'cleaners'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyEngine,
  type EdgeCurrencyPlugin,
  type EdgeCurrencyWallet,
  type EdgeTransaction,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld
} from 'edge-core-js'
import * as React from 'react'

import * as DeviceSettingsActions from '../../actions/DeviceSettingsActions'
import { AlertCardUi4 } from '../../components/cards/AlertCard'
import { SendScene2 } from '../../components/scenes/SendScene2'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { lstrings } from '../../locales/strings'
import { asDeviceSettings } from '../../types/types'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'

jest.useRealTimers()

const RAW_ERROR = 'No addresses to process'
const SLIDER_ID = 'confirmSliderThumb'
const ADDRESS = '32HtSR38USjuD4iaTbEhD566m5DGon7tuD'

/** What the fake engine does with a broadcast and the save that follows it. */
const fakeEngine: {
  broadcasts: number
  broadcastError?: Error
  saveError?: Error
} = { broadcasts: 0 }

const makeFailingPlugin = (): EdgeCurrencyPlugin => {
  const plugin = makeFakePlugin(btcCurrencyInfo)
  return {
    ...plugin,
    async makeCurrencyEngine(walletInfo, opts): Promise<EdgeCurrencyEngine> {
      const engine = await plugin.makeCurrencyEngine(walletInfo, opts)
      return Object.assign(engine, {
        async broadcastTx(
          transaction: EdgeTransaction
        ): Promise<EdgeTransaction> {
          ++fakeEngine.broadcasts
          if (fakeEngine.broadcastError != null) throw fakeEngine.broadcastError
          return transaction
        },
        async saveTx(): Promise<void> {
          if (fakeEngine.saveError != null) throw fakeEngine.saveError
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
let wallet: EdgeCurrencyWallet | undefined

beforeAll(async () => {
  const dump = asUserDump(fakeUser)
  addEdgeCorePlugins({ bitcoin: makeFailingPlugin() })
  lockEdgeCorePlugins()

  const world = await makeFakeEdgeWorld([dump.data], {})
  context = await world.makeEdgeContext({
    apiKey: '',
    appId: '',
    plugins: { bitcoin: true }
  })
  account = await context.loginWithKey('bob', dump.loginKey)
  const walletInfo = account.getFirstWalletInfo('wallet:bitcoin')
  if (walletInfo == null) throw new Error('Unable to get wallet info')
  wallet = await account.waitForCurrencyWallet(walletInfo.id)
})

afterAll(async () => {
  await context?.close()
})

async function settleInAct(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 4000
  while (!done() && Date.now() < deadline) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
}

describe('SendScene2 broadcast errors', () => {
  beforeEach(() => {
    fakeEngine.broadcasts = 0
    fakeEngine.broadcastError = undefined
    fakeEngine.saveError = undefined
    // The button form of the slider shares its completion and lock logic, and
    // a test can press it where it cannot swipe:
    jest.spyOn(DeviceSettingsActions, 'getDeviceSettings').mockReturnValue({
      ...asDeviceSettings({}),
      slidersAsButtons: true
    })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  /**
   * Sends through the slider, waits for the error card, then presses the
   * slider again. Every case expects a single broadcast and a locked slider.
   */
  const sendAndFail = async (): Promise<ReturnType<typeof render>> => {
    if (wallet == null) throw new Error('No wallet')
    const state: FakeState = {
      ...fakeRootState,
      core: { account },
      ui: {
        ...fakeRootState.ui,
        settings: { ...fakeRootState.ui?.settings, developerModeOn: true }
      }
    }
    const rendered = render(
      <FakeProviders initialState={state}>
        <SendScene2
          {...fakeEdgeAppSceneProps('send2', {
            walletId: wallet.id,
            tokenId: null,
            doCheckAndShowGetCryptoModal: false,
            spendInfo: {
              tokenId: null,
              spendTargets: [
                {
                  publicAddress: ADDRESS,
                  nativeAmount: '1'
                }
              ]
            }
          })}
        />
      </FakeProviders>
    )
    const slider = (): React.ComponentProps<typeof SafeSlider> | undefined =>
      rendered.UNSAFE_queryAllByType(SafeSlider)[0]?.props as
        | React.ComponentProps<typeof SafeSlider>
        | undefined
    await settleInAct(() => slider()?.disabled === false)
    expect(slider()?.disabled).toBe(false)

    await act(async () => {
      fireEvent.press(rendered.getByTestId(SLIDER_ID))
    })
    await settleInAct(() => slider()?.lockedText != null)
    expect(fakeEngine.broadcasts).toBe(1)

    await act(async () => {
      fireEvent.press(rendered.getByTestId(SLIDER_ID))
    })
    expect(fakeEngine.broadcasts).toBe(1)
    expect(slider()?.lockedText).toBe(lstrings.send_confirmation_slider_locked)
    return rendered
  }

  it('says the transaction was broadcast when a later step fails', async () => {
    fakeEngine.saveError = new Error(RAW_ERROR)
    const rendered = await sendAndFail()

    expect(rendered.UNSAFE_getByType(AlertCardUi4).props).toMatchObject({
      type: 'warning',
      title: lstrings.send_broadcast_post_error_title,
      body: lstrings.send_broadcast_post_error_message
    })
    expect(
      rendered.queryByText(lstrings.send_broadcast_failure_title)
    ).toBeNull()

    expect(rendered.queryByText(RAW_ERROR)).toBeNull()
    fireEvent.press(rendered.getByText(lstrings.error_details_title))
    expect(rendered.queryByText(RAW_ERROR)).not.toBeNull()
    rendered.unmount()
  })

  it('says the status is unknown when the broadcast fails', async () => {
    fakeEngine.broadcastError = new Error(RAW_ERROR)
    const rendered = await sendAndFail()

    expect(rendered.UNSAFE_getByType(AlertCardUi4).props).toMatchObject({
      type: 'error',
      title: lstrings.send_broadcast_failure_title,
      body: lstrings.send_broadcast_failure_message
    })

    expect(rendered.queryByText(RAW_ERROR)).toBeNull()
    fireEvent.press(rendered.getByText(lstrings.error_details_title))
    expect(rendered.queryByText(RAW_ERROR)).not.toBeNull()
    rendered.unmount()
  })

  it('keeps the message of a rejection the engine names', async () => {
    const rejection = new Error('eos')
    rejection.name = 'ErrorEosInsufficientCpu'
    fakeEngine.broadcastError = rejection
    const rendered = await sendAndFail()

    expect(rendered.UNSAFE_getByType(AlertCardUi4).props).toMatchObject({
      type: 'error',
      title: lstrings.transaction_failure,
      body: lstrings.send_confirmation_eos_error_cpu
    })
    expect(rendered.queryByText(lstrings.error_details_title)).toBeNull()
    rendered.unmount()
  })
})
