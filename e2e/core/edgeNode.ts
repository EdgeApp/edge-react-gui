import Module from 'node:module'
import { join } from 'node:path'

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

/**
 * edge-currency-accountbased's Node build ships without its Ethereum ABI JSON
 * (`lib/ethereum/abi/*.json`), so requiring its Ethereum plugin throws before
 * a wallet can be made. Its app build inlines them. A world build only makes
 * keys and reads an address, which use no ABI, so a missing one resolves to
 * an empty ABI. Nothing else is redirected.
 */
export function missingAbiStandIn(
  request: string,
  parentPath: string | undefined
): string | undefined {
  if (!/^\.\.\/abi\/\w+\.json$/.test(request)) return
  if (parentPath?.includes('/edge-currency-accountbased/') !== true) return
  return join(__dirname, 'emptyAbi.json')
}

interface Resolver {
  _resolveFilename: (
    request: string,
    parent?: { filename?: string },
    ...rest: unknown[]
  ) => string
}

let standInsInstalled = false
let standInLog: (line: string) => void = () => {}

/** Installs `missingAbiStandIn` in Node's resolver once; each call sets where it logs. */
export function installAbiStandIns(log: (line: string) => void): void {
  standInLog = log
  if (standInsInstalled) return
  standInsInstalled = true
  const resolver = Module as unknown as Resolver
  const original = resolver._resolveFilename
  resolver._resolveFilename = function (request, parent, ...rest) {
    try {
      return original.call(this, request, parent, ...rest)
    } catch (error: unknown) {
      const standIn = missingAbiStandIn(request, parent?.filename)
      if (standIn == null) throw error
      standInLog(
        `${request} is missing from edge-currency-accountbased; using an empty ABI`
      )
      return standIn
    }
  }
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
    installAbiStandIns(opts.log ?? (() => {}))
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
