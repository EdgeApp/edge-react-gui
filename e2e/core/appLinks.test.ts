import { describe, expect, it } from '@jest/globals'

import { parseDeepLink } from '../../src/util/DeepLinkParser'
import { base58 } from '../../src/util/encoding'
import {
  addressRequestLinkOf,
  ASSET_LINKS,
  assetUriOf,
  bitcoinLinkOf,
  edgeLoginLinkOf,
  RECOVERY_UNKNOWN_KEY,
  recoveryLinkOf,
  ROUTING_LINKS,
  routingLinkOf,
  shownAddressOf,
  unservedUrlOf,
  walletConnectLinkOf
} from './appLinks'

describe('edgeLoginLinkOf', () => {
  it('puts the lobby id in the Edge login link', () => {
    expect(edgeLoginLinkOf('7pVvZ3Ksd2Nq')).toBe('edge://edge/7pVvZ3Ksd2Nq')
    // As the app's parser reads it back:
    expect(parseDeepLink(edgeLoginLinkOf('7pVvZ3Ksd2Nq'))).toEqual({
      type: 'edgeLogin',
      lobbyId: '7pVvZ3Ksd2Nq'
    })
    // One path part:
    expect(new URL(edgeLoginLinkOf('a/b')).pathname).toBe('/a%2Fb')
  })
})

describe('recoveryLinkOf', () => {
  it('puts the key in the token, encoded', () => {
    expect(recoveryLinkOf('2vQhHyL8fX')).toBe(
      'edge://recovery?token=2vQhHyL8fX'
    )
    // As the app's parser reads it back, the whole key:
    expect(parseDeepLink(recoveryLinkOf('2vQhHyL8fX'))).toEqual({
      type: 'passwordRecovery',
      passwordRecoveryKey: '2vQhHyL8fX'
    })
    expect(new URL(recoveryLinkOf('a&b=c d')).search).toBe(
      '?token=a%26b%3Dc%20d'
    )
  })
})

describe('routing links', () => {
  const address = 'bc1qexampleaddress'
  const linkOf = (kind: Parameters<typeof routingLinkOf>[0]): string =>
    routingLinkOf(kind, { address })
  /** The pairing uri a WalletConnect link carries, wherever it carries it. */
  const pairingOf = (link: string): URL => {
    const url = new URL(link)
    return new URL(
      url.protocol === 'edge:' ? url.searchParams.get('uri') ?? '' : link
    )
  }

  it('puts the address in the pay link', () => {
    expect(linkOf('pay')).toBe(`edge://pay/bitcoin/${address}`)
    expect(bitcoinLinkOf(address)).toBe(`bitcoin:${address}`)
  })

  it('spells each link as the app routes it', () => {
    const payment = {
      type: 'other',
      protocol: 'bitcoin',
      uri: `bitcoin:${address}`
    }
    expect(parseDeepLink(linkOf('pay'))).toEqual(payment)
    expect(parseDeepLink(bitcoinLinkOf(address))).toEqual(payment)
    expect(parseDeepLink(linkOf('send'))).toEqual({
      type: 'send',
      stealth: false
    })
    expect(parseDeepLink(linkOf('swap'))).toEqual({ type: 'swap' })
    expect(parseDeepLink(linkOf('buy'))).toEqual({
      type: 'rampCreate',
      direction: 'buy'
    })
    expect(parseDeepLink(linkOf('scene'))).toEqual({
      type: 'scene',
      sceneName: 'swapSettings',
      query: {}
    })
    for (const kind of ['edgeWc', 'wc'] as const)
      expect(parseDeepLink(linkOf(kind))).toEqual({
        type: 'walletConnect',
        uri: pairingOf(linkOf(kind)).href
      })
    expect(parseDeepLink(linkOf('promotion'))).toEqual({
      type: 'promotion',
      installerId: 'e2etest'
    })
    expect(parseDeepLink(linkOf('recovery'))).toEqual({
      type: 'passwordRecovery',
      passwordRecoveryKey: RECOVERY_UNKNOWN_KEY
    })
  })

  it('links each signed-in kind to its own scene', () => {
    expect(linkOf('send')).toBe('edge://send')
    expect(linkOf('swap')).toBe('edge://swap')
    expect(linkOf('buy')).toBe('edge://buy')
    expect(linkOf('scene')).toBe('edge://scene/swapSettings')
    expect(linkOf('promotion')).toBe('edge://promotion/e2etest')
  })

  it('encodes the pairing uri in the edge://wc link', () => {
    const link = linkOf('edgeWc')
    expect(link.startsWith('edge://wc?uri=wc%3A')).toBe(true)
    expect(pairingOf(link).href).toMatch(
      /^wc:[0-9a-f]{64}@2\?relay-protocol=irn&symKey=[0-9a-f]{64}$/
    )
  })

  it('gives each WalletConnect kind its own topic and key', () => {
    const edgeWc = pairingOf(linkOf('edgeWc'))
    const wc = pairingOf(linkOf('wc'))
    expect(wc.protocol).toBe('wc:')
    expect(wc.pathname).not.toBe(edgeWc.pathname)
    expect(wc.searchParams.get('symKey')).not.toBe(
      edgeWc.searchParams.get('symKey')
    )
  })

  it('opens wc: on Android alone', () => {
    const platformsOf = (kind: string): unknown =>
      ROUTING_LINKS.find(row => row.kind === kind)?.platforms
    expect(platformsOf('wc')).toEqual(['android'])
    for (const row of ROUTING_LINKS.filter(row => row.kind !== 'wc'))
      expect(row.platforms).toEqual(['android', 'ios'])
  })

  it('ends with a recovery link of a base58 key no account has', () => {
    expect(ROUTING_LINKS[ROUTING_LINKS.length - 1].kind).toBe('recovery')
    expect(linkOf('recovery')).toBe(recoveryLinkOf(RECOVERY_UNKNOWN_KEY))
    expect(RECOVERY_UNKNOWN_KEY).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/)
    expect(base58.parse(RECOVERY_UNKNOWN_KEY)).toHaveLength(32)
  })

  it('spells every link as a URL of its scheme', () => {
    const schemes = ROUTING_LINKS.map(row => new URL(linkOf(row.kind)).protocol)
    expect(schemes).toEqual([
      'edge:',
      'edge:',
      'edge:',
      'edge:',
      'edge:',
      'edge:',
      'wc:',
      'edge:',
      'edge:'
    ])
    expect(new URL(bitcoinLinkOf(address)).protocol).toBe('bitcoin:')
  })
})

describe('asset payment requests', () => {
  const EVM = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'
  const evm = EVM.toLowerCase()
  const uriOf = (name: string, address: string): string => {
    const link = ASSET_LINKS.find(({ row }) => row === name)
    if (link == null) throw new Error(`No row ${name}`)
    return assetUriOf(link, address)
  }

  it('spells each request for the address given', () => {
    const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const expected: Record<string, [string, string]> = {
      bitcoin: ['bc1q', 'bitcoin:bc1q?amount=0.00011'],
      litecoin: ['ltc1', 'litecoin:ltc1?amount=0.0012'],
      ethereum: [EVM, `ethereum:${evm}@1?value=1300000000000000`],
      base: [EVM, `ethereum:${evm}@8453?value=1400000000000000`],
      solana: [
        'own',
        'solana:So11111111111111111111111111111111111111112?amount=0.015&memo=e2e-solana'
      ],
      ripple: [
        'own',
        'ripple:rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh?amount=1.6&dt=1600016'
      ],
      stellar: [
        'own',
        'web+stellar:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN?amount=1.7&memo=1700017'
      ],
      cosmoshub: ['cosmos1', 'cosmoshub:cosmos1?amount=0.018&memo=e2e-cosmos'],
      token: [
        EVM,
        `ethereum:${usdc}@1/transfer?address=${evm}&uint256=1900000`
      ],
      edgePay: ['bc1q', 'edge://pay/bitcoin/bc1q?amount=0.00021']
    }
    expect(ASSET_LINKS.map(({ row }) => row)).toEqual(Object.keys(expected))
    for (const [row, [address, uri]] of Object.entries(expected))
      expect(uriOf(row, address)).toBe(uri)
  })

  it('reaches the wallets whole through the parser of the app', () => {
    for (const { row } of ASSET_LINKS) {
      const uri = uriOf(row, 'address')
      const [protocol] = uri.split(':')
      expect(parseDeepLink(uri)).toEqual(
        row === 'edgePay'
          ? {
              type: 'other',
              protocol: 'bitcoin',
              uri: 'bitcoin:address?amount=0.00021'
            }
          : { type: 'other', protocol, uri }
      )
    }
  })

  it('gives each row an amount and a memo of its own', () => {
    const unique = (texts: string[]): number => new Set(texts).size
    expect(unique(ASSET_LINKS.map(({ amount }) => amount))).toBe(10)
    const memos = ASSET_LINKS.flatMap(({ memo }) => memo?.value ?? [])
    expect(unique(memos)).toBe(4)
  })

  it('shows the address paid, and only an EVM one in lower case', () => {
    for (const link of ASSET_LINKS)
      expect(shownAddressOf(link, EVM)).toBe(
        link.payee ??
          (['ethereum', 'base', 'token'].includes(link.row) ? evm : EVM)
      )
  })
})

describe('walletConnectLinkOf', () => {
  it("hands the app the dapp's whole uri", () => {
    const uri = 'wc:topic@2?relay-protocol=irn&symKey=key'
    expect(parseDeepLink(walletConnectLinkOf(uri))).toEqual({
      type: 'walletConnect',
      uri
    })
  })
})

describe('addressRequestLinkOf', () => {
  it('asks for the assets, as the app reads it back', () => {
    const page = unservedUrlOf('https://info.p07.example.test', '/a-page')
    expect(page).toBe('https://info.p07.example.test/a-page')
    const request = { codes: 'BTC-ETH_ETH', payer: 'E2E Shop' }
    const assets = [
      { nativeCode: 'BTC', tokenCode: 'BTC' },
      { nativeCode: 'ETH', tokenCode: 'ETH' }
    ]
    expect(
      parseDeepLink(addressRequestLinkOf({ ...request, redir: page }))
    ).toEqual({
      type: 'requestAddress',
      assets,
      payer: 'E2E Shop',
      redir: page,
      post: undefined
    })
    expect(
      parseDeepLink(addressRequestLinkOf({ ...request, post: page }))
    ).toMatchObject({ post: page, redir: undefined })
  })
})
