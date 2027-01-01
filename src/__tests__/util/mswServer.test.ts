import { afterAll, beforeAll, describe, expect, it } from '@jest/globals'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import fetch from 'node-fetch'

import { mswServer } from '../../util/mswServer'

describe('mswServer', () => {
  const server = http.createServer((req, res) => res.end('live'))

  beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    mswServer.listen({ onUnhandledRequest: 'bypass' })
  })

  afterAll(() => {
    mswServer.close()
    server.close()
  })

  it('does not record requests to other servers', async () => {
    const { port } = server.address() as AddressInfo
    const folder = `src/__mocks__/snapshots/default/GET/http/127.0.0.1_${port}`
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`)
      expect(await response.text()).toBe('live')
      expect(fs.existsSync(folder)).toBe(false)
    } finally {
      fs.rmSync(folder, { recursive: true, force: true })
    }
  })
})
