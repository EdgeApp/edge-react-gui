import { describe, expect, it } from '@jest/globals'
import parse from 'url-parse'

import { parseReturnLinkQuery } from '../../../../plugins/gui/util/returnLink'

const parseLink = (search: string): Record<string, string> =>
  Object.fromEntries(
    parseReturnLinkQuery(
      parse(`https://deep.edge.app/fiatprovider/buy/simplex${search}`, true)
        .query as Record<string, string | null>
    )
  )

describe('parseReturnLinkQuery', () => {
  it('reads a well-formed return link', () => {
    expect(parseLink('?status=success&orderId=abc-1')).toEqual({
      status: 'success',
      orderId: 'abc-1'
    })
  })

  it('recovers an order id appended with a second question mark', () => {
    expect(parseLink('?status=success?orderId=abc-1')).toEqual({
      status: 'success',
      orderId: 'abc-1'
    })
  })

  it('recovers every parameter after the second question mark', () => {
    expect(parseLink('?status=success?orderId=abc-1&token=a=b')).toEqual({
      status: 'success',
      orderId: 'abc-1',
      token: 'a=b'
    })
  })

  it('reads the status when nothing follows the second question mark', () => {
    expect(parseLink('?status=failure?')).toEqual({ status: 'failure' })
  })

  it('reads a value that starts with a question mark', () => {
    expect(parseLink('?status=?success')).toEqual({ status: 'success' })
  })

  it('keeps the first value of a repeated parameter', () => {
    expect(parseLink('?status=success?status=failure')).toEqual({
      status: 'success'
    })
  })

  it('leaves out parameters with no value', () => {
    expect(parseLink('?status=success&orderId=')).toEqual({ status: 'success' })
    expect(parseLink('')).toEqual({})
  })
})
