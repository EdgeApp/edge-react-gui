// The currencies that the fund pool can hold, by the names that its settings
// give them (e2e/fundPool/README.md, "Add another chain"). The pool that
// answers holds some of these: its `budget` says which.

export interface PoolCurrency {
  /** Its name in the `assets` of the pool's settings. */
  currency: string
  /** Its plugin, which is also the name of its chain in the pool's settings. */
  pluginId: string
  walletType: string
  /** `null` for the chain's own coin. */
  tokenId: string | null
  /** Whether a new account of its chain strands a reserve, so it is leased. */
  hasReserve: boolean
  /**
   * Of a coin: what its plugin keeps in a wallet that it empties, native. The
   * pool does not tell of it once it brought the rest home.
   */
  keepsBack?: string
}

const chain = (
  pluginId: string,
  assets: Record<string, string | null>,
  hasReserve = false
): PoolCurrency[] =>
  Object.entries(assets).map(([currency, tokenId]) => ({
    currency,
    pluginId,
    walletType: `wallet:${pluginId}`,
    tokenId,
    hasReserve
  }))

export const POOL_CURRENCIES: PoolCurrency[] = [
  ...chain('algorand', { algorand: null, 'algorand-usdc': '31566704' }, true),
  ...chain('base', {
    base: null,
    'base-usdc': '833589fcd6edb6e08f4c7c32d4f71b54bda02913'
  }),
  ...chain('bitcoin', { bitcoin: null }),
  ...chain('cardano', { cardano: null }),
  ...chain('cosmoshub', { cosmoshub: null }),
  ...chain('dogecoin', { dogecoin: null }),
  ...chain('litecoin', { litecoin: null }),
  ...chain('osmosis', { osmosis: null }),
  ...chain(
    'ripple',
    {
      xrp: null,
      'xrp-rlusd':
        '524C555344000000000000000000000000000000-rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De'
    },
    true
  ),
  ...chain('solana', {
    solana: null,
    'solana-usdc': 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  }).map(item =>
    // SolanaEngine.js, `queryMinimumBalance`: the rent of an account with 50
    // bytes, (128 + 50) * 3480 * 2 lamports. A wallet of another chain that
    // keeps something back (`hasReserve`) is only lent, and never paid:
    item.tokenId == null ? { ...item, keepsBack: '1238880' } : item
  ),
  ...chain('stellar', { stellar: null }, true),
  ...chain('thorchainrune', { thorchainrune: null, tcy: 'tcy' }),
  ...chain('tron', { tron: null })
]
