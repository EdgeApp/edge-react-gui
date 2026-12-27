// Makes wallets in the pool account. A creation is never repeated blindly: it
// can fail after the login server stored the keys, and a second one would be a
// second wallet. So each wallet has a name that says what it is for, and the
// engine's list is asked for that name first.

import {
  type Clock,
  type EngineClient,
  EngineUnavailable,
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
  /** The key it is made from. Left out for a new one. */
  imported?: { pluginId: string; importText: string }
  /** Runs when its turn has come. A throw ends it, with nothing made. */
  onTurn?: () => void
}

export interface MadeWallet {
  walletId: string
  /** Whether this very order made it, so that it has read nothing before. */
  isNew: boolean
}

/** What a wallet's private keys give to import it by: its seed or its key. */
export function importTextOf(
  pluginId: string,
  keys: Record<string, unknown>
): string | undefined {
  const text = keys[`${pluginId}Mnemonic`] ?? keys[`${pluginId}Key`]
  return typeof text === 'string' && text !== '' ? text : undefined
}

/** One key, however it is written: a plugin keeps hex without `0x`. */
const sameKey = (text: string): string =>
  /^(0x)?[0-9a-f]+$/i.test(text) ? text.replace(/^0x/i, '').toLowerCase() : text

export class WalletMaker {
  /** The end of the last turn. They run one at a time. */
  private last: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly parts: {
      engine: EngineClient
      clock: Clock
      stopping: Stopping
    }
  ) {}

  /** Answers the wallet with the order's name, made if need be. */
  async make(order: WalletOrder): Promise<MadeWallet> {
    return await this.inTurn(async () => {
      order.onTurn?.()
      const made = await this.findOrCreate(order)
      await this.checkKey(order, made.walletId)
      return made
    })
  }

  /** Every wallet with the order's name. There can be two after a crash. */
  async named({ walletType, name }: WalletOrder): Promise<WalletSummary[]> {
    const wallets = await this.list(walletType)
    return wallets.filter(wallet => wallet.name === name)
  }

  /** In its turn, or a creation could take the wallet for its own new one. */
  async unarchive(walletId: string): Promise<void> {
    const { engine, stopping } = this.parts
    await this.inTurn(async () => {
      await stopping.whileRunning(async () => {
        await engine.setArchived(walletId, false, () => {
          stopping.check()
          return true
        })
      })
    })
  }

  private async inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.last.then(work)
    this.last = turn.catch(() => {})
    return await turn
  }

  /** An imported wallet is the right one only when it has the key given. */
  private async checkKey(
    { imported }: WalletOrder,
    walletId: string
  ): Promise<void> {
    if (imported == null) return
    const { pluginId, importText } = imported
    const keys = await this.parts.engine.rawPrivateKey(walletId)
    const stored = importTextOf(pluginId, keys)
    if (stored == null || sameKey(stored) !== sameKey(importText)) {
      throw new EngineUnavailable('The imported wallet has another key')
    }
  }

  private async findOrCreate(order: WalletOrder): Promise<MadeWallet> {
    const { engine, stopping } = this.parts
    const { walletType, name, imported } = order
    const before = await this.list(walletType)
    const named = before.find(wallet => wallet.name === name)
    if (named != null) return { walletId: named.walletId, isNew: false }
    stopping.check()
    try {
      const { walletId } = await engine.createWallet({
        walletType,
        name,
        importText: imported?.importText
      })
      return { walletId, isNew: true }
    } catch (error) {
      const known = new Set(before.map(({ walletId }) => walletId))
      const after = await this.list(walletType)
      const made = after.find(wallet => wallet.name === name)
      if (made != null) return { walletId: made.walletId, isNew: false }
      // Core stores the keys before it names the wallet, so the one that has
      // no name is this one. It gets its name, to be found by the next time:
      const [nameless, ...others] = after.filter(
        wallet => !known.has(wallet.walletId) && (wallet.name ?? '') === ''
      )
      if (nameless == null || others.length > 0) throw error
      await this.checkKey(order, nameless.walletId)
      await engine.rename(nameless.walletId, name)
      return { walletId: nameless.walletId, isNew: false }
    }
  }

  /**
   * The account's wallets of a type, once every one of them is loaded: one
   * that is not has no name yet. One that can never be loaded is for a person,
   * who needs its id.
   */
  private async list(walletType: string): Promise<WalletSummary[]> {
    const { engine, clock, stopping } = this.parts
    const until = clock.now().getTime() + LIST_MS
    for (;;) {
      const { currencyWallets, unloadedWallets } = await stopping.whileRunning(
        async () => await engine.currencyWallets()
      )
      const missing = unloadedWallets.filter(
        wallet => wallet.walletType === walletType
      )
      if (missing.length === 0) {
        return currencyWallets.filter(({ type }) => type === walletType)
      }
      if (clock.now().getTime() + POLL_MS > until) {
        throw new SpendRefused(
          'wallets loading',
          `The engine has not loaded every wallet: ${missing
            .map(({ walletId }) => walletId)
            .join(', ')}`
        )
      }
      await stopping.whileRunning(async () => {
        await sleep(clock, POLL_MS)
      })
    }
  }
}
