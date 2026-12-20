import type { EdgeCorePluginsInit } from 'edge-core-js'

import { CONFIG } from '../config'
import { pluginMaps } from '../pluginMaps'
import {
  buildCurrencyPlugins,
  buildSwapPlugins,
  buildUtxoPlugins,
  type CorePluginMaps
} from './corePluginsTable'
import { stackSwapInit } from './e2eStack'

/** The table's inputs: the resolved plugin maps, and whether this is a beta build. */
function tableInputs(): CorePluginMaps {
  return {
    corePlugins: pluginMaps.corePlugins,
    swapPlugins: pluginMaps.swapPlugins,
    betaFeatures: CONFIG.BETA_FEATURES
  }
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
