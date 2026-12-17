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

/**
 * Logs the fake user into a fake world that runs these plugins. The core
 * locks its plugins, so a test file can call this once. Close the context
 * when the tests are done.
 */
export async function loginFakeUser(
  plugins: EdgeCorePlugins
): Promise<{ account: EdgeAccount; context: EdgeContext }> {
  const dump = asUserDump(fakeUser)
  addEdgeCorePlugins(plugins)
  lockEdgeCorePlugins()

  const world = await makeFakeEdgeWorld([dump.data], {})
  const context = await world.makeEdgeContext({
    apiKey: '',
    appId: '',
    plugins: Object.fromEntries(
      Object.keys(plugins).map(pluginId => [pluginId, true])
    )
  })
  try {
    const account = await context.loginWithKey('bob', dump.loginKey)
    return { account, context }
  } catch (error: unknown) {
    await context.close()
    throw error
  }
}
