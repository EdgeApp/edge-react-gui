import { asDate, asObject, asOptional, asString, asUnknown } from 'cleaners'
import {
  addEdgeCorePlugins,
  type EdgeAccount,
  type EdgeContext,
  type EdgeCorePlugins,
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

interface FakeLogin {
  account: EdgeAccount
  context: EdgeContext
  walletId: string
}

/**
 * Logs the fake user in to a core that runs only these plugins, and waits for
 * their first wallet of the given type. A test file can call this once, since
 * the core locks its plugins. Close the context at the end.
 */
export async function loginFakeUser(
  plugins: EdgeCorePlugins,
  walletType: string
): Promise<FakeLogin> {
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
  const walletInfo = account.getFirstWalletInfo(walletType)
  if (walletInfo == null) throw new Error(`No wallet of type ${walletType}`)
  await account.waitForCurrencyWallet(walletInfo.id)
  return { account, context, walletId: walletInfo.id }
}
