import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as zlib from 'node:zlib'

import type { WorldFiles } from '../stack/world'
import { packWorld, unpackWorld, zstdOf } from './worldArchive'

const WORLD = 'secret-archive'
const ADDRESS = '0x00000000000000000000000000000000000000a1'

function worldOf(): WorldFiles {
  return {
    accounts: {
      world: WORLD,
      capturedAt: '2026-12-20T10:00:00.000Z',
      accounts: [
        {
          role: 'user',
          username: 'archive user',
          password: 'archive-pass-1',
          pin: '1234',
          ipValidation: 'bypass',
          loginId: 'bG9naW4=',
          loginIds: ['bG9naW4='],
          repos: ['repo1'],
          wallets: [
            {
              name: 'Coins',
              type: 'wallet:bitcoin',
              id: 'w1',
              receiveAddress: 'bc1qarchive'
            },
            {
              name: 'Ether',
              type: 'wallet:ethereum',
              id: 'w2',
              receiveAddress: ADDRESS,
              nonce: 0
            }
          ]
        }
      ]
    },
    couch: {
      'login-logins': [{ _id: 'bG9naW4=', _rev: '1-a', note: 'é'.repeat(700) }],
      'login-key-boxes': [],
      sync_store: [
        { _id: 'repo1:a', _rev: '1-a' },
        { _id: 'repo1:b', _rev: '2-b' }
      ]
    }
  }
}

const { zstdCompressSync, zstdDecompressSync } = zstdOf()
const pack = (tar: Buffer): Buffer => zstdCompressSync(tar)
const tarOf = (blob: Buffer): Buffer =>
  zstdDecompressSync(blob, { maxOutputLength: 1e8 })

/** The blob with its first header changed, and its checksum made right again. */
function withHeader(edit: (header: Buffer) => void): Buffer {
  const tar = tarOf(packWorld(worldOf()))
  const header = tar.subarray(0, 512)
  edit(header)
  header.fill(0x20, 148, 156)
  const sum = header.reduce((total, byte) => total + byte, 0)
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1')
  return pack(tar)
}

const renamed = (name: string): Buffer =>
  withHeader(header => {
    header.fill(0, 0, 100)
    header.write(name, 0, 'latin1')
  })

function refused(blob: Buffer, why: RegExp, maxBytes?: number): void {
  assert.throws(
    () => unpackWorld(blob, WORLD, maxBytes),
    (error: Error) => {
      assert.equal(error.name, 'Blocked')
      assert.match(error.message, why)
      // Nothing the blob holds is quoted:
      assert.doesNotMatch(error.message, /archive user|archive-pass|0x00/)
      return true
    }
  )
}

/** A world with its account changed, packed. */
function changed(edit: (files: any) => void): Buffer {
  const files = worldOf()
  edit(files)
  return packWorld(files)
}

describe('the archive of a secret world', () => {
  it('round-trips a world, and packs the same files alike', () => {
    const blob = packWorld(worldOf())
    assert.deepEqual(unpackWorld(blob, WORLD), worldOf())
    assert.deepEqual(packWorld(worldOf()), blob)
  })

  it('refuses an entry that is no file of a world', () => {
    for (const name of [
      'other.json',
      '../accounts.json',
      '/etc/accounts.json',
      'couch/../accounts.json',
      'couch/login-settings.jsonl'
    ])
      refused(renamed(name), /it holds a file no world has/)
    refused(
      withHeader(header => header.write('e2e', 345, 'latin1')),
      /it holds a file no world has/
    )
    refused(
      withHeader(header => header.write('2', 156, 'latin1')),
      /accounts\.json is not a regular file/
    )
  })

  it('refuses a name twice, a cut-off archive and a tail', () => {
    const tar = tarOf(packWorld(worldOf()))
    const entries = tar.subarray(0, tar.length - 1024)
    refused(pack(Buffer.concat([entries, tar])), /accounts\.json twice/)
    refused(pack(entries), /it is cut off/)
    refused(pack(tar.subarray(0, 600)), /it is cut off/)
    refused(pack(tar.subarray(0, tar.length - 512)), /it is cut off/)
    refused(
      pack(Buffer.concat([tar, Buffer.from('more')])),
      /something follows its end/
    )
    const blob = packWorld(worldOf())
    refused(blob.subarray(0, blob.length / 2), /not whole Zstandard data/)
  })

  it('refuses what is no ustar archive, or unpacks past the cap', () => {
    refused(pack(Buffer.alloc(2048, 1)), /it is no ustar archive/)
    refused(Buffer.from('not a blob'), /not whole Zstandard data/)
    refused(packWorld(worldOf()), /unpacks to more than 100 bytes/, 100)
  })

  it('refuses contents that are no world, or another one', () => {
    const tar = tarOf(packWorld(worldOf()))
    const broken = Buffer.from(tar)
    broken.write('x', 512, 'latin1')
    refused(pack(broken), /missing or not JSON/)
    refused(pack(Buffer.alloc(1024)), /missing or not JSON/)
    refused(
      changed(files => (files.accounts.world = 'secret-other')),
      /it is of another world/
    )
    refused(
      changed(files => delete files.accounts.capturedAt),
      /it has no capturedAt/
    )
    refused(
      changed(files => delete files.accounts.accounts[0].password),
      /accounts\[0\]\.password must be a non-empty string/
    )
  })

  it('refuses a wallet whose spends nothing could tell, or whose address nothing could hide', () => {
    const wallet = (edit: (row: any) => void): Buffer =>
      changed(files => {
        edit(files.accounts.accounts[0].wallets[1])
      })
    refused(
      wallet(row => (row.type = 'wallet:solana')),
      /user: no reader tells a spend on solana/
    )
    refused(
      wallet(row => delete row.receiveAddress),
      /user: wallet:ethereum has no address/
    )
    refused(
      wallet(row => (row.receiveAddress = 'bc1qarchive')),
      /user: wallet:ethereum has no EVM address/
    )
    refused(
      changed(files => {
        delete files.accounts.accounts[0].wallets[0].receiveAddress
      }),
      /user: wallet:bitcoin has no address/
    )
    for (const nonce of [undefined, 1.5, -1, '3'])
      refused(
        wallet(row => (row.nonce = nonce)),
        /user: wallet:ethereum has no nonce/
      )
  })

  it('names the Node version it needs', () => {
    assert.throws(() => zstdOf({}), /needs Node 22\.15 or later/)
    assert.equal(typeof zstdOf(zlib).zstdCompressSync, 'function')
  })
})
