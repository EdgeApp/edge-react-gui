// USD prices from the engine. The engine answers a rate of 0 when it has none,
// so anything but a finite number above zero is no price. What needs a price
// that is not there does not happen.

import {
  type Asset,
  type EngineClient,
  EngineRefused,
  EngineUnavailable,
  type EngineWallet
} from './engineClient'
import { OwnError } from './errors'

/** Something could not be priced. */
export class NoPrice extends OwnError {
  readonly code = 'no price'
}

/** The native units in one display unit, which has the asset's own code. */
export const multiplierOf = (asset?: {
  currencyCode: string
  denominations: Array<{ name: string; multiplier: string }>
}): string | undefined =>
  asset?.denominations.find(({ name }) => name === asset.currencyCode)
    ?.multiplier

/** The USD rates of assets for one display unit each, from one call. */
export class Prices {
  constructor(private readonly engine: EngineClient) {}

  /**
   * In the order asked for; undefined for an asset with no price. A call that
   * the engine refused is no refusal of a payment: there was no answer.
   */
  async rates(assets: Asset[]): Promise<Array<number | undefined>> {
    if (assets.length === 0) return []
    const answers = await this.engine.rates(assets).catch((error: unknown) => {
      throw error instanceof EngineRefused
        ? new EngineUnavailable(error.message)
        : error
    })
    return assets.map(({ pluginId, tokenId }) => {
      const answer = answers.find(
        rate => rate.pluginId === pluginId && rate.tokenId === tokenId
      )
      const rate = answer?.rate
      return answer?.unavailable === false &&
        rate != null &&
        Number.isFinite(rate) &&
        rate > 0
        ? rate
        : undefined
    })
  }

  /** One asset's rate, or `NoPrice`. */
  async rate(asset: Asset): Promise<number> {
    const [rate] = await this.rates([asset])
    if (rate == null) {
      throw new NoPrice(`The engine has no price for ${asset.pluginId}`)
    }
    return rate
  }
}
