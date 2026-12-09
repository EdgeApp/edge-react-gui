import { CONFIG } from './config'
import { type PluginMaps, resolvePluginMaps } from './configKeysMerge'
import { KEYS } from './keys'

/**
 * Resolved plugin init maps (config enablement flags merged with keys secrets).
 * Rebuilt in place whenever remote/cache keys are applied.
 */
export const pluginMaps: PluginMaps = resolvePluginMaps(CONFIG, KEYS)

/** Rebuild `pluginMaps` from the current CONFIG + KEYS (mutates in place). */
export function rebuildPluginMaps(): void {
  const next = resolvePluginMaps(CONFIG, KEYS)
  pluginMaps.corePlugins = next.corePlugins
  pluginMaps.swapPlugins = next.swapPlugins
  pluginMaps.guiApiKeys = next.guiApiKeys
  pluginMaps.rampPlugins = next.rampPlugins
}

type GuiPluginMapsListener = () => void
const guiPluginMapsListeners = new Set<GuiPluginMapsListener>()

/**
 * Replace the maps the GUI reads when it builds a ramp plugin or a GUI
 * provider, and tell subscribers so they rebuild theirs. The core and swap maps
 * are left as they are: a running core is never re-keyed.
 */
export function applyGuiPluginMaps(
  next: Pick<PluginMaps, 'guiApiKeys' | 'rampPlugins'>
): void {
  pluginMaps.guiApiKeys = next.guiApiKeys
  pluginMaps.rampPlugins = next.rampPlugins
  for (const listener of [...guiPluginMapsListeners]) listener()
}

/**
 * Subscribe to `applyGuiPluginMaps`. Returns the unsubscribe function.
 */
export function onGuiPluginMapsChange(
  listener: GuiPluginMapsListener
): () => void {
  guiPluginMapsListeners.add(listener)
  return () => {
    guiPluginMapsListeners.delete(listener)
  }
}
