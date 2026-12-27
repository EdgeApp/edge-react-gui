import { type AddressInfo, createServer } from 'net'

/**
 * A loopback TCP port nothing is listening on, chosen by the OS.
 *
 * For a test that has to name a port before it starts a server on it.
 */
export async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => {
        resolve(port)
      })
    })
  })
}
