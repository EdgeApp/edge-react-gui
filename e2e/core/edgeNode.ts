import {
  addEdgeCorePlugins,
  type EdgeContext,
  type EdgeCorePlugins,
  lockEdgeCorePlugins,
  makeEdgeContext
} from 'edge-core-js'

import type { OpenContextOptions } from './worlds'

/** The plugin packages a world may draw from, by their Node `main`. */
export type PluginPackages = Array<() => EdgeCorePlugins>

const defaultPackages: PluginPackages = [
  () => require('edge-currency-plugins').default,
  () => require('edge-currency-accountbased').default
]

/** Takes only the plugins asked for, and names any no package supplies. */
export function pickPlugins(
  packages: PluginPackages,
  pluginIds: string[]
): EdgeCorePlugins {
  const picked: EdgeCorePlugins = {}
  for (const load of packages) {
    const plugins = load()
    for (const id of pluginIds) {
      if (plugins[id] != null && picked[id] == null) picked[id] = plugins[id]
    }
  }
  const missing = pluginIds.filter(id => picked[id] == null)
  if (missing.length > 0) {
    throw new Error(`No currency plugin for ${missing.join(', ')}`)
  }
  return picked
}

let registered = false

/**
 * edge-core-js's Node build, pointed at a stack's login, info and sync servers
 * and signing with a fixture key. Plugins register once per process, since
 * edge-core-js locks its plugin list.
 */
export async function openNodeContext(
  opts: OpenContextOptions,
  packages: PluginPackages = defaultPackages
): Promise<EdgeContext> {
  const { hosts, key, path, pluginIds } = opts
  if (!registered) {
    addEdgeCorePlugins(pickPlugins(packages, pluginIds))
    lockEdgeCorePlugins()
    registered = true
  }
  const plugins: Record<string, true> = {}
  for (const id of pluginIds) plugins[id] = true
  return await makeEdgeContext({
    apiKey: key.apiKey,
    apiSecret: Uint8Array.from(Buffer.from(key.apiSecret, 'hex')),
    appId: '',
    path,
    loginServer: hosts.login,
    infoServer: hosts.info,
    syncServer: hosts.sync,
    // The stack answers nothing here, so no wallet subscribes to production's:
    changeServer: hosts.login.replace(/^https:\/\/login\./, 'wss://change.'),
    plugins,
    skipBlockHeight: true
  })
}
