import { describe, expect, it } from '@jest/globals'

import { stripBreadcrumbUrls } from '../../util/stripBreadcrumbUrls'

describe('stripBreadcrumbUrls', () => {
  it('shortens the URLs and keeps the rest', () => {
    expect(
      stripBreadcrumbUrls({
        category: 'xhr',
        data: {
          method: 'GET',
          status_code: 403,
          url: 'https://a.com/api?t=token'
        }
      })
    ).toEqual({
      category: 'xhr',
      data: {
        method: 'GET',
        status_code: 403,
        url: 'https://a.com/api?<redacted>'
      }
    })
  })

  it('leaves a breadcrumb with no data alone', () => {
    const breadcrumb = { message: 'Pressed a button' }
    expect(stripBreadcrumbUrls(breadcrumb)).toBe(breadcrumb)
  })
})
