import assert from 'node:assert/strict'
import { it } from 'node:test'

import { PLUGIN_IDS, rulesOf } from '../fundPool/plugins'
import { POOL_CURRENCIES } from './currencies'

/** Edge's own modules of what each chain is, under `edge-currency-accountbased/lib`. */
const INFO: Record<string, string> = {
  algorand: 'algorand/algorandInfo',
  base: 'ethereum/info/baseInfo',
  cardano: 'cardano/cardanoInfo',
  cosmoshub: 'cosmos/info/cosmoshubInfo',
  osmosis: 'cosmos/info/osmosisInfo',
  ripple: 'ripple/rippleInfo',
  solana: 'solana/solanaInfo',
  stellar: 'stellar/stellarInfo',
  thorchainrune: 'cosmos/info/thorchainruneInfo',
  tron: 'tron/tronInfo'
}

it('names every chain that the pool can work with, each currency once', () => {
  const chains = new Set(POOL_CURRENCIES.map(({ pluginId }) => pluginId))
  assert.deepEqual([...chains], PLUGIN_IDS)
  const names = POOL_CURRENCIES.map(({ currency }) => currency)
  assert.equal(new Set(names).size, names.length)
  // The names that the service's README has in its settings:
  for (const name of ['litecoin', 'base', 'base-usdc', 'xrp']) {
    assert.ok(names.includes(name), name)
  }
  // Each has its coin, and those that strand a reserve are leased:
  for (const chain of chains) {
    const own = POOL_CURRENCIES.filter(({ pluginId }) => pluginId === chain)
    assert.equal(own.filter(({ tokenId }) => tokenId == null).length, 1, chain)
    assert.equal(
      own.every(({ hasReserve }) => hasReserve),
      ['algorand', 'ripple', 'stellar'].includes(chain)
    )
  }
})

it("has the wallet types and token ids of Edge's plugins", async () => {
  for (const [pluginId, path] of Object.entries(INFO)) {
    const module = require(`edge-currency-accountbased/lib/${path}`)
    const plugin = module[pluginId]({
      initOptions: {},
      infoPayload: {},
      io: {},
      log: () => {},
      nativeIo: {},
      pluginDisklet: {}
    })
    const tokens = (await plugin.getBuiltinTokens?.()) ?? {}
    const own = POOL_CURRENCIES.filter(item => item.pluginId === pluginId)
    assert.ok(own.length > 0)
    for (const { walletType, tokenId } of own) {
      assert.equal(walletType, plugin.currencyInfo.walletType)
      if (tokenId != null) assert.ok(tokens[tokenId] != null, tokenId)
    }
  }
})

it('has what a plugin keeps in a wallet as the service has it', () => {
  for (const { currency, pluginId, tokenId, keepsBack } of POOL_CURRENCIES) {
    const { leastToOpen } = rulesOf(pluginId)
    assert.equal(keepsBack, tokenId == null ? leastToOpen : undefined, currency)
  }
  assert.ok(POOL_CURRENCIES.some(({ keepsBack }) => keepsBack != null))
})
