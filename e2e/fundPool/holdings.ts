// What a wallet that is to be emptied holds: its coin, the chain's tokens, and
// any token that somebody sent it and the settings do not name. No balance is
// answered but from a view that is current all the while. Every wallet that is
// archived is archived here, after one and the same test.

import type { ChainConfig } from './config'
import type { Balance, EngineClient, WalletSummary } from './engineClient'
import type { Ledger, LedgerState } from './ledger'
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

/** A wallet shows more than its last look left, or a payment is on its way. */
export class CameIn extends SpendRefused {
  constructor() {
    super(
      'wallets loading',
      'Something came in to the wallet since it was emptied'
    )
  }
}

/** How often tokens can turn up while a wallet is read. */
const MAX_READS = 5

export class Holdings {
  constructor(
    private readonly parts: {
      engine: EngineClient
      ledger: Ledger
      spender: Spender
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
    const { engine, spender, stopping } = this.parts
    for (let tries = 1; ; ++tries) {
      await spender.makeCurrent(walletId)
      const read = await stopping.whileRunning(async () => {
        const balances = await engine.balances(walletId)
        const wallet = await engine.wallet(walletId)
        const enabled = await this.enableTokens(chain, wallet)
        return { balances, wallet, enabled }
      })
      // The view does not have those tokens, so the wallet is read again:
      if (read.enabled && tries < MAX_READS) continue
      const { balances, wallet } = read
      const shown = new Set(balances.map(({ tokenId }) => tokenId))
      if (
        read.enabled ||
        !spender.showsAll(wallet) ||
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

  /**
   * The one test that a wallet has nothing to bring home. No payment out of it
   * or to it is open or in no block. A view that was begun after all of them,
   * and after its tokens last changed, shows only the rests of tokens and what
   * the engine just said its coin cannot pay with. Answers those.
   */
  private async checkEmptied(
    chain: ChainConfig,
    walletId: string,
    coinLeft: string
  ): Promise<Balance[]> {
    const { ledger, spender } = this.parts
    await spender.checkLanded(walletId)
    const held = await this.read(chain, walletId)
    const isEmptied = held.every(balance =>
      balance.tokenId == null
        ? balance.nativeAmount === coinLeft
        : isRest(ledger.state, walletId, balance)
    )
    if (!isEmptied || !spender.isClosed(walletId)) throw new CameIn()
    return held
  }

  /**
   * Archives a wallet that passes the test. Nobody looks at it after this. The
   * last word is `decide`'s, which is told what the wallet still holds. It is
   * asked when the wallet's turn has come, and nothing comes between that and
   * the archive. Answers whether it was archived.
   */
  async archive(
    chain: ChainConfig,
    walletId: string,
    coinLeft: string,
    decide: (held: Balance[]) => boolean = () => true
  ): Promise<boolean> {
    const { engine, ledger, spender, stopping } = this.parts
    const held = await this.checkEmptied(chain, walletId, coinLeft)
    const isArchived = await engine.setArchived(walletId, true, () => {
      stopping.check()
      // A payment to it can have begun while it waited:
      if (!spender.isClosed(walletId)) throw new CameIn()
      return spender.isCurrent(walletId) && decide(held)
    })
    if (isArchived) ledger.append({ kind: 'archived', walletId })
    return isArchived
  }
}
