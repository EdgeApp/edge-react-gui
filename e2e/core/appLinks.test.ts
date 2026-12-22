import { describe, expect, it } from '@jest/globals'

import { edgeLoginLinkOf, recoveryLinkOf } from './appLinks'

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
