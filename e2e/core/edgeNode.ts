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

/**
 * edge-currency-accountbased's Node build ships without its Ethereum ABI JSON
 * (`lib/ethereum/abi/*.json`), so requiring its Ethereum plugin throws before
 * a wallet can be made. Its app build inlines them. A missing one resolves to
 * an empty ABI here, which does for what a world's build, capture and verify
 * do: make keys, sign in, sync and read an address. Nothing that needs an ABI,
 * such as a token's balance, may be read through this context. Nothing else
 * is redirected.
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

/** `https://login.<stack>` → `wss://change.<stack>`; any other shape is refused. */
export function changeServerOf(loginUrl: string): string {
  const match = /^https:\/\/login\.([^/]+)\/?$/.exec(loginUrl)
  if (match == null) {
    throw new Error(
      `The stack's login host must be https://login.<stack>, not ${loginUrl}`
    )
  }
  return `wss://change.${match[1]}`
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

/** The plugin ids registered with edge-core-js, once per process. */
let registered: Set<string> | undefined

/**
 * edge-core-js's Node build, pointed at a stack's login, info and sync servers
 * and signing with `key`, the stack's own harness pair. Plugins register once
 * per process, since
 * edge-core-js locks its plugin list.
 */
export async function openNodeContext(
  opts: OpenContextOptions,
  packages: PluginPackages = defaultPackages
): Promise<EdgeContext> {
  const { hosts, key, onLog, path, pluginIds } = opts
  installAbiStandIns(opts.log ?? (() => {}))
  if (registered == null) {
    // Every plugin the packages supply, since edge-core-js locks the list;
    // each context then enables only the ones its world needs:
    const all: EdgeCorePlugins = {}
    for (const load of packages) {
      for (const [id, plugin] of Object.entries(load())) all[id] ??= plugin
    }
    addEdgeCorePlugins(all)
    lockEdgeCorePlugins()
    registered = new Set(Object.keys(all))
  }
  const missing = pluginIds.filter(id => !(registered?.has(id) ?? false))
  if (missing.length > 0) {
    throw new Error(`No currency plugin for ${missing.join(', ')}`)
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
    changeServer: changeServerOf(hosts.login),
    plugins,
    skipBlockHeight: true,
    ...(onLog == null ? {} : { onLog })
  })
}
