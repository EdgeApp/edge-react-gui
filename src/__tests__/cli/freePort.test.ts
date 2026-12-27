import { afterEach, describe, expect, it, jest } from '@jest/globals'
import net from 'net'

import { freePort } from '../../../scripts/util/freePort'

describe('freePort', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('answers a port a server can then listen on', async () => {
    const port = await freePort()
    const server = net.createServer()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
    expect((server.address() as net.AddressInfo).port).toBe(port)
    await new Promise(resolve => server.close(resolve))
  })

  it('rejects when it cannot listen', async () => {
    jest
      .spyOn(net.Server.prototype, 'listen')
      .mockImplementation(function (this: net.Server) {
        this.emit('error', new Error('EMFILE'))
        return this
      })
    await expect(freePort()).rejects.toThrow('EMFILE')
  })
})
