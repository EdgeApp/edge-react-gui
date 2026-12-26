import type { AssetGroup } from './createWallet'

/** A row of the app's create list, and the wallet it makes. */
export interface WalletTypeRow {
  /** What finds the row; rows with one search are picked together. */
  search: string
  /** The row's create key, its id on the list after `createWalletRow.`. */
  key: string
  /** The wallet's type, such as `wallet:bitcoin`. */
  type: string
  /** What the app calls the account's first wallet of the asset. */
  name: string
  /**
   * The currency code in the wallet's row id, for a type the CLI cannot load:
   * only the phone's own wallet list can show such a wallet. The CLI keeps
   * the privacy coins off, and Filecoin's plugin breaks in it as it loads
   * (`docs/EDGE_CLI.md`).
   */
  phoneCode?: string
  /**
   * For such a type whose plugin is on only when the build's `config.json`
   * turns it on. The CLI can say nothing of it before the phone runs.
   */
  fromBuild?: true
  /** The format of its keys, for a type the app offers in two. */
  format?: WalletFormat
}

/** The formats of a type with a row for Segwit (`bip49`) and one for none. */
export type WalletFormat = 'bip49' | 'bip44'

/** A plugin's rows, or why the app offers no new wallet of it. */
export type WalletTypeEntry = WalletTypeRow[] | { notOffered: string }

/** A plugin with one row, whose wallet type has the plugin's own id. */
const one = (
  pluginId: string,
  search: string,
  name: string,
  phoneCode?: string
): WalletTypeRow[] => [
  {
    search,
    key: `create-wallet:${pluginId}-${pluginId}`,
    type: `wallet:${pluginId}`,
    name,
    ...(phoneCode == null ? {} : { phoneCode })
  }
]

/** A plugin with one row, which neither the CLI nor the app's table turns on. */
const fromBuild = (rows: WalletTypeRow[]): WalletTypeRow[] =>
  rows.map(row => ({ ...row, fromBuild: true }))

/** A plugin with a row for Segwit and one for no Segwit, in that order. */
const segwit = (
  pluginId: string,
  search: string,
  name: string
): WalletTypeRow[] =>
  (['bip49', 'bip44'] as const).map(format => ({
    search,
    key: `create-wallet:${pluginId}-${format}-${pluginId}`,
    type: `wallet:${pluginId}`,
    name,
    format
  }))

const KEYS_ONLY = {
  notOffered: 'the app only shows the keys of the wallets there are'
}
const TABLE_OFF = { notOffered: 'corePluginsTable.ts keeps it off' }

/**
 * Every currency plugin of the app, with the rows of the create list it
 * gives. The rows of one search stand together, in the list's own order.
 */
export const WALLET_TYPES: Record<string, WalletTypeEntry> = {
  bitcoin: segwit('bitcoin', 'Bitcoin Segwit', 'My Bitcoin'),
  bitcoincash: one('bitcoincash', 'Bitcoin Cash', 'My Bitcoin Cash'),
  monero: fromBuild(one('monero', 'Monero', 'My Monero', 'XMR')),
  ethereum: one('ethereum', 'Ethereum', 'My Ether'),
  zcash: one('zcash', 'Zcash', 'My Zcash', 'ZEC'),
  zksync: one('zksync', 'zkSync', 'My zkSync'),
  tron: one('tron', 'Tron', 'My Tron'),
  polkadot: one('polkadot', 'Polkadot', 'My Polkadot'),
  optimism: one('optimism', 'Optimism', 'My Optimism'),
  ton: one('ton', 'Toncoin', 'My Toncoin'),
  sui: one('sui', 'Sui', 'My Sui'),
  ethereumclassic: one(
    'ethereumclassic',
    'Ethereum Classic',
    'My Ethereum Classic'
  ),
  solana: one('solana', 'Solana', 'My Solana'),
  zano: one('zano', 'Zano', 'My Zano', 'ZANO'),
  litecoin: segwit('litecoin', 'Litecoin Segwit', 'My Litecoin'),
  ripple: one('ripple', 'XRP', 'My XRP'),
  rsk: one('rsk', 'Rootstock', 'My Rootstock'),
  stellar: one('stellar', 'Stellar', 'My Stellar'),
  dash: one('dash', 'Dash', 'My Dash'),
  tezos: one('tezos', 'Tezos', 'My Tezos'),
  digibyte: segwit('digibyte', 'DigiByte Segwit', 'My DigiByte'),
  vertcoin: one('vertcoin', 'Vertcoin', 'My Vertcoin'),
  ravencoin: one('ravencoin', 'Ravencoin', 'My Ravencoin'),
  piratechain: one('piratechain', 'Pirate Chain', 'My Pirate', 'ARRR'),
  qtum: one('qtum', 'Qtum', 'My Qtum'),
  feathercoin: one('feathercoin', 'Feathercoin', 'My Feather Coin'),
  groestlcoin: one('groestlcoin', 'Groestlcoin', 'My Groestlcoin'),
  zcoin: one('zcoin', 'Firo', 'My Firo'),
  ufo: one('ufo', 'UFO', 'My UFO'),
  fantom: one('fantom', 'Fantom', 'My Fantom'),
  hedera: one('hedera', 'Hedera', 'My Hedera'),
  polygon: one('polygon', 'Polygon', 'My Polygon'),
  avalanche: one('avalanche', 'Avalanche', 'My Avalanche'),
  binancesmartchain: one('binancesmartchain', 'BNB', 'My Binance Smart Chain'),
  opbnb: one('opbnb', 'BNB', 'My opBNB'),
  liberland: one('liberland', 'Liberland', 'My Liberland'),
  coreum: one('coreum', 'TX', 'My TX'),
  osmosis: one('osmosis', 'Osmosis', 'My Osmosis'),
  thorchainrune: one('thorchainrune', 'THORChain', 'My Thorchain'),
  thorchainrunestagenet: one(
    'thorchainrunestagenet',
    'THORChain',
    'My Thorchain Stagenet'
  ),
  bobevm: one('bobevm', 'BOB', 'My BOB'),
  mayachain: one('mayachain', 'MAYAChain', 'My MAYAChain'),
  monad: one('monad', 'Monad', 'My Monad'),
  nym: one('nym', 'Nym', 'My Nym'),
  abstract: one('abstract', 'Abstract', 'My Abstract'),
  algorand: one('algorand', 'Algorand', 'My Algorand'),
  amoy: one('amoy', 'Amoy', 'My Amoy'),
  robinhood: one('robinhood', 'Robinhood', 'My Robinhood Chain'),
  arc: one('arc', 'Arc', 'My Arc'),
  arbitrum: one('arbitrum', 'Arbitrum One', 'My Arbitrum'),
  axelar: one('axelar', 'Axelar', 'My Axelar'),
  base: one('base', 'Base', 'My Base'),
  bitcointestnet: one(
    'bitcointestnet',
    'Bitcoin Testnet',
    'My Bitcoin Testnet'
  ),
  bitcointestnet4: one(
    'bitcointestnet4',
    'Bitcoin Testnet',
    'My Bitcoin Testnet'
  ),
  cardano: one('cardano', 'Cardano', 'My Cardano'),
  cardanotestnet: one('cardanotestnet', 'Cardano', 'My Cardano Testnet'),
  celo: one('celo', 'Celo', 'My Celo'),
  cosmoshub: one('cosmoshub', 'Cosmos Hub', 'My Cosmos Hub'),
  dogecoin: one('dogecoin', 'Dogecoin', 'My Doge'),
  ecashbitcoin: segwit('ecashbitcoin', 'eCash', 'My eCash (ECX)'),
  // By its code: a beta build's betanet row comes before it for "eCash".
  ecash: one('ecash', 'XEC', 'My eCash'),
  ethereumpow: one('ethereumpow', 'EthereumPoW', 'My Ethereum POW'),
  filecoin: fromBuild(one('filecoin', 'Filecoin', 'My Filecoin', 'FIL')),
  filecoinfevm: one('filecoinfevm', 'Filecoin', 'My Filecoin FEVM'),
  filecoinfevmcalibration: one(
    'filecoinfevmcalibration',
    'Filecoin',
    'My Filecoin FEVM (Calibration)'
  ),
  fio: one('fio', 'FIO', 'My FIO'),
  holesky: one('holesky', 'Holesky', 'My Holesky'),
  hyperevm: one('hyperevm', 'HyperEVM', 'My HyperEVM'),
  pivx: one('pivx', 'PIVX', 'My PIVX'),
  pulsechain: one('pulsechain', 'PulseChain', 'My PulseChain'),
  sepolia: one('sepolia', 'Sepolia', 'My Sepolia'),
  sonic: one('sonic', 'Sonic', 'My Sonic'),

  binance: KEYS_ONLY,
  bitcoingold: KEYS_ONLY,
  bitcoinsv: KEYS_ONLY,
  botanix: KEYS_ONLY,
  eboost: KEYS_ONLY,
  eos: KEYS_ONLY,
  smartcash: KEYS_ONLY,
  telos: KEYS_ONLY,
  wax: KEYS_ONLY,

  bitcoincashtestnet: TABLE_OFF,
  bitcoingoldtestnet: TABLE_OFF,
  liberlandtestnet: TABLE_OFF,

  ecashbitcoinbetanet: { notOffered: 'only a beta build offers it' }
}

/** Every row the app offers, in the order `WALLET_TYPES` has them. */
export const WALLET_TYPE_ROWS: WalletTypeRow[] = Object.values(
  WALLET_TYPES
).flatMap(entry => (Array.isArray(entry) ? entry : []))

/** The rows as `selectAssets` takes them, one group for each search. */
export function walletTypeGroups(
  from: WalletTypeRow[] = WALLET_TYPE_ROWS
): AssetGroup[] {
  const searches = new Set(from.map(({ search }) => search))
  return [...searches].map(search => {
    const rows = from.filter(row => row.search === search)
    return {
      search,
      rows: rows.map(({ key }) => key),
      fromBuild: rows
        .filter(({ fromBuild }) => fromBuild === true)
        .map(({ key }) => key)
    }
  })
}

/** The plugins whose wallets the CLI loads. */
export const CLI_WALLET_PLUGINS: string[] = Object.entries(
  WALLET_TYPES
).flatMap(([pluginId, entry]) =>
  Array.isArray(entry) && entry.every(row => row.phoneCode == null)
    ? [pluginId]
    : []
)

/** The row with a create key, found by a search of its own. */
function rowFor(search: string, key: string): WalletTypeRow {
  const row = WALLET_TYPE_ROWS.find(row => row.key === key)
  if (row == null) throw new Error(`No wallet type has the key ${key}`)
  return { ...row, search }
}

/**
 * The types a private key imports into. The rows up to Liberland take one key,
 * and each row after it a key of its own kind.
 *
 * Of the chains left out, Tron takes the same key as Ethereum by code of its
 * own, `importPrivateKey` in edge-currency-accountbased's `TronTools`, whose
 * check refuses every valid hexadecimal key ("Invalid private key"). Give it a
 * row once that is fixed. The other EVM chains do it with the same code as
 * Ethereum. Every other chain, a privacy coin too, imports only a phrase.
 *
 * The runner's `KEY_KINDS` (runner/oneRun.ts) lists the same types by key, and
 * a test there holds the two together.
 */
export const PRIVATE_KEY_IMPORTS: WalletTypeRow[] = [
  rowFor('Ethereum', 'create-wallet:ethereum-ethereum'),
  rowFor('Base', 'create-wallet:base-base'),
  // Two rows by one search, which costs as much as one:
  rowFor('anc', 'create-wallet:avalanche-avalanche'),
  rowFor('anc', 'create-wallet:binancesmartchain-binancesmartchain'),
  rowFor('Hedera', 'create-wallet:hedera-hedera'),
  rowFor('Sui', 'create-wallet:sui-sui'),
  rowFor('Polkadot', 'create-wallet:polkadot-polkadot'),
  rowFor('Liberland', 'create-wallet:liberland-liberland'),
  rowFor('Solana', 'create-wallet:solana-solana'),
  rowFor('Stellar', 'create-wallet:stellar-stellar'),
  rowFor('FIO', 'create-wallet:fio-fio'),
  rowFor('XRP', 'create-wallet:ripple-ripple')
]

/** Twelve of the types a 24-word seed imports into, each found by itself. */
export const SEED_IMPORTS: WalletTypeRow[] = [
  rowFor('Bitcoin no Segwit', 'create-wallet:bitcoin-bip44-bitcoin'),
  rowFor('Litecoin no Segwit', 'create-wallet:litecoin-bip44-litecoin'),
  rowFor('DigiByte no Segwit', 'create-wallet:digibyte-bip44-digibyte'),
  rowFor('Bitcoin Cash', 'create-wallet:bitcoincash-bitcoincash'),
  rowFor('Dogecoin', 'create-wallet:dogecoin-dogecoin'),
  rowFor('Dash', 'create-wallet:dash-dash'),
  rowFor('PIVX', 'create-wallet:pivx-pivx'),
  rowFor('Ethereum', 'create-wallet:ethereum-ethereum'),
  rowFor('Ethereum Classic', 'create-wallet:ethereumclassic-ethereumclassic'),
  rowFor('XRP', 'create-wallet:ripple-ripple'),
  rowFor('Osmosis', 'create-wallet:osmosis-osmosis'),
  rowFor('Zcash', 'create-wallet:zcash-zcash')
]
