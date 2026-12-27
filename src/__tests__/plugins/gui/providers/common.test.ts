import { afterEach, describe, expect, it, jest } from '@jest/globals'

import {
  type FailureTracker,
  ignoreWhileRunning,
  isReturnUrl,
  makeFailureTracker,
  makePaymentReturnUrl
} from '../../../../plugins/gui/providers/common'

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

describe('makePaymentReturnUrl', () => {
  it('names the provider and a native asset', () => {
    expect(
      makePaymentReturnUrl('moonpay', { pluginId: 'bitcoin', tokenId: null })
    ).toBe('https://deep.edge.app/redirect/payment/moonpay/bitcoin/')
  })

  it('appends the token id to the asset segment', () => {
    expect(
      makePaymentReturnUrl('moonpay', {
        pluginId: 'arbitrum',
        tokenId: 'af88d065e77c8cc2239327c5edb3a432268e5831'
      })
    ).toBe(
      'https://deep.edge.app/redirect/payment/moonpay/arbitrum_af88d065e77c8cc2239327c5edb3a432268e5831/'
    )
  })

  it('percent-encodes a token id that carries reserved characters', () => {
    expect(
      makePaymentReturnUrl('moonpay', {
        pluginId: 'sui',
        tokenId: '0x2::sui::SUI/a b'
      })
    ).toBe(
      'https://deep.edge.app/redirect/payment/moonpay/sui_0x2%3A%3Asui%3A%3ASUI%2Fa%20b/'
    )
  })

  it('is still matched by isReturnUrl once the provider appends its query', () => {
    const redirectUrl = makePaymentReturnUrl('moonpay', {
      pluginId: 'arbitrum',
      tokenId: null
    })
    expect(isReturnUrl(redirectUrl, 'payment')).toBe(true)
    expect(
      isReturnUrl(
        `${redirectUrl}?transactionId=abc&baseCurrencyCode=eth_arbitrum`,
        'payment'
      )
    ).toBe(true)
    expect(isReturnUrl(redirectUrl, 'success')).toBe(false)
  })
})

describe('ignoreWhileRunning', () => {
  it('drops calls until the running one ends, even in failure', async () => {
    let fail: ((error: Error) => void) | undefined
    const action = jest.fn(async () => {
      await new Promise<void>((_resolve, reject) => {
        fail = reject
      })
    })
    const guarded = ignoreWhileRunning(action)
    const first = guarded()
    await guarded()
    expect(action).toHaveBeenCalledTimes(1)

    fail?.(new Error('refused'))
    await expect(first).rejects.toThrow('refused')
    guarded().catch(() => {
      // Never settles
    })
    expect(action).toHaveBeenCalledTimes(2)
  })
})

describe('makeFailureTracker', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  const makeTracker = (
    showAfter?: number
  ): {
    logs: string[]
    shown: string[]
    tracker: FailureTracker
    warnings: string[]
  } => {
    const logs: string[] = []
    const shown: string[] = []
    const warnings: string[] = []
    jest.spyOn(console, 'warn').mockImplementation(message => {
      warnings.push(message)
    })
    jest.spyOn(console, 'log').mockImplementation(message => {
      logs.push(message)
    })
    const tracker = makeFailureTracker({
      name: 'Poll',
      isQuiet: error => String(error).includes('busy'),
      show: error => {
        shown.push(String(error))
      },
      showAfter
    })
    return { logs, shown, tracker, warnings }
  }

  it('shows and logs each distinct cause once, with a count', () => {
    const { logs, shown, tracker, warnings } = makeTracker()
    tracker.fail(new Error('offline'))
    tracker.fail(new Error('offline'))
    tracker.fail(new Error('refused'))
    tracker.fail(new Error('offline'))
    tracker.finish()
    tracker.finish()
    expect(shown).toEqual(['Error: offline', 'Error: refused'])
    expect(warnings).toEqual([
      'Poll failed: Error: offline',
      'Poll failed: Error: refused'
    ])
    expect(logs).toEqual(['Poll ended after 4 failures in a row'])
  })

  it('logs a cause again after a recovery, but does not show it again', () => {
    const { shown, tracker, warnings } = makeTracker()
    tracker.fail(new Error('offline'))
    tracker.finish()
    tracker.fail(new Error('offline'))
    expect(shown).toEqual(['Error: offline'])
    expect(warnings).toEqual([
      'Poll failed: Error: offline',
      'Poll failed: Error: offline'
    ])
  })

  it('does not count quiet failures toward showing', () => {
    const { shown, tracker, warnings } = makeTracker(2)
    tracker.fail(new Error('busy'))
    tracker.fail(new Error('busy'))
    tracker.fail(new Error('offline'))
    expect(shown).toEqual([])
    tracker.fail(new Error('offline'))
    expect(shown).toEqual(['Error: offline'])
    expect(warnings).toEqual([
      'Poll failed: Error: busy',
      'Poll failed: Error: offline'
    ])
  })

  it('shows nothing before enough failures in a row', () => {
    const { shown, tracker } = makeTracker(2)
    tracker.fail(new Error('offline'))
    tracker.finish()
    tracker.fail(new Error('offline'))
    expect(shown).toEqual([])
    tracker.fail(new Error('offline'))
    expect(shown).toEqual(['Error: offline'])
  })

  it('logs an error that it cannot show', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const tracker = makeFailureTracker({
      name: 'Poll',
      show: async () => {
        throw new Error('No screen')
      }
    })
    tracker.fail(new Error('offline'))
    await Promise.resolve()
    await Promise.resolve()
    expect(warn).toHaveBeenLastCalledWith(
      'Poll failure not shown: Error: No screen'
    )
  })
})
