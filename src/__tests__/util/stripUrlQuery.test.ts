import { afterEach, describe, expect, it, jest } from '@jest/globals'

import { ENV } from '../../env'
import { logUrl, stripUrlQuery } from '../../util/stripUrlQuery'

describe('stripUrlQuery', () => {
  it.each([
    [
      'https://buy.moonpay.com/sell/quote?apiKey=pk_live&walletAddress=bc1q',
      'https://buy.moonpay.com/sell/quote?<redacted>'
    ],
    [
      'https://widget.mtpelerin.com/#hash=abc',
      'https://widget.mtpelerin.com/?<redacted>'
    ],
    ['https://a.com/x#frag?key=1', 'https://a.com/x?<redacted>'],
    ['https://a.com/path', 'https://a.com/path'],
    [
      'edge://fiatprovider/buy/simplex?orderId=1',
      'edge://fiatprovider/buy/simplex?<redacted>'
    ]
  ])('shortens %s', (url, expected) => {
    expect(stripUrlQuery(url)).toBe(expected)
  })
})

describe('logUrl', () => {
  const { DEBUG_VERBOSE_LOGGING } = ENV
  afterEach(() => {
    ENV.DEBUG_VERBOSE_LOGGING = DEBUG_VERBOSE_LOGGING
    jest.restoreAllMocks()
  })

  it('logs in verbose builds only', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})

    ENV.DEBUG_VERBOSE_LOGGING = false
    logUrl('Opening', 'https://a.com/x?key=1')
    expect(log).not.toHaveBeenCalled()

    ENV.DEBUG_VERBOSE_LOGGING = true
    logUrl('Opening', 'https://a.com/x?key=1')
    expect(log.mock.calls).toEqual([['Opening: https://a.com/x?<redacted>']])
  })
})
