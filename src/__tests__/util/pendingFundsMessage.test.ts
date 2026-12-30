import { describe, expect, it } from '@jest/globals'

import { lstrings } from '../../locales/strings'
import { getPendingFundsMessage } from '../../util/pendingFundsMessage'

describe('getPendingFundsMessage', () => {
  it("shows the plugin's own reason", () => {
    expect(getPendingFundsMessage(new Error('Wait for 3 more blocks'))).toBe(
      'Wait for 3 more blocks'
    )
  })

  it("falls back to the app's copy for an empty message", () => {
    expect(getPendingFundsMessage(new Error(''))).toBe(
      lstrings.send_funds_not_spendable_error_message
    )
  })
})
