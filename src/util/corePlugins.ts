import type { EdgeCorePluginsInit } from 'edge-core-js'

import { CONFIG } from '../config'
import { type PluginMaps, resolvePluginMaps } from '../configKeysMerge'
import { pluginMaps } from '../pluginMaps'
import {
  buildCurrencyPlugins,
  buildSwapPlugins,
  buildUtxoPlugins,
  type CorePluginMaps
} from './corePluginsTable'
import { e2eStackName, stackSwapInit, stackSwapPlugins } from './e2eStack'

/**
 * The resolved inits this launch's core plugins are built from. Code outside
 * the table that needs one (a token the FIO screens look for, the client ID
 * the THORChain stake plugins send) reads it here and not in `pluginMaps`,
 * which on a stack still holds keys the running plugins do not have. Read it
 * when it is needed: a keys payload rebuilds the maps after this module loads.
 *
 * With a saved test stack, the currency plugins take `config.json`'s settings
 * alone, none of the keys from `keys.json` or an overlay, as the CLI drops its
 * plugin keys under `--stack` (`engineServerPlan`). The stack's info server
 * can name any RPC host for a currency plugin, with a key templated into its
 * URL, so a real key would reach whoever runs that host. `config.json` still
 * turns on the plugins that need keys, which then run with none. The swap
 * plugins keep their keys, which most refuse to start without, except those
 * whose provider's hosts the info server can name (`stackSwapPlugins`).
 * Without a stack these are `pluginMaps`'s own.
 */
export function activePluginMaps(): Pick<
  PluginMaps,
  'corePlugins' | 'swapPlugins'
> {
  const corePlugins =
    e2eStackName() == null
      ? pluginMaps.corePlugins
      : resolvePluginMaps(CONFIG, {}).corePlugins
  return {
    corePlugins,
    swapPlugins: stackSwapPlugins(pluginMaps.swapPlugins)
  }
}

/** The table's inputs: the inits in use, and whether this is a beta build. */
function tableInputs(): CorePluginMaps {
  return { ...activePluginMaps(), betaFeatures: CONFIG.BETA_FEATURES }
}

/**
 * The swap plugins. With a saved test stack, every enabled plugin also gets
 * the stack's info and rates servers (`stackSwapInit`), once the stack has
 * been read. The module-load build comes before that read;
 * `buildContextOptions` rebuilds the plugins after it.
 */
function buildAppSwapPlugins(): EdgeCorePluginsInit {
  const out: EdgeCorePluginsInit = {}
  for (const [id, init] of Object.entries(buildSwapPlugins(tableInputs()))) {
    out[id] = stackSwapInit(init)
  }
  return out
}

export function buildAllPlugins(): EdgeCorePluginsInit {
  return {
    ...buildCurrencyPlugins(tableInputs()),
    ...buildAppSwapPlugins()
  }
}

export let utxoPlugins: EdgeCorePluginsInit = buildUtxoPlugins(tableInputs())
export let currencyPlugins: EdgeCorePluginsInit = buildCurrencyPlugins(
  tableInputs()
)
export let swapPlugins: EdgeCorePluginsInit = buildAppSwapPlugins()
export let allPlugins: EdgeCorePluginsInit = buildAllPlugins()

export function rebuildAllPlugins(): void {
  utxoPlugins = buildUtxoPlugins(tableInputs())
  currencyPlugins = buildCurrencyPlugins(tableInputs())
  swapPlugins = buildAppSwapPlugins()
  allPlugins = buildAllPlugins()
}

/**
 * Whether a currency plugin is enabled for this build.
 *
 * UI that shows a currency's features has to ask this rather than testing
 * `pluginMaps.corePlugins[id]` itself: several plugins default to enabled when the
 * config file omits them (`fio` among them), so an absent entry means "on"
 * here and would read as "off" there - hiding the feature while the plugin
 * runs.
 */
export function isCurrencyPluginEnabled(pluginId: string): boolean {
  const init = currencyPlugins[pluginId]
  return init != null && init !== false
}
