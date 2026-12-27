// A pool's files as a hand install leaves them, in a directory of the test's
// own: the settings, the certificate, the clients' file and an empty ledger.

import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { createServer } from 'node:net'
import { join } from 'node:path'

import { hashKey } from '../clientKeys'
import { initLedger } from '../ledger'
import { certPath, KEY, keyPath } from './service'

/** A chain's settings with its coin alone, and wallets named after its plugin. */
export const chainSettings = (pluginId: string, more: object = {}): object => ({
  pluginId,
  walletType: `wallet:${pluginId}`,
  fundingWalletId: `${pluginId}Funding`,
  assets: { [pluginId]: { tokenId: null, maxFund: '1000000', floor: '0' } },
  ...more
})

export interface Install {
  dir: string
  configPath: string
  clients: string
  ledgerDir: string
  engineRunDir: string
  settings: Record<string, any>
}

/** A port that nothing listens on now. */
export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  await new Promise(resolve => server.close(resolve))
  return port
}

export const writePrivate = (path: string, value: unknown): void => {
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 })
}

/** Installs a pool. The caller names an empty place for it. */
export function installPool(
  dir: string,
  opts: { port?: number; chains?: Record<string, object>; now?: Date } = {}
): Install {
  const { port = 1, now = new Date() } = opts
  const { chains = { litecoin: chainSettings('litecoin') } } = opts
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const configPath = join(dir, 'pool.json')
  const cert = join(dir, 'tls.cert')
  const key = join(dir, 'tls.key')
  const clients = join(dir, 'clients.json')
  const ledgerDir = join(dir, 'ledger')
  const engineRunDir = join(dir, 'engine')
  copyFileSync(certPath, cert)
  copyFileSync(keyPath, key)
  chmodSync(key, 0o600)
  writePrivate(clients, [{ name: 'tester', sha256: hashKey(KEY) }])
  initLedger(ledgerDir, now)
  const settings = {
    listen: { host: '127.0.0.1', port },
    tls: { cert, key },
    clients,
    ledgerDir,
    engineRunDir,
    maxLeaseMinutes: 60,
    chains
  }
  writePrivate(configPath, settings)
  return { dir, configPath, clients, ledgerDir, engineRunDir, settings }
}

/** How a test starts a TypeScript file as a process that ends with it. */
export const TS_CHILD = [
  ...['-r', 'sucrase/register'],
  ...['-r', join(__dirname, 'endWithParent.ts')]
]
