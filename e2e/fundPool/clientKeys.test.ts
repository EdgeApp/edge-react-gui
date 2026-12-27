import assert from 'node:assert/strict'
import crypto, { randomBytes } from 'node:crypto'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it, mock } from 'node:test'

import { ClientKeys, hashKey } from './clientKeys'
import { ConfigError, type PoolConfig, readStartFiles } from './config'

const dir = mkdtempSync(join(tmpdir(), 'fund-pool-clients-'))
after(() => {
  rmSync(dir, { recursive: true, force: true })
})

const newKey = (): string => randomBytes(32).toString('base64url')
const KEYS = [newKey(), newKey(), newKey()]
const entries = KEYS.map((key, i) => ({
  name: `client-${i}`,
  sha256: hashKey(key)
}))

describe('clientKeys', () => {
  it('names the client of each key, and compares every stored hash', () => {
    const clients = new ClientKeys(JSON.stringify(entries))
    const compare = mock.method(crypto, 'timingSafeEqual')
    const counted = (key: string): [string | undefined, number] => {
      compare.mock.resetCalls()
      const name = clients.nameOf(key)
      return [name, compare.mock.callCount()]
    }
    try {
      KEYS.forEach((key, i) => {
        assert.deepEqual(counted(key), [`client-${i}`, 3])
      })
      const wrong = [
        '',
        KEYS[0].slice(0, -1),
        `${KEYS[0]}A`,
        KEYS[0].toLowerCase(),
        newKey(),
        hashKey(KEYS[0])
      ]
      for (const key of wrong) assert.deepEqual(counted(key), [undefined, 3])
    } finally {
      compare.mock.restore()
    }
  })

  it('refuses a file that is empty, malformed or lets in more than it says', () => {
    const [first, second] = entries
    const refused: unknown[] = [
      [],
      {},
      null,
      [{ name: 'planted-value' }],
      [{ ...first, key: 'planted-value' }],
      [{ ...first, name: 'Planted Value' }],
      [{ ...first, name: '' }],
      [{ ...first, sha256: first.sha256.slice(1) }],
      [{ ...first, sha256: `${first.sha256}0` }],
      [{ ...first, sha256: 'planted-value' }],
      // The hash of no key would let in everybody:
      [{ ...first, sha256: hashKey('') }],
      [first, { ...second, name: first.name }],
      [first, { ...second, sha256: first.sha256 }]
    ]
    const texts = [
      '',
      '[',
      `[{"name":"a","sha256":"${first.sha256}","sha256":"${second.sha256}"}]`,
      ...refused.map(value => JSON.stringify(value))
    ]
    for (const text of texts) {
      assert.throws(
        () => new ClientKeys(text),
        (error: unknown) =>
          error instanceof ConfigError &&
          error.message.startsWith("The clients' file: ") &&
          !/planted|[0-9a-f]{64}/i.test(error.message),
        text
      )
    }
  })

  it('stops the start for a file that is missing or open to others', () => {
    const paths = { cert: join(dir, 'cert'), key: join(dir, 'private') }
    const clients = join(dir, 'clients.json')
    const config = { tls: paths, clients } as unknown as PoolConfig
    for (const path of Object.values(paths)) {
      writeFileSync(path, 'text', { mode: 0o600 })
    }
    assert.throws(() => readStartFiles(config), /is missing$/)
    writeFileSync(clients, JSON.stringify(entries), { mode: 0o600 })
    const read = new ClientKeys(readStartFiles(config).clients)
    assert.equal(read.nameOf(KEYS[1]), 'client-1')
    for (const mode of [0o640, 0o604]) {
      chmodSync(clients, mode)
      assert.throws(() => readStartFiles(config), /open to other users/)
    }
    assert.ok(!readFileSync(clients, 'utf8').includes(KEYS[1]))
  })
})
