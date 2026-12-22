import { describe, expect, it, jest } from '@jest/globals'
import type { Disklet } from 'disklet'

import { isUtxoPluginId } from '../../constants/WalletAndCurrencyConstants'
import type * as KeysModule from '../../keys'
import type * as PluginMapsModule from '../../pluginMaps'
import type * as CorePluginsModule from '../../util/corePlugins'
import { currencyPlugins, utxoPlugins } from '../../util/corePlugins'
import type * as E2eStackModule from '../../util/e2eStack'
import {
  makeStackDisklet,
  P07_SWAP_LISTS,
  setFakeServerConfig
} from '../../util/fake/fakeE2eStack'

// `loadE2eStack()` reads the app's documents; each case gives its own, and
// modules that make a disklet as they load get an empty one:
let mockCaseDisklet: Disklet | undefined
jest.mock('disklet', () => {
  const actual = jest.requireActual<{ makeMemoryDisklet: () => Disklet }>(
    'disklet'
  )
  return {
    ...actual,
    makeReactNativeDisklet: () => mockCaseDisklet ?? actual.makeMemoryDisklet()
  }
})

describe('corePlugins', () => {
  it('keeps every UTXO plugin in the UTXO table', () => {
    // `isUtxoPluginId` derives from this table, which gates UTXO-only UI such
    // as the large-wallet slow-sync card:
    expect(Object.keys(utxoPlugins).sort()).toEqual([
      'bitcoin',
      'bitcoincash',
      'bitcoincashtestnet',
      'bitcoingold',
      'bitcoingoldtestnet',
      'bitcoinsv',
      'bitcointestnet',
      'bitcointestnet4',
      'dash',
      'digibyte',
      'dogecoin',
      'eboost',
      'ecash',
      'ecashbitcoin',
      'ecashbitcoinbetanet',
      'feathercoin',
      'groestlcoin',
      'litecoin',
      'pivx',
      'qtum',
      'ravencoin',
      'smartcash',
      'ufo',
      'vertcoin',
      'zcoin'
    ])
  })

  it('treats eCash as a UTXO plugin', () => {
    expect(isUtxoPluginId('ecash')).toBe(true)
  })

  it('still registers every UTXO plugin as a currency plugin', () => {
    expect(Object.keys(currencyPlugins)).toEqual(
      expect.arrayContaining(Object.keys(utxoPlugins))
    )
  })
})

describe('swap plugins on a test stack', () => {
  async function load(file?: string): Promise<{
    core: typeof CorePluginsModule
    stack: typeof E2eStackModule
    keys: typeof KeysModule
    maps: typeof PluginMapsModule
  }> {
    const disklet = await makeStackDisklet(file)
    let core: typeof CorePluginsModule | undefined
    let stack: typeof E2eStackModule | undefined
    let keys: typeof KeysModule | undefined
    let maps: typeof PluginMapsModule | undefined
    jest.isolateModules(() => {
      mockCaseDisklet = disklet
      const { CONFIG } = require('../../config')
      setFakeServerConfig(CONFIG, { ENABLE_E2E_STACKS: true })
      // A stack takes its currency plugins from CONFIG alone, so the plugin
      // these cases look for is on whatever config.json says:
      CONFIG.corePlugins = { ...CONFIG.corePlugins, ethereum: true }
      stack = require('../../util/e2eStack')
      core = require('../../util/corePlugins')
      keys = require('../../keys')
      maps = require('../../pluginMaps')
    })
    if (core == null || stack == null || keys == null || maps == null)
      throw new Error('no modules')
    return { core, stack, keys, maps }
  }

  it('gives every enabled swap plugin the stack’s lists once rebuilt', async () => {
    const { core, stack } = await load('{"name":"p07"}')
    await stack.loadE2eStack()
    core.rebuildAllPlugins()
    const swaps = Object.entries(core.swapPlugins)
    expect(swaps.length).toBeGreaterThan(0)
    for (const [id, init] of swaps) {
      if (init === false) continue
      expect({ id, init }).toEqual({
        id,
        init: expect.objectContaining(P07_SWAP_LISTS)
      })
    }
    // A plugin the build turns off stays off:
    expect(core.swapPlugins.spookySwap).toBe(false)
    expect(core.swapPlugins.unizen).toBe(false)
  })

  /**
   * The plugins built with a currency plugin's key and the swap plugins'
   * credentials in KEYS, as keys.json or an overlay would put them there, and
   * the init the THORChain Savers stake plugins get.
   */
  async function builtWithPluginKeys(
    file?: string
  ): Promise<{ core: typeof CorePluginsModule; savers: unknown }> {
    const { core, stack, keys, maps } = await load(file)
    keys.KEYS.corePlugins = {
      ...keys.KEYS.corePlugins,
      ethereum: { evmScanApiKey: ['test-plugin-key-0001'] }
    }
    keys.KEYS.swapPlugins = {
      ...keys.KEYS.swapPlugins,
      changenow: { apiKey: 'test-plugin-key-0002' },
      rango: { rangoApiKey: 'test-plugin-key-0003' },
      thorchain: { ninerealmsClientId: 'test-plugin-key-0004', thorname: 'ej' },
      mayaprotocol: {
        ninerealmsClientId: 'test-plugin-key-0005',
        thorname: 'ej'
      }
    }
    maps.rebuildPluginMaps()
    await stack.loadE2eStack()
    core.rebuildAllPlugins()
    const savers = core.activePluginMaps().swapPlugins.thorchain
    return { core, savers }
  }

  it('drops the currency plugin keys on a saved stack, and keeps the other swap keys', async () => {
    const { core } = await builtWithPluginKeys('{"name":"p07"}')
    for (const table of [
      core.allPlugins,
      core.currencyPlugins,
      core.utxoPlugins
    ]) {
      expect(JSON.stringify(table)).not.toContain('test-plugin-key-0001')
    }
    // This plugin sends its key only to its provider's own hosts, and needs
    // it to start:
    expect(JSON.stringify(core.swapPlugins)).toContain('test-plugin-key-0002')
    // config.json still decides which plugins run:
    expect(core.currencyPlugins.ethereum).not.toBe(false)
    expect(core.swapPlugins.spookySwap).toBe(false)
  })

  it('gives no credential on a saved stack to a swap plugin whose hosts the info server names', async () => {
    const { core, savers } = await builtWithPluginKeys('{"name":"p07"}')
    // Rango does not start without its key, so it is off:
    expect(core.swapPlugins.rango).toBe(false)
    // THORChain and Maya start without the client ID, and keep the rest:
    for (const id of ['thorchain', 'mayaprotocol']) {
      expect({ id, init: core.swapPlugins[id] }).toEqual({
        id,
        init: { thorname: 'ej', ...P07_SWAP_LISTS }
      })
    }
    expect(savers).toEqual({ thorname: 'ej' })
    for (const table of [core.allPlugins, core.swapPlugins]) {
      expect(JSON.stringify(table)).not.toMatch(/test-plugin-key-000[345]/)
    }
  })

  it('answers the app’s own plugin maps without a stack', async () => {
    const { core, stack, maps } = await load()
    await stack.loadE2eStack()
    const { corePlugins, swapPlugins } = core.activePluginMaps()
    expect(corePlugins).toBe(maps.pluginMaps.corePlugins)
    expect(swapPlugins).toBe(maps.pluginMaps.swapPlugins)
  })

  it('keeps the plugin keys without a stack', async () => {
    const { core, savers } = await builtWithPluginKeys()
    expect(JSON.stringify(core.currencyPlugins)).toContain(
      'test-plugin-key-0001'
    )
    for (const key of ['0002', '0003', '0004', '0005']) {
      expect(JSON.stringify(core.swapPlugins)).toContain(
        `test-plugin-key-${key}`
      )
    }
    expect(savers).toEqual({
      ninerealmsClientId: 'test-plugin-key-0004',
      thorname: 'ej'
    })
  })

  it('leaves every swap plugin’s init alone without a stack', async () => {
    const { core, stack } = await load()
    await stack.loadE2eStack()
    core.rebuildAllPlugins()
    for (const init of Object.values(core.swapPlugins)) {
      if (typeof init === 'object') {
        expect(init).not.toHaveProperty('infoServers')
      }
    }
    expect(core.swapPlugins.transfer).toBe(true)
  })
})
