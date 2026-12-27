// Makes wallets in the pool account. A creation is never repeated blindly: it
// can fail after the login server stored the keys, and a second one would be a
// second wallet. So each wallet has a name that says what it is for, and the
// engine's list is asked for that name first.

import {
  type Clock,
  type EngineClient,
  sleep,
  type WalletSummary
} from './engineClient'
import { SpendRefused } from './spend'
import type { Stopping } from './stopping'

/** Between two looks at a list that is not whole. */
const POLL_MS = 5 * 1000
const LIST_MS = 2 * 60 * 1000

export interface WalletOrder {
  walletType: string
  /** Its own: no other wallet of the account has it. */
  name: string
}

export class WalletMaker {
  /** The end of the last creation. They run one at a time. */
  private last: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly parts: {
      engine: EngineClient
      clock: Clock
      stopping: Stopping
    }
  ) {}

  /** Answers the id of the wallet with the order's name, made if need be. */
  async make(order: WalletOrder): Promise<string> {
    const making = this.last.then(async () => await this.findOrCreate(order))
    this.last = making.catch(() => {})
    return await making
  }

  private async findOrCreate(order: WalletOrder): Promise<string> {
    const { engine, stopping } = this.parts
    const { walletType, name } = order
    const before = await this.list(walletType)
    const named = before.find(wallet => wallet.name === name)
    if (named != null) return named.walletId
    stopping.check()
    try {
      return (await engine.createWallet({ walletType, name })).walletId
    } catch (error) {
      const known = new Set(before.map(({ walletId }) => walletId))
      const after = await this.list(walletType)
      const fresh = after.filter(({ walletId }) => !known.has(walletId))
      const made =
        fresh.find(wallet => wallet.name === name) ??
        (fresh.length === 1 ? fresh[0] : undefined)
      if (made == null) throw error
      return made.walletId
    }
  }

  /**
   * The account's wallets of a type, once every one of them is loaded: one
   * that is not has no name yet.
   */
  private async list(walletType: string): Promise<WalletSummary[]> {
    const { engine, clock, stopping } = this.parts
    const until = clock.now().getTime() + LIST_MS
    for (;;) {
      const { currencyWallets, unloadedWallets } = await stopping.whileRunning(
        async () => await engine.currencyWallets()
      )
      if (unloadedWallets.every(wallet => wallet.walletType !== walletType)) {
        return currencyWallets.filter(({ type }) => type === walletType)
      }
      if (clock.now().getTime() + POLL_MS > until) {
        throw new SpendRefused(
          'wallets loading',
          'The engine has not loaded every wallet'
        )
      }
      await stopping.whileRunning(async () => {
        await sleep(clock, POLL_MS)
      })
    }
  }
}
