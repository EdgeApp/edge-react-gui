import { describe, expect, it } from '@jest/globals'

import { base58 } from '../../src/util/encoding'
import {
  bitcoinLinkOf,
  edgeLoginLinkOf,
  RECOVERY_UNKNOWN_KEY,
  recoveryLinkOf,
  ROUTING_LINKS,
  routingLinkOf
} from './appLinks'

describe('edgeLoginLinkOf', () => {
  it('puts the lobby id in the Edge login link', () => {
    expect(edgeLoginLinkOf('7pVvZ3Ksd2Nq')).toBe('edge://edge/7pVvZ3Ksd2Nq')
    // As the app reads it back, one path part:
    expect(new URL(edgeLoginLinkOf('a/b')).pathname).toBe('/a%2Fb')
  })
})

describe('recoveryLinkOf', () => {
  it('puts the key in the token, encoded', () => {
    expect(recoveryLinkOf('2vQhHyL8fX')).toBe(
      'edge://recovery?token=2vQhHyL8fX'
    )
    // As the app reads it back, the whole key:
    const link = new URL(recoveryLinkOf('a&b=c d'))
    expect(link.search).toBe('?token=a%26b%3Dc%20d')
    expect(link.searchParams.get('token')).toBe('a&b=c d')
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
    // As the app reads it back (`DeepLinkParser.ts`, `wc`):
    const uri = decodeURIComponent(link.replace(/.*uri=/, ''))
    expect(uri).toMatch(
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
