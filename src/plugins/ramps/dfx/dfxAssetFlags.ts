import { raceTimeout, TIMED_OUT } from '../../../util/raceTimeout'
import { fetchDfx } from './dfxApi'
import { asDfxAssetFlags } from './dfxRampTypes'
import { DFX_SESSION_CHAINS } from './dfxSession'

// A flag DFX changes reaches Edge within this long:
const DFX_ASSET_FLAGS_TTL_MS = 2 * 60 * 1000

// The ramp scene lists no provider until every provider's support check
// settles, so a slow DFX API must not hold up the other providers:
const DFX_ASSET_FLAGS_TIMEOUT_MS = 5000

/** DFX's flags for each asset, by `blockchain/name`, such as 'Bitcoin/BTC'. */
type DfxAssetFlags = Map<string, { buyable: boolean; sellable: boolean }>

/**
 * Whether users can trade a wallet's native asset through DFX in the
 * direction now, by the wallet's pluginId.
 */
export type DfxLiveCheck = (
  pluginId: string,
  direction: 'buy' | 'sell'
) => Promise<boolean>

/**
 * Makes a DfxLiveCheck from DFX's live flags (GET /v1/asset), which DFX
 * sets per asset and direction as it opens trading. One request fetches
 * the flags of every chain Edge logs in to DFX, and checks reuse them for
 * DFX_ASSET_FLAGS_TTL_MS. A chain whose native asset DFX does not list is
 * not live.
 *
 * When the flags fail to load in time, the check passes, offering DFX as
 * before Edge read the flags: the login then reports a DFX outage, or DFX
 * blocking the country of the user's IP address, instead of DFX vanishing
 * from the list without a reason. A failure is not kept, so the next check
 * fetches the flags again.
 */
export function makeDfxLiveCheck(): DfxLiveCheck {
  let cache: { flags: Promise<DfxAssetFlags>; fetchedAt: number } | undefined

  const getFlags = async (): Promise<DfxAssetFlags> => {
    const now = Date.now()
    if (cache != null && now - cache.fetchedAt < DFX_ASSET_FLAGS_TTL_MS) {
      return await cache.flags
    }
    const entry = { flags: fetchDfxAssetFlags(), fetchedAt: now }
    cache = entry
    entry.flags.catch(() => {
      if (cache === entry) cache = undefined
    })
    return await entry.flags
  }

  return async (pluginId, direction) => {
    const chain = DFX_SESSION_CHAINS[pluginId]
    if (chain == null) return false

    try {
      const flags = await raceTimeout(getFlags(), DFX_ASSET_FLAGS_TIMEOUT_MS)
      if (flags === TIMED_OUT) {
        throw new Error(`timed out after ${DFX_ASSET_FLAGS_TIMEOUT_MS}ms`)
      }
      const asset = flags.get(`${chain.blockchain}/${chain.asset}`)
      if (asset == null) return false
      return direction === 'buy' ? asset.buyable : asset.sellable
    } catch (error: unknown) {
      console.warn(`DFX asset flags failed: ${String(error)}`)
      return true
    }
  }
}

async function fetchDfxAssetFlags(): Promise<DfxAssetFlags> {
  const blockchains = new Set(
    Object.values(DFX_SESSION_CHAINS).map(chain => chain.blockchain)
  )
  const query = [...blockchains]
    .map(blockchain => encodeURIComponent(blockchain))
    .join(',')
  const assets = asDfxAssetFlags(await fetchDfx(`/asset?blockchains=${query}`))
  return new Map(
    assets.map(asset => [`${asset.blockchain}/${asset.name}`, asset])
  )
}
