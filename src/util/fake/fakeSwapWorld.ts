import { asDate, asObject, asOptional, asString, asUnknown } from 'cleaners'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCorePlugins,
  type EdgeCurrencyWallet,
  type EdgeSwapPlugin,
  lockEdgeCorePlugins,
  makeFakeEdgeWorld
} from 'edge-core-js'

import fakeUser from './fakeUserDump.json'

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

/** The test account, logged in, with its Bitcoin and Ethereum wallets. */
export interface FakeSwapWorld {
  context: EdgeContext
  account: EdgeAccount
  btcWallet: EdgeCurrencyWallet
  ethWallet: EdgeCurrencyWallet
}

/**
 * Logs the test account in to a core running the given plugins, which must
 * include `bitcoin` and `ethereum`. The core locks its plugin list, so a test
 * file can call this once.
 */
export async function makeFakeSwapWorld(
  plugins: EdgeCorePlugins
): Promise<FakeSwapWorld> {
  addEdgeCorePlugins(plugins)
  lockEdgeCorePlugins()

  const dump = asUserDump(fakeUser)
  const world = await makeFakeEdgeWorld([dump.data], {})
  const context = await world.makeEdgeContext({
    apiKey: '',
    appId: '',
    plugins: Object.fromEntries(
      Object.keys(plugins).map(pluginId => [pluginId, true])
    )
  })
  const account = await context.loginWithKey('bob', dump.loginKey)
  const btcInfo = account.getFirstWalletInfo('wallet:bitcoin')
  const ethInfo = account.getFirstWalletInfo('wallet:ethereum')
  if (btcInfo == null || ethInfo == null) {
    throw new Error('Unable to get wallet info')
  }
  return {
    context,
    account,
    btcWallet: await account.waitForCurrencyWallet(btcInfo.id),
    ethWallet: await account.waitForCurrencyWallet(ethInfo.id)
  }
}

const FAKE_USDT_TOKEN_ID = 'dac17f958d2ee523a2206206994597c13d831ec7'

/** The Houdini chain list for the test account's wallets, before cleaning. */
export const fakeHoudiniChains = {
  bitcoin: {
    memoNeeded: false,
    addressValidation: '^bc1[a-z0-9]{39}$',
    coin: { hasSelfPrivate: true },
    tokens: {}
  },
  ethereum: {
    memoNeeded: false,
    addressValidation: '^(0x)[0-9A-Za-z]{40}$',
    coin: { hasSelfPrivate: true },
    tokens: { [FAKE_USDT_TOKEN_ID]: { hasSelfPrivate: true } }
  }
}

/** A Houdini swap plugin that answers each request as the test says. */
export const makeFakeHoudiniPlugin = (
  fetchSwapQuote: EdgeSwapPlugin['fetchSwapQuote']
): EdgeSwapPlugin => ({
  swapInfo: { pluginId: 'houdini', displayName: 'Houdini', supportEmail: '' },
  fetchSwapQuote
})
