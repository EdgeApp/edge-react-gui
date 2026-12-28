import { describe, expect, it } from '@jest/globals'
import type { EdgeAddress, EdgeCurrencyWallet } from 'edge-core-js'

import {
  getPublicAddress,
  isReturnUrl,
  makeErrorFilter,
  warnOnce
} from '../../../../plugins/gui/providers/common'

describe('getPublicAddress', () => {
  const makeWallet = (addresses: EdgeAddress[]): EdgeCurrencyWallet =>
    ({ getAddresses: async () => addresses } as unknown as EdgeCurrencyWallet)
  const segwit: EdgeAddress = {
    addressType: 'segwitAddress',
    publicAddress: 'bc1q'
  }

  it('prefers the publicAddress entry', async () => {
    const legacy = { addressType: 'publicAddress', publicAddress: '3abc' }
    const wallet = makeWallet([segwit, legacy])
    expect(await getPublicAddress(wallet, null)).toBe('3abc')
  })

  it('falls back to the first address', async () => {
    expect(await getPublicAddress(makeWallet([segwit]), null)).toBe('bc1q')
  })

  it('throws when the wallet has no address', async () => {
    await expect(getPublicAddress(makeWallet([]), null)).rejects.toThrow(
      'No addresses available'
    )
  })
})

describe('isReturnUrl', () => {
  it('matches the claimed deep.edge.app host per kind', () => {
    expect(
      isReturnUrl('https://deep.edge.app/redirect/payment/', 'payment')
    ).toBe(true)
    expect(
      isReturnUrl('https://deep.edge.app/redirect/success/', 'success')
    ).toBe(true)
    expect(isReturnUrl('https://deep.edge.app/redirect/fail/', 'fail')).toBe(
      true
    )
    expect(
      isReturnUrl('https://deep.edge.app/redirect/cancel/', 'cancel')
    ).toBe(true)
  })

  it('also matches the legacy apex edge.app host so pre-switch orders still intercept', () => {
    expect(isReturnUrl('https://edge.app/redirect/payment/', 'payment')).toBe(
      true
    )
    expect(isReturnUrl('https://edge.app/redirect/success/', 'success')).toBe(
      true
    )
    expect(isReturnUrl('https://edge.app/redirect/fail/', 'fail')).toBe(true)
    expect(isReturnUrl('https://edge.app/redirect/cancel/', 'cancel')).toBe(
      true
    )
  })

  it('matches when the provider appends query params or path suffix (startsWith)', () => {
    expect(
      isReturnUrl(
        'https://deep.edge.app/redirect/payment/?orderId=abc',
        'payment'
      )
    ).toBe(true)
    expect(
      isReturnUrl('https://edge.app/redirect/success/?status=ok', 'success')
    ).toBe(true)
  })

  it('does not cross-match different kinds', () => {
    expect(
      isReturnUrl('https://deep.edge.app/redirect/success/', 'cancel')
    ).toBe(false)
    expect(
      isReturnUrl('https://deep.edge.app/redirect/cancel/', 'success')
    ).toBe(false)
  })

  it('rejects unrelated or look-alike hosts', () => {
    expect(
      isReturnUrl('https://evil.edge.app/redirect/payment/', 'payment')
    ).toBe(false)
    expect(
      isReturnUrl('https://deep.edge.app.evil.com/redirect/payment/', 'payment')
    ).toBe(false)
    expect(
      isReturnUrl('https://example.com/redirect/payment/', 'payment')
    ).toBe(false)
  })
})

describe('makeErrorFilter', () => {
  it('passes each different error through once until a success', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const { handleSuccess, isNewError } = makeErrorFilter('Test poll')
    expect(isNewError(new Error('offline'))).toBe(true)
    handleSuccess()
    expect(warn).not.toHaveBeenCalled()

    expect(isNewError(new Error('offline'))).toBe(true)
    expect(isNewError(new Error('offline'))).toBe(false)
    expect(isNewError(new Error('bad reply'))).toBe(true)
    expect(isNewError(new Error('offline'))).toBe(false)
    handleSuccess()
    expect(warn.mock.calls).toEqual([
      ['Test poll recovered after 2 repeated errors']
    ])
    expect(isNewError(new Error('offline'))).toBe(true)
    warn.mockRestore()
  })
})

describe('warnOnce', () => {
  it('logs each different warning once', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    warnOnce('first')
    warnOnce('first')
    warnOnce('second')
    expect(warn.mock.calls).toEqual([['first'], ['second']])
    warn.mockRestore()
  })
})
