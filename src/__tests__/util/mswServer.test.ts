import { afterAll, beforeAll, describe, expect, it } from '@jest/globals'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'

import { mswServer } from '../../util/mswServer'

const get = async (url: string): Promise<string> =>
  await new Promise((resolve, reject) => {
    http
      .get(url, res => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', chunk => (body += chunk))
        res.on('end', () => {
          resolve(body)
        })
      })
      .on('error', reject)
  })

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
      expect(await get(`http://127.0.0.1:${port}/`)).toBe('live')
      expect(fs.existsSync(folder)).toBe(false)
    } finally {
      fs.rmSync(folder, { recursive: true, force: true })
    }
  })
})
