import { describe, expect, it, jest } from '@jest/globals'
import { type Disklet, makeMemoryDisklet } from 'disklet'

import { isUtxoPluginId } from '../../constants/WalletAndCurrencyConstants'
import type * as CorePluginsModule from '../../util/corePlugins'
import { currencyPlugins, utxoPlugins } from '../../util/corePlugins'
import type * as E2eStackModule from '../../util/e2eStack'
import { setFakeServerConfig } from '../../util/fake/fakeE2eStack'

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
  async function load(
    file?: string
  ): Promise<{ core: typeof CorePluginsModule; stack: typeof E2eStackModule }> {
    const disklet = makeMemoryDisklet()
    if (file != null) await disklet.setText('e2eStack.json', file)
    let core: typeof CorePluginsModule | undefined
    let stack: typeof E2eStackModule | undefined
    jest.isolateModules(() => {
      mockCaseDisklet = disklet
      setFakeServerConfig(require('../../config').CONFIG, {
        ENABLE_E2E_STACKS: true
      })
      stack = require('../../util/e2eStack')
      core = require('../../util/corePlugins')
    })
    if (core == null || stack == null) throw new Error('no modules')
    return { core, stack }
  }

  it('gives every enabled swap plugin the stack’s lists once rebuilt', async () => {
    const { core, stack } = await load('{"name":"p07"}')
    await stack.loadE2eStack()
    core.rebuildAllPlugins()
    const lists = {
      infoServers: ['https://info.p07.edgetest.co'],
      ratesServers: ['https://rates.p07.edgetest.co'],
      ratesServersV3: ['https://rates.p07.edgetest.co']
    }
    const swaps = Object.entries(core.swapPlugins)
    expect(swaps.length).toBeGreaterThan(0)
    for (const [id, init] of swaps) {
      if (init === false) continue
      expect({ id, init }).toEqual({ id, init: expect.objectContaining(lists) })
    }
    // A plugin the build turns off stays off:
    expect(core.swapPlugins.spookySwap).toBe(false)
    expect(core.swapPlugins.unizen).toBe(false)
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
