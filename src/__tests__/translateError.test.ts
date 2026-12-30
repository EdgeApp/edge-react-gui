import { describe, expect, test } from '@jest/globals'
import { PendingFundsError } from 'edge-core-js'

import { lstrings } from '../locales/strings'
import { translateError } from '../util/translateError'

/**
 * The shape a plugin error takes once it has crossed the yaob bridge out of
 * the edge-core-js plugin WebView: a plain Error carrying the original `name`
 * and `message`, with the prototype chain gone.
 */
const makeBridgedError = (name: string, message: string): Error =>
  Object.assign(new Error(message), { name })

describe('translateError', () => {
  test('shows the not-spendable copy for a bridged empty PendingFundsError', () => {
    expect(translateError(makeBridgedError('PendingFundsError', ''))).toBe(
      lstrings.send_funds_not_spendable_error_message
    )
  })

  test('shows the not-spendable copy for a local empty PendingFundsError', () => {
    expect(translateError(new PendingFundsError(''))).toBe(
      lstrings.send_funds_not_spendable_error_message
    )
  })

  test('keeps the message of a PendingFundsError that carries one', () => {
    expect(
      translateError(makeBridgedError('PendingFundsError', 'Repairing history'))
    ).toBe('Repairing history')
  })

  test('keeps the empty message of any other error', () => {
    expect(translateError(new Error(''))).toBe('')
  })
})
