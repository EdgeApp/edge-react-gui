/**
 * The links scenarios open on a phone, the only place they are spelled:
 * specs and rigs may not spell a link (the lint's `hostname` rule), so they
 * take each one from here, as the stack link comes from `stackLink.ts`. It
 * imports nothing, so a spec may import it.
 */

/**
 * The Edge login link for a lobby, `edge://edge/<lobbyId>`, which the app
 * opens on its Edge Login scene (`DeepLinkParser.ts`, `edgeLogin`). The CLI's
 * `request-edge-login` answers the same link as its `uri`.
 */
export function edgeLoginLinkOf(lobbyId: string): string {
  return `edge://edge/${encodeURIComponent(lobbyId)}`
}

/**
 * The password recovery link for a recovery key,
 * `edge://recovery?token=<key>`, the form the app parses on both platforms
 * (`DeepLinkParser.ts`, `recovery`). The app signs out and asks for the
 * account's username. The key is a secret: the runner hides it, as any key
 * field the CLI answers.
 */
export function recoveryLinkOf(recoveryKey: string): string {
  return `edge://recovery?token=${encodeURIComponent(recoveryKey)}`
}

/**
 * A recovery key no account has: the base58 of 32 random bytes, so core's
 * `fetchRecovery2Questions` parses it and asks the server, whose no-account
 * answer login-ui shows as `recovery_by_username_error`. A token that is not
 * base58 would fail to parse first, with core's own message. It is no
 * secret, so the runner does not hide it.
 */
export const RECOVERY_UNKNOWN_KEY =
  'HNVrcB1oAfeAqupL37vup2ahGJRKyzc65BDozaLFfMej'

/**
 * A WalletConnect v2 pairing uri for a topic no dapp holds. The app pairs
 * with it and waits for a proposal that never comes. Each link kind has its
 * own: WalletConnect refuses at once to pair a topic it already holds.
 */
const wcPairingUri = (topic: string, symKey: string): string =>
  `wc:${topic}@2?relay-protocol=irn&symKey=${symKey}`

const EDGE_WC_PAIRING = wcPairingUri(
  '29186f1c8a7d8ed30b1c733f5fedc1442a55c729933d5be15f1a87aa294d2bc1',
  'c09ae3e607bd43dd2d82de5f2edd64898464689ac249e227d17815b0ac64f3e2'
)

const WC_PAIRING = wcPairingUri(
  '9f5290ea4abc8e5d331a6a53f06b9385f99110ab332d20799c018a9e78854c6c',
  'eee1c883447af86b36108b04acec06bb1675244b51ab76a136c5ca8496ea3d96'
)

/** The issue the first pairing fails on, once the app has been open a while. */
export const FIRST_PAIRING_ISSUE =
  'https://github.com/EdgeApp/edge-react-gui/issues/6422'

/**
 * The issue a request for a Bitcoin or an Ether address fails on: the app
 * offers the wallets of other chains that use the code too, or none.
 */
export const SHARED_CODES_ISSUE =
  'https://github.com/EdgeApp/edge-react-gui/issues/6424'

/** The host of the dapp the WalletConnect scenarios pair with, as the app lists it. */
export const DAPP_HOST = 'playground.thirdweb.com'

/** The dapp's page that shows Sign-In with Ethereum (`rigs/dapp.ts`). */
export const DAPP_URL = `https://${DAPP_HOST}/wallets/auth`

/**
 * The link that hands the app a dapp's own WalletConnect pairing uri,
 * `edge://wc?uri=<uri>`: an iPhone does not claim `wc:`. The uri holds the
 * pairing's key.
 */
export function walletConnectLinkOf(uri: string): string {
  return `edge://wc?uri=${encodeURIComponent(uri)}`
}

export interface AddressRequest {
  /** The assets asked for: `BTC-ETH_ETH` is Bitcoin and Ether. */
  codes: string
  /** Who asks, as the app shows it. */
  payer: string
  /** The page the app opens in the phone's browser, with the addresses. */
  redir?: string
  /** Where the app posts the addresses. */
  post?: string
}

/**
 * The link another app or site asks the user's addresses with,
 * `edge://reqaddr?codes=…&payer=…&redir=…`.
 */
export function addressRequestLinkOf(request: AddressRequest): string {
  const query = Object.entries(request)
    .filter(([, value]) => value != null)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
  return `edge://reqaddr?${query.join('&')}`
}

/** A page of a stack's server that nothing serves, whose requests its log holds. */
export function unservedUrlOf(hostUrl: string, path: string): string {
  return new URL(path, hostUrl).href
}

/** The kinds of link the routing scenario opens once signed in, in its order. */
export type RoutingKind =
  | 'pay'
  | 'send'
  | 'swap'
  | 'buy'
  | 'scene'
  | 'edgeWc'
  | 'wc'
  | 'promotion'
  | 'recovery'

export interface RoutingLink {
  kind: RoutingKind
  /** The phones that claim the link's scheme: an iPhone does not claim `wc:`. */
  platforms: ReadonlyArray<'android' | 'ios'>
}

const BOTH = ['android', 'ios'] as const

/**
 * The kinds of link the routing scenario opens once signed in, in its
 * order, with the phones each opens on; the spec checks the scene each
 * reaches. `recovery` is last: it signs the phone out.
 */
export const ROUTING_LINKS: readonly RoutingLink[] = [
  { kind: 'pay', platforms: BOTH },
  { kind: 'send', platforms: BOTH },
  { kind: 'swap', platforms: BOTH },
  { kind: 'buy', platforms: BOTH },
  { kind: 'scene', platforms: BOTH },
  { kind: 'edgeWc', platforms: BOTH },
  { kind: 'wc', platforms: ['android'] },
  { kind: 'promotion', platforms: BOTH },
  { kind: 'recovery', platforms: BOTH }
]

/** A Bitcoin payment link, `bitcoin:<address>`, which opens the Send scene. */
export function bitcoinLinkOf(address: string): string {
  return `bitcoin:${address}`
}

/**
 * The link of a routing kind. `pay` carries a Bitcoin address of the
 * account's, and only it reads `address`.
 */
export function routingLinkOf(
  kind: RoutingKind,
  opts: { address: string }
): string {
  switch (kind) {
    case 'pay':
      return `edge://pay/bitcoin/${encodeURIComponent(opts.address)}`
    case 'send':
      return 'edge://send'
    case 'swap':
      return 'edge://swap'
    case 'buy':
      return 'edge://buy'
    case 'scene':
      return 'edge://scene/swapSettings'
    case 'edgeWc':
      return walletConnectLinkOf(EDGE_WC_PAIRING)
    case 'wc':
      return WC_PAIRING
    case 'promotion':
      return 'edge://promotion/e2etest'
    case 'recovery':
      return recoveryLinkOf(RECOVERY_UNKNOWN_KEY)
  }
}

/** The currency plugins whose payment requests the scan scenario reads. */
export type PayeePlugin =
  | 'bitcoin'
  | 'litecoin'
  | 'ethereum'
  | 'base'
  | 'solana'
  | 'ripple'
  | 'stellar'
  | 'cosmoshub'

export interface AssetLink {
  /** The row's name, as its checkpoints and its image have it. */
  row: string
  /** The one plugin whose wallet reads the request. */
  pluginId: PayeePlugin
  /** The amount asked for, in the units of the request. */
  asks: string
  /** The same amount as the Send scene writes it. */
  amount: string
  /** The code of the asset sent, as the Send scene names it by the wallet. */
  code: string
  /** The memo or tag the request carries, and the title Send gives its row. */
  memo?: { title: string; value: string }
  /**
   * The address paid, for a chain whose plugin refuses a spend to the
   * wallet's own, which the Send scene shows as an unexpected error. By
   * default it is the wallet's own.
   */
  payee?: string
}

/** USDC on Ethereum, which the app has built in, by its token id. */
export const USDC_TOKEN_ID = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'

/**
 * The payment requests the scan scenario reads, in its order. Every amount
 * and memo is a row's own, so that no scene left from another row passes for
 * it.
 */
export const ASSET_LINKS: readonly AssetLink[] = [
  {
    row: 'bitcoin',
    pluginId: 'bitcoin',
    asks: '0.00011',
    amount: '0.00011 BTC',
    code: 'BTC'
  },
  {
    row: 'litecoin',
    pluginId: 'litecoin',
    asks: '0.0012',
    amount: '0.0012 LTC',
    code: 'LTC'
  },
  {
    row: 'ethereum',
    pluginId: 'ethereum',
    asks: '1300000000000000',
    amount: '0.0013 ETH',
    code: 'ETH'
  },
  {
    row: 'base',
    pluginId: 'base',
    asks: '1400000000000000',
    amount: '0.0014 ETH',
    code: 'ETH'
  },
  {
    row: 'solana',
    pluginId: 'solana',
    asks: '0.015',
    amount: '0.015 SOL',
    code: 'SOL',
    memo: { title: 'Transaction Memo', value: 'e2e-solana' },
    // The mint of wrapped SOL:
    payee: 'So11111111111111111111111111111111111111112'
  },
  {
    row: 'ripple',
    pluginId: 'ripple',
    asks: '1.6',
    amount: '1.6 XRP',
    code: 'XRP',
    memo: { title: 'Destination Tag', value: '1600016' },
    // The ledger's first account:
    payee: 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh'
  },
  {
    row: 'stellar',
    pluginId: 'stellar',
    asks: '1.7',
    amount: '1.7 XLM',
    code: 'XLM',
    // The plugin refuses a memo that is not a whole number:
    memo: { title: 'Memo Text', value: '1700017' },
    // The issuer of USDC on Stellar:
    payee: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
  },
  {
    row: 'cosmoshub',
    pluginId: 'cosmoshub',
    asks: '0.018',
    amount: '0.018 ATOM',
    code: 'ATOM',
    memo: { title: 'Transaction Memo', value: 'e2e-cosmos' }
  },
  {
    row: 'token',
    pluginId: 'ethereum',
    asks: '1900000',
    amount: '1.9 USDC',
    code: 'USDC'
  },
  {
    row: 'edgePay',
    pluginId: 'bitcoin',
    asks: '0.00021',
    amount: '0.00021 BTC',
    code: 'BTC'
  }
]

/**
 * The address a row pays, given its wallet's own, as the Send scene shows
 * it: an EVM one in lower case, as the plugin answers it.
 */
export function shownAddressOf(row: AssetLink, address: string): string {
  if (row.payee != null) return row.payee
  return row.pluginId === 'ethereum' || row.pluginId === 'base'
    ? address.toLowerCase()
    : address
}

/** A row's payment request, given its wallet's own address. */
export function assetUriOf(row: AssetLink, address: string): string {
  const { asks, memo, pluginId } = row
  const to = shownAddressOf(row, address)
  if (row.row === 'token')
    return `ethereum:0x${USDC_TOKEN_ID}@1/transfer?address=${to}&uint256=${asks}`
  if (row.row === 'edgePay') return `edge://pay/bitcoin/${to}?amount=${asks}`
  switch (pluginId) {
    case 'ethereum':
      return `ethereum:${to}@1?value=${asks}`
    case 'base':
      // Base takes `ethereum:` only with its own chain id:
      return `ethereum:${to}@8453?value=${asks}`
    case 'ripple':
      return `ripple:${to}?amount=${asks}&dt=${memo?.value ?? ''}`
    case 'stellar':
      // The plugin takes only the scheme the app writes itself:
      return `web+stellar:${to}?amount=${asks}&memo=${memo?.value ?? ''}`
    default:
      return `${pluginId}:${to}?amount=${asks}${
        memo == null ? '' : `&memo=${memo.value}`
      }`
  }
}
