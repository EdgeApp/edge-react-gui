import { describe, expect, it } from '@jest/globals'

import { redactBreadcrumb } from '../../util/redactBreadcrumb'

describe('redactBreadcrumb', () => {
  it('drops the path and query of a request URL', () => {
    expect(
      redactBreadcrumb({
        category: 'xhr',
        data: {
          method: 'GET',
          status_code: 500,
          url: 'https://azte.co/partners/someKey?CODE_1=1234&ADDRESS=bc1q'
        }
      })
    ).toEqual({
      category: 'xhr',
      data: { method: 'GET', status_code: 500, url: 'https://azte.co' }
    })
  })

  it('keeps a port', () => {
    expect(
      redactBreadcrumb({ data: { url: 'http://localhost:8087/v1?apiKey=a' } })
    ).toEqual({ data: { url: 'http://localhost:8087' } })
  })

  it('leaves a breadcrumb without a URL alone', () => {
    const breadcrumb = { category: 'touch', message: 'Button' }
    expect(redactBreadcrumb(breadcrumb)).toBe(breadcrumb)
  })
})
