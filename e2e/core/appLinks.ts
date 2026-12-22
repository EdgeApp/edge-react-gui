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
  /**
   * The text the link's scene shows, which no scene before it shows. Absent
   * where the link opens no scene of its own: `pay` shows the address it
   * carries, `promotion` nothing, `recovery` login-ui's username modal.
   */
  shows?: string
}

const BOTH = ['android', 'ios'] as const

/**
 * Every kind of link the app routes once signed in, in the order the
 * routing scenario opens them. `recovery` is last: it signs the phone out.
 */
export const ROUTING_LINKS: readonly RoutingLink[] = [
  { kind: 'pay', platforms: BOTH },
  { kind: 'send', platforms: BOTH, shows: 'Select Wallet to Send From' },
  { kind: 'swap', platforms: BOTH, shows: 'Select Source Wallet' },
  { kind: 'buy', platforms: BOTH, shows: 'Buy Crypto' },
  { kind: 'scene', platforms: BOTH, shows: 'Preferred Exchange' },
  { kind: 'edgeWc', platforms: BOTH, shows: 'WalletConnect' },
  { kind: 'wc', platforms: ['android'], shows: 'WalletConnect' },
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
      return `edge://wc?uri=${encodeURIComponent(EDGE_WC_PAIRING)}`
    case 'wc':
      return WC_PAIRING
    case 'promotion':
      return 'edge://promotion/e2etest'
    case 'recovery':
      return recoveryLinkOf(RECOVERY_UNKNOWN_KEY)
  }
}
