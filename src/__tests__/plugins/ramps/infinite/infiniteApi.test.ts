import { afterEach, describe, expect, it, jest } from '@jest/globals'

import { ENV } from '../../../../env'
import { makeInfiniteApi } from '../../../../plugins/ramps/infinite/infiniteApi'

const { DEBUG_VERBOSE_LOGGING } = ENV

describe('makeInfiniteApi', () => {
  afterEach(() => {
    ENV.DEBUG_VERBOSE_LOGGING = DEBUG_VERBOSE_LOGGING
    jest.restoreAllMocks()
  })

  it('logs a failed request without its secrets or its whole body', async () => {
    ENV.DEBUG_VERBOSE_LOGGING = true
    const lines: string[] = []
    const capture = (...args: unknown[]): void => {
      lines.push(args.map(String).join(' '))
    }
    jest.spyOn(console, 'log').mockImplementation(capture)
    jest.spyOn(console, 'warn').mockImplementation(capture)
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('<html>'.repeat(200), { status: 502 }))

    const api = makeInfiniteApi({ apiUrl: 'https://a.com', orgId: 'org-id' })
    await expect(api.getChallenge('public-key')).rejects.toThrow()

    const url = 'https://a.com/v1/headless/auth/wallet/challenge?<redacted>'
    expect(lines[0]).toBe(`Fetch infinite GET ${url}`)
    expect(lines[1]).toContain(
      `Fetch infinite GET ${url} failed with status 502: <html>`
    )
    expect(lines[1].length).toBeLessThan(500)
    expect(lines.join('\n')).not.toMatch(/org-id|public-key/)
  })
})
