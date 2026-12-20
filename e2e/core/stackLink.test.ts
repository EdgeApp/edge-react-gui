import { describe, expect, it } from '@jest/globals'

import { stackLinkOf } from './stackLink'

describe('stackLinkOf', () => {
  it('names the stack in the e2e stack link, encoded', () => {
    expect(stackLinkOf('p07')).toBe('edge://e2e/stack?name=p07')
    expect(stackLinkOf('a b&c')).toBe('edge://e2e/stack?name=a%20b%26c')
  })
})
