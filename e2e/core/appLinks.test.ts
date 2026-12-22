import { describe, expect, it } from '@jest/globals'

import { edgeLoginLinkOf } from './appLinks'

describe('edgeLoginLinkOf', () => {
  it('puts the lobby id in the Edge login link', () => {
    expect(edgeLoginLinkOf('7pVvZ3Ksd2Nq')).toBe('edge://edge/7pVvZ3Ksd2Nq')
    // As the app reads it back, one path part:
    expect(new URL(edgeLoginLinkOf('a/b')).pathname).toBe('/a%2Fb')
  })
})
