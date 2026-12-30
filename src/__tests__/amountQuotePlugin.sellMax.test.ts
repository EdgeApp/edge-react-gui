import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeCurrencyInfo, EdgeCurrencyWallet } from 'edge-core-js'
import { sprintf } from 'sprintf-js'

import { lstrings } from '../locales/strings'
import { amountQuoteFiatPlugin } from '../plugins/gui/amountQuotePlugin'
import type {
  FiatPluginFactoryArgs,
  FiatPluginStartParams
} from '../plugins/gui/fiatPluginTypes'
import type { StateManager } from '../plugins/gui/hooks/useStateManager'
import type {
  EnterAmountState,
  FiatPluginEnterAmountParams
} from '../plugins/gui/scenes/FiatPluginEnterAmountScene'
import { btcCurrencyInfo } from '../util/fake/fakeBtcInfo'
import { ethCurrencyInfo } from '../util/fake/fakeEthInfo'
import { infoServerData } from '../util/network'
import { getNewAccountAddress } from '../util/newAccountAddress'

// One provider that sells anything but never quotes, since these tests only
// look at how the plugin prices the wallet's max:
jest.mock('../plugins/gui/util/initializeProviders', () => ({
  initializeProviders: async () => [
    {
      providerId: 'fakeProvider',
      partnerIcon: '',
      pluginDisplayName: 'Fake Provider',
      getSupportedAssets: async () => ({
        providerId: 'fakeProvider',
        crypto: {
          base: [{ tokenId: null }],
          bitcoin: [{ tokenId: null }],
          ethereum: [{ tokenId: null }]
        },
        fiat: { 'iso:USD': true }
      }),
      getQuote: async () => {
        throw new Error('No quote')
      }
    }
  ]
}))

const OWN_ADDRESS = '0x0d73358506663d484945BA85D0cd435ad610B0A0'

const makeFakeWallet = (
  currencyInfo: EdgeCurrencyInfo
): { wallet: EdgeCurrencyWallet; pricedAddresses: string[] } => {
  const pricedAddresses: string[] = []
  const wallet: unknown = {
    currencyInfo,
    currencyConfig: { currencyInfo, allTokens: {} },
    getAddresses: async () => [
      { addressType: 'publicAddress', publicAddress: OWN_ADDRESS }
    ],
    getMaxSpendable: async (spendInfo: {
      spendTargets: Array<{ publicAddress: string }>
    }) => {
      pricedAddresses.push(spendInfo.spendTargets[0].publicAddress)
      return '100000000'
    }
  }
  return { wallet: wallet as EdgeCurrencyWallet, pricedAddresses }
}

/** Opens the sell flow for one wallet and presses its Max button. */
const pressSellMax = async (
  wallet: EdgeCurrencyWallet
): Promise<Array<Partial<EnterAmountState>>> => {
  let enterAmount: FiatPluginEnterAmountParams | undefined
  const factoryArgs: unknown = {
    account: { username: 'fake', currencyWallets: { fakeWallet: wallet } },
    guiPlugin: { pluginId: 'creditcard' },
    onLogEvent: () => {},
    pluginUtils: {},
    showUi: {
      enterAmount: (params: FiatPluginEnterAmountParams) => {
        enterAmount = params
      },
      showError: async (error: unknown) => {
        throw error
      },
      showToastSpinner: async (_message: string, promise: Promise<unknown>) =>
        await promise,
      walletPicker: async () => ({ walletId: 'fakeWallet', tokenId: null })
    }
  }
  const startParams: unknown = {
    defaultIsoFiat: 'iso:USD',
    direction: 'sell',
    paymentTypes: ['credit'],
    regionCode: { countryCode: 'US' }
  }

  const plugin = await amountQuoteFiatPlugin(
    factoryArgs as FiatPluginFactoryArgs
  )
  await plugin.startPlugin(startParams as FiatPluginStartParams)
  if (enterAmount?.onMax == null) throw new Error('No amount scene')

  const updates: Array<Partial<EnterAmountState>> = []
  const stateManager: unknown = {
    state: {},
    update: (state: Partial<EnterAmountState>) => {
      updates.push(state)
    }
  }
  await enterAmount.onMax(2, stateManager as StateManager<EnterAmountState>)
  return updates
}

describe('amountQuotePlugin sell max', () => {
  beforeEach(() => {
    const rollup: unknown = {
      fiatPluginPriority: { credit: { fakeProvider: 1 } }
    }
    infoServerData.rollup = rollup as typeof infoServerData.rollup
  })

  it('prices ethereum against an address with no account', async () => {
    const { wallet, pricedAddresses } = makeFakeWallet(ethCurrencyInfo)
    await pressSellMax(wallet)
    expect(pricedAddresses).toEqual([await getNewAccountAddress(wallet)])
  })

  it('keeps the fixed address on other chains', async () => {
    const { wallet, pricedAddresses } = makeFakeWallet(btcCurrencyInfo)
    await pressSellMax(wallet)
    expect(pricedAddresses).toEqual([
      'bc1qk4crv4cuahw3k5c07pjnt5ld6wqd3mfdarxegk'
    ])
  })
  it('stops with a message when there is no address to price', async () => {
    const { wallet, pricedAddresses } = makeFakeWallet({
      ...ethCurrencyInfo,
      pluginId: 'base'
    })
    const updates = await pressSellMax(wallet)
    expect(pricedAddresses).toEqual([])
    expect(updates[updates.length - 1].statusText).toEqual({
      content: sprintf(lstrings.fiat_plugin_max_sell_quote_error_1s, 'ETH'),
      textType: 'error'
    })
  })
})
