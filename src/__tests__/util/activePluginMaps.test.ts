import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { Disklet } from 'disklet'

import type * as StakePluginsModule from '../../plugins/stake-plugins/stakePlugins'
import type * as E2eStackModule from '../../util/e2eStack'
import {
  makeStackDisklet,
  setFakeServerConfig
} from '../../util/fake/fakeE2eStack'
import type * as FioModule from '../../util/FioAddressUtils'

// The code outside the plugin table that reads a plugin's init: on a test
// stack it must see the init the plugin runs with, without the keys the
// stack's plugins do not get (`activePluginMaps`).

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

const mockSaversInits: unknown[] = []
const mockMakeSavers = async (
  _pluginId: string,
  opts: { initOptions: unknown }
): Promise<never> => {
  mockSaversInits.push(opts.initOptions)
  throw new Error('no savers here')
}
jest.mock('../../plugins/stake-plugins/thorchainSavers/tcSaversPlugin', () => ({
  makeTcSaversPlugin: mockMakeSavers
}))
jest.mock(
  '../../plugins/stake-plugins/thorchainSavers/tcSaversPluginSegwit',
  () => ({ makeTcSaversPluginSegwit: mockMakeSavers })
)

const THORCHAIN = { ninerealmsClientId: 'test-client-id', thorname: 'ej' }

/** Fresh modules, with a FIO token and a THORChain client ID in the keys. */
async function load(file?: string): Promise<{
  fio: typeof FioModule
  stakes: typeof StakePluginsModule
  yieldClientId: () => string | undefined
}> {
  const disklet = await makeStackDisklet(file)
  const out: {
    fio?: typeof FioModule
    stakes?: typeof StakePluginsModule
    stack?: typeof E2eStackModule
    yieldClientId?: () => string | undefined
  } = {}
  jest.isolateModules(() => {
    mockCaseDisklet = disklet
    const { CONFIG } = require('../../config')
    setFakeServerConfig(CONFIG, { ENABLE_E2E_STACKS: true })
    CONFIG.corePlugins = { ...CONFIG.corePlugins, fio: true }
    CONFIG.swapPlugins = { ...CONFIG.swapPlugins, thorchain: true }
    const { KEYS } = require('../../keys')
    KEYS.corePlugins = { fio: { fioRegApiToken: 'test-fio-token' } }
    KEYS.swapPlugins = { thorchain: THORCHAIN }
    require('../../pluginMaps').rebuildPluginMaps()
    out.stack = require('../../util/e2eStack')
    out.fio = require('../../util/FioAddressUtils')
    out.stakes = require('../../plugins/stake-plugins/stakePlugins')
    const {
      thorchainYield
    } = require('../../plugins/stake-plugins/generic/pluginInfo/thorchainYield')
    out.yieldClientId = () =>
      thorchainYield.policyConfigs[0].adapterConfig.ninerealmsClientId
  })
  const { fio, stakes, stack, yieldClientId } = out
  if (fio == null || stakes == null || stack == null || yieldClientId == null)
    throw new Error('no modules')
  await stack.loadE2eStack()
  return { fio, stakes, yieldClientId }
}

/** Registers on a public domain, answering how the user may pay. */
async function payments(fio: typeof FioModule): Promise<string[]> {
  const wallet: any = {
    makeSpend: async () => ({ networkFee: '40' }),
    publicWalletInfo: { keys: { publicKey: 'FIO-public' } }
  }
  const asked: string[] = []
  const plugin: any = {
    currencyInfo: {},
    otherMethods: {
      buyAddressRequest: async () => {
        asked.push('buyAddressRequest')
        throw new Error('FIO: buyAddressRequest requires API tokens')
      }
    }
  }
  const domain: any = { name: 'edge', walletId: '' }
  const denomination: any = { multiplier: '1' }
  const info = await fio
    .getRegInfo(plugin, 'me@edge', wallet, domain, denomination)
    .catch(() => undefined)
  return [...asked, ...Object.keys(info?.paymentInfo ?? {})]
}

afterEach(() => {
  mockSaversInits.length = 0
})

describe('the plugin inits code outside the table reads', () => {
  it('leaves the keys out on a test stack', async () => {
    const { fio, stakes, yieldClientId } = await load('{"name":"p07"}')
    // The FIO plugin has no token, so only FIO can pay, and it is not asked:
    expect(await payments(fio)).toEqual(['FIO'])
    await stakes.getStakePlugins('bitcoin')
    expect(mockSaversInits).toEqual([{ thorname: 'ej' }, { thorname: 'ej' }])
    expect(yieldClientId()).toBeUndefined()
  })

  it('keeps them without a stack', async () => {
    const { fio, stakes, yieldClientId } = await load()
    expect(await payments(fio)).toEqual(['buyAddressRequest'])
    await stakes.getStakePlugins('bitcoin')
    expect(mockSaversInits).toEqual([THORCHAIN, THORCHAIN])
    expect(yieldClientId()).toBe('test-client-id')
  })
})
