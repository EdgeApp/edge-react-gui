// What a wallet that is to be emptied holds: its coin, the chain's tokens, and
// any token that somebody sent it and the settings do not name. No balance is
// answered but from a view that is current all the while.

import type { ChainConfig } from './config'
import type {
  Balance,
  Clock,
  EngineClient,
  WalletSummary
} from './engineClient'
import type { LedgerState } from './ledger'
import { type Spender, SpendRefused } from './spend'
import type { Stopping } from './stopping'

/** A rest is at most one part in this many of what was sent. */
const REST_SHARE = BigInt(1000)

/** What a chain's asset is called, also one that the settings do not name. */
export function currencyOf(
  chainName: string,
  { assets }: ChainConfig,
  tokenId: string | null
): string {
  const named = [...assets].find(([, asset]) => asset.tokenId === tokenId)
  return named?.[0] ?? (tokenId == null ? chainName : `${chainName}/${tokenId}`)
}

/**
 * Whether a token that was just sent home came back as next to nothing, as one
 * does that grows by itself. To send that again and again would only cost fees.
 */
export function isRest(
  state: LedgerState,
  walletId: string,
  { tokenId, nativeAmount }: Balance
): boolean {
  return state
    .paymentsFrom(walletId)
    .some(
      ({ line, sentTxid }) =>
        sentTxid != null &&
        line.tokenId === tokenId &&
        BigInt(nativeAmount) * REST_SHARE <= BigInt(line.nativeAmount)
    )
}

export class Holdings {
  constructor(
    private readonly parts: {
      engine: EngineClient
      spender: Spender
      clock: Clock
      stopping: Stopping
    }
  ) {}

  /**
   * Enables the chain's tokens, and any that the wallet turns out to hold,
   * since one that is not enabled has no balance to see. Answers whether there
   * were any, whose balances are then not read yet.
   */
  async enableTokens(
    { assets }: ChainConfig,
    wallet: WalletSummary
  ): Promise<boolean> {
    const { walletId, enabledTokenIds, detectedTokenIds } = wallet
    const wanted = new Set(enabledTokenIds)
    for (const { tokenId } of assets.values()) {
      if (tokenId != null) wanted.add(tokenId)
    }
    for (const tokenId of detectedTokenIds) wanted.add(tokenId)
    if (wanted.size === enabledTokenIds.length) return false
    await this.parts.engine.enableTokens(walletId, [...wanted])
    return true
  }

  /** Every balance of a wallet that is not zero. */
  async read(chain: ChainConfig, walletId: string): Promise<Balance[]> {
    const { clock, engine, spender, stopping } = this.parts
    for (;;) {
      await spender.makeCurrent(walletId)
      const read = await stopping.whileRunning(async () => {
        const balances = await engine.balances(walletId)
        const wallet = await engine.wallet(walletId)
        const enabled = await this.enableTokens(chain, wallet)
        return { balances, wallet, enabled }
      })
      if (read.enabled) {
        await spender.makeCurrent(walletId, clock.now().getTime())
        continue
      }
      const { balances, wallet } = read
      const shown = new Set(balances.map(({ tokenId }) => tokenId))
      if (
        wallet.syncStatus.totalRatio !== 1 ||
        !spender.isCurrent(walletId) ||
        ![null, ...wallet.enabledTokenIds].every(id => shown.has(id))
      ) {
        throw new SpendRefused(
          'wallets loading',
          "The wallet's balances are not all read"
        )
      }
      return balances.filter(({ nativeAmount }) => nativeAmount !== '0')
    }
  }
}
