import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { act, render, type RenderAPI } from '@testing-library/react-native'
import { asDate, asObject, asOptional, asString, asUnknown } from 'cleaners'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyWallet,
  type EdgeTransaction,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld
} from 'edge-core-js'
import * as React from 'react'

import type {
  FlipInputModal2,
  FlipInputModalRef
} from '../../components/modals/FlipInputModal2'
import {
  SendScene2,
  type SendScene2Params
} from '../../components/scenes/SendScene2'
import { Airship } from '../../components/services/AirshipInstance'
import { EditableAmountTile } from '../../components/tiles/EditableAmountTile'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { avaxCurrencyInfo } from '../../util/fake/fakeAvaxInfo'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import fakeUser from '../../util/fake/fakeUserDump.json'

jest.useRealTimers()

let context: EdgeContext | undefined
let account: EdgeAccount | undefined

let btcWallet: EdgeCurrencyWallet | undefined

// For use later when we need tests that use EVM currencies
// let ethWallet: EdgeCurrencyWallet | undefined
// let avaxWallet: EdgeCurrencyWallet | undefined

const asFakeUser = asObject({
  username: asString,
  lastLogin: asOptional(asDate),
  loginId: asString,
  loginKey: asString,
  repos: asObject(asObject(asUnknown)),
  server: asUnknown
})

const asUserDump = asObject({
  loginKey: asString,
  data: asFakeUser
})

beforeAll(async () => {
  const dump = asUserDump(fakeUser)
  const loginKey = dump.loginKey
  const fakeUsers = [dump.data]

  const allPlugins = {
    bitcoin: makeFakePlugin(btcCurrencyInfo),
    ethereum: makeFakePlugin(ethCurrencyInfo),
    avalanche: makeFakePlugin(avaxCurrencyInfo)
  }

  addEdgeCorePlugins(allPlugins)
  lockEdgeCorePlugins()

  const world = await makeFakeEdgeWorld(fakeUsers, {})
  context = await world.makeEdgeContext({
    apiKey: '',
    appId: '',
    plugins: { bitcoin: true, ethereum: true, avalanche: true }
  })
  account = await context.loginWithKey('bob', loginKey)
  const btcInfo = account.getFirstWalletInfo('wallet:bitcoin')

  // For use later when we need tests that use EVM currencies
  // const ethInfo = await account.getFirstWalletInfo('wallet:ethereum')
  // const avaxInfo = await account.getFirstWalletInfo('wallet:avalanche')

  if (
    btcInfo == null
    // || ethInfo == null
    // || avaxInfo == null
  ) {
    console.error('Unable to get wallet infos')
    process.exit(-1)
  }
  btcWallet = await account.waitForCurrencyWallet(btcInfo.id)

  // For use later when we need tests that use EVM currencies
  // ethWallet = await account.waitForCurrencyWallet(ethInfo.id)
  // avaxWallet = await account.waitForCurrencyWallet(avaxInfo.id)
})

describe('SendScene2', () => {
  it('Render SendScene', () => {
    if (btcWallet == null) return

    const rootState: FakeState = { ...fakeRootState, core: { account } }

    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SendScene2
          {...fakeEdgeAppSceneProps('send2', {
            walletId: btcWallet.id,
            tokenId: null,
            doCheckAndShowGetCryptoModal: false
          })}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })
  it('1 spendTarget', () => {
    if (btcWallet == null) return

    const rootState: FakeState = { ...fakeRootState, core: { account } }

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

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })
  it('1 spendTarget with info tiles', () => {
    if (btcWallet == null) return

    const rootState: FakeState = { ...fakeRootState, core: { account } }

    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SendScene2
          {...fakeEdgeAppSceneProps('send2', {
            infoTiles: [
              { label: 'info tile label 1', value: 'info tile value 1' },
              { label: 'info tile label 2', value: 'info tile value 2' }
            ],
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

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })
  it('2 spendTargets', () => {
    if (btcWallet == null) return

    const rootState: FakeState = { ...fakeRootState, core: { account } }

    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SendScene2
          {...fakeEdgeAppSceneProps('send2', {
            walletId: btcWallet.id,
            tokenId: null,
            spendInfo: {
              tokenId: null,
              spendTargets: [
                { publicAddress: 'some pub address', nativeAmount: '1234' },
                { publicAddress: 'some pub address 2', nativeAmount: '12345' }
              ]
            },
            doCheckAndShowGetCryptoModal: false
          })}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('2 spendTargets hide tiles', () => {
    if (btcWallet == null) return

    const rootState: FakeState = { ...fakeRootState, core: { account } }

    const params: SendScene2Params = {
      hiddenFeaturesMap: { address: true },
      walletId: btcWallet.id,
      tokenId: null,
      spendInfo: {
        tokenId: null,
        spendTargets: [
          { publicAddress: 'some pub address', nativeAmount: '1234' },
          { publicAddress: 'some pub address 2', nativeAmount: '12345' }
        ]
      },
      doCheckAndShowGetCryptoModal: false
    }

    // Hide Address
    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SendScene2 {...fakeEdgeAppSceneProps('send2', params)} />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()

    // Hide Amount
    params.hiddenFeaturesMap = { amount: true }
    const rendered2 = render(
      <FakeProviders initialState={rootState}>
        <SendScene2 {...fakeEdgeAppSceneProps('send2', params)} />
      </FakeProviders>
    )
    expect(rendered2.toJSON()).toMatchSnapshot()

    // Hide Both
    params.hiddenFeaturesMap = { amount: true, address: true }
    const rendered3 = render(
      <FakeProviders initialState={rootState}>
        <SendScene2 {...fakeEdgeAppSceneProps('send2', params)} />
      </FakeProviders>
    )
    expect(rendered3.toJSON()).toMatchSnapshot()
  })

  it('2 spendTargets lock tiles', () => {
    if (btcWallet == null) return

    const rootState: FakeState = { ...fakeRootState, core: { account } }
    const params: SendScene2Params = {
      lockTilesMap: { address: true },
      walletId: btcWallet.id,
      tokenId: null,
      spendInfo: {
        tokenId: null,
        spendTargets: [
          { publicAddress: 'some pub address', nativeAmount: '1234' },
          { publicAddress: 'some pub address 2', nativeAmount: '12345' }
        ]
      },
      doCheckAndShowGetCryptoModal: false
    }

    // Lock Address
    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SendScene2 {...fakeEdgeAppSceneProps('send2', params)} />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()

    // Lock Amount
    params.lockTilesMap = { amount: true }
    const rendered2 = render(
      <FakeProviders initialState={rootState}>
        <SendScene2 {...fakeEdgeAppSceneProps('send2', params)} />
      </FakeProviders>
    )
    expect(rendered2.toJSON()).toMatchSnapshot()

    // Lock Both
    params.lockTilesMap = { amount: true, address: true }
    const rendered3 = render(
      <FakeProviders initialState={rootState}>
        <SendScene2 {...fakeEdgeAppSceneProps('send2', params)} />
      </FakeProviders>
    )
    expect(rendered3.toJSON()).toMatchSnapshot()
  })

  /** Shows a mainnet send whose fee a token pays, once it has a quote. */
  const renderTokenFeeSend = async (): Promise<RenderAPI> => {
    if (account == null || btcWallet == null) throw new Error('Not logged in')

    const transaction: EdgeTransaction = {
      blockHeight: 0,
      currencyCode: 'BTC',
      date: 0,
      isSend: true,
      memos: [],
      nativeAmount: '-1234',
      networkFee: '0',
      networkFees: [{ tokenId: 'usdc', nativeAmount: '100000000' }],
      ourReceiveAddresses: [],
      signedTx: '',
      tokenId: null,
      txid: '',
      walletId: btcWallet.id
    }
    const wallet: EdgeCurrencyWallet = Object.create(btcWallet, {
      currencyConfig: {
        value: makeFakeCurrencyConfig(btcCurrencyInfo, {
          usdc: {
            currencyCode: 'USDC',
            displayName: 'USD Coin',
            denominations: [{ name: 'USDC', multiplier: '100000000' }],
            networkLocation: undefined
          }
        })
      },
      makeSpend: { value: async () => transaction }
    })
    const fakeAccount: EdgeAccount = Object.create(account, {
      currencyWallets: { value: { [wallet.id]: wallet } }
    })
    const rootState: FakeState = {
      ...fakeRootState,
      core: { account: fakeAccount }
    }

    const rendered = render(
      <FakeProviders initialState={rootState}>
        <SendScene2
          {...fakeEdgeAppSceneProps('send2', {
            walletId: wallet.id,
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
    // Let the scene finish its quote:
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    return rendered
  }

  it('shows a fee in the token that pays it', async () => {
    const rendered = await renderTokenFeeSend()
    expect(rendered.getByText(/^1 USDC \(/)).toBeTruthy()
    rendered.unmount()
  })

  it('tells the amount modal which token pays the fee', async () => {
    const rendered = await renderTokenFeeSend()
    const show = jest
      .spyOn(Airship, 'show')
      .mockImplementation(async () => undefined)
    rendered.UNSAFE_getByType(EditableAmountTile).props.onPress()
    const renderElement = show.mock.calls[0][0] as (
      bridge: typeof fakeAirshipBridge
    ) => React.ReactElement<
      React.ComponentProps<typeof FlipInputModal2> & {
        ref: React.RefObject<FlipInputModalRef | null>
      }
    >
    const { props } = renderElement(fakeAirshipBridge)
    expect(props.feeTokenId).toBe('usdc')
    expect(props.feeNativeAmount).toBe('100000000')

    // The scene sends each new quote to the open modal:
    const setFees = jest.fn<FlipInputModalRef['setFees']>()
    props.ref.current = { setAmount: () => {}, setError: () => {}, setFees }
    await act(async () => {
      props.onAmountsChanged?.({
        exchangeAmount: '',
        fiatAmount: '',
        fieldChanged: 'crypto',
        nativeAmount: '2000'
      })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(setFees).toHaveBeenLastCalledWith({
      feeNativeAmount: '100000000',
      feeTokenId: 'usdc'
    })
    show.mockRestore()
    rendered.unmount()
  })
})

afterAll(async () => {
  await context?.close()
})
