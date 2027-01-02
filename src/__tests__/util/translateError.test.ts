import { describe, expect, it } from '@jest/globals'
import { WalletShareError } from 'edge-core-js'

import { lstrings } from '../../locales/strings'
import { translateError } from '../../util/translateError'

describe('translateError', () => {
  it('says why a wallet share cannot go ahead', () => {
    expect(translateError(new WalletShareError('closed'))).toBe(
      lstrings.wallet_share_error_closed
    )
    expect(translateError(new WalletShareError('notFound'))).toBe(
      lstrings.wallet_share_error_not_found
    )
    expect(translateError(new WalletShareError('tooLarge'))).toBe(
      lstrings.wallet_share_error_too_large
    )
  })

  it('shows the message of an error it does not know', () => {
    expect(translateError(new Error('Something else'))).toBe('Something else')
  })
})
