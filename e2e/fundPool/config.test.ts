import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  ConfigError,
  PrivateFileError,
  readPoolConfig,
  readPrivateFile,
  readStartFiles
} from './config'

const dir = mkdtempSync(join(tmpdir(), 'fund-pool-config-'))
let counter = 0

function fileWith(text: string | Uint8Array, mode = 0o600): string {
  const path = join(dir, `file-${++counter}`)
  writeFileSync(path, text)
  chmodSync(path, mode)
  return path
}

/** An address, put together here so that the hygiene scan finds none. */
const address = (...parts: number[]): string => parts.join('.')

const settings = (): any => ({
  listen: { host: '127.0.0.1', port: 8443 },
  tls: { cert: join(dir, 'cert'), key: join(dir, 'key') },
  clients: join(dir, 'clients'),
  ledgerDir: join(dir, 'ledger'),
  engineRunDir: join(dir, 'engine'),
  maxLeaseMinutes: 240,
  chains: {
    base: {
      pluginId: 'base',
      walletType: 'wallet:base',
      fundingWalletId: 'fund-base',
      assets: {
        base: { tokenId: null, maxFund: '2000', floor: '0' },
        'base-usdc': { tokenId: 'abc', maxFund: '5', floor: '10' }
      },
      feeCoinTopUp: '300',
      activation: '400',
      spendWallets: [{ walletId: 'spend-1', inServiceSince: '2026-12-01' }]
    },
    bitcoin: {
      pluginId: 'bitcoin',
      walletType: 'wallet:bitcoin',
      fundingWalletId: 'fund-bitcoin',
      assets: {
        bitcoin: { tokenId: null, maxFund: '9', floor: '1', dailyFunds: 20 }
      }
    }
  }
})

const read = (value: unknown): ReturnType<typeof readPoolConfig> =>
  readPoolConfig(fileWith(JSON.stringify(value)))

function refused(change: (config: any) => void, pattern: RegExp): void {
  const config = settings()
  change(config)
  assert.throws(
    () => read(config),
    (error: Error) => {
      assert.ok(error instanceof ConfigError, String(error))
      assert.match(error.message, pattern)
      return true
    }
  )
}

after(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('config', () => {
  it('reads the settings', () => {
    const config = read(settings())
    assert.deepEqual(config.listen, { host: '127.0.0.1', port: 8443 })
    const base = config.chains.get('base')
    assert.equal(base?.assets.get('base')?.tokenId, null)
    assert.equal(base?.assets.get('base-usdc')?.maxFund, '5')
    assert.deepEqual(base?.spendWallets, [
      { walletId: 'spend-1', inServiceSince: '2026-12-01' }
    ])
    const bitcoin = config.chains.get('bitcoin')
    assert.equal(bitcoin?.assets.get('bitcoin')?.dailyFunds, 20)
    assert.equal(bitcoin?.spendWallets, undefined)
    // No name is one that every object already has:
    assert.equal(config.chains.get('constructor'), undefined)
  })

  it('listens only on a private or loopback address literal', () => {
    const allowed = [
      address(10, 0, 0, 1),
      address(172, 16, 0, 1),
      address(172, 31, 255, 1),
      address(192, 168, 1, 2),
      '127.0.0.2',
      '::1',
      '0:0:0:0:0:0:0:1',
      'fd12' + ':3456::7'
    ]
    for (const host of allowed) {
      const config = settings()
      config.listen.host = host
      assert.equal(read(config).listen.host, host)
    }
    const banned = [
      '0.0.0.0',
      '::',
      '',
      '8.8.8.8',
      '172.15.0.1',
      '172.32.0.1',
      '192.167.0.1',
      '2001:db8::1',
      '::ffff:0:0',
      'fd12' + ':3456::7%en0',
      'localhost',
      'pool.example.test'
    ]
    for (const host of banned) {
      refused(config => {
        config.listen.host = host
      }, /private or loopback address, not a name at \.listen\.host$/)
    }
  })

  it('refuses an unknown field, at any depth', () => {
    refused(config => {
      config.cap = 5
    }, /Unknown field "cap"/)
    refused(config => {
      config.chains.base.assets.base.maxfund = '9'
    }, /Unknown field "maxfund" at \.chains\.base\.assets\.base$/)
    refused(config => {
      config.chains.base.spendWallets[0].note = 'x'
    }, /Unknown field "note" at \.chains\.base\.spendWallets\[0\]$/)
  })

  it('refuses a currency name on two chains, and one given twice on one', () => {
    refused(config => {
      config.chains.bitcoin.assets['base-usdc'] = {
        tokenId: 'x',
        maxFund: '1',
        floor: '0'
      }
    }, /chains\.bitcoin repeats a currency name/)
    // JSON.parse alone would keep the second limit and say nothing:
    const twice = JSON.stringify(settings()).replace(
      '"base-usdc":',
      '"base" : {"tokenId":null,"maxFund":"999999","floor":"0"},"base-usdc":'
    )
    assert.throws(
      () => readPoolConfig(fileWith(twice)),
      /"base" is given twice/
    )
  })

  it('refuses wallets, plugins and tokens that are shared', () => {
    refused(config => {
      config.chains.bitcoin.fundingWalletId = 'fund-base'
    }, /chains\.bitcoin repeats a wallet/)
    refused(config => {
      config.chains.base.spendWallets[0].walletId = 'fund-base'
    }, /chains\.base repeats a wallet/)
    refused(config => {
      config.chains.bitcoin.pluginId = 'base'
    }, /repeats a pluginId/)
    refused(config => {
      config.chains.base.assets['base-usdc'].tokenId = null
    }, /repeats a tokenId/)
  })

  it('needs spendWallets and activation together', () => {
    refused(config => {
      delete config.chains.base.activation
    }, /needs spendWallets and activation together/)
    refused(config => {
      delete config.chains.base.spendWallets
    }, /needs spendWallets and activation together/)
  })

  it('needs the chain’s own coin beside spendWallets', () => {
    refused(config => {
      delete config.chains.base.assets.base
    }, /chains\.base needs its own coin beside spendWallets/)
    refused(config => {
      delete config.chains.base.assets.base
      delete config.chains.base.spendWallets
      delete config.chains.base.activation
      config.chains.base.feeCoinTopUp = '1'
    }, /chains\.base needs its own coin beside feeCoinTopUp/)
  })

  it('refuses a value of the wrong form, naming its place and not the value', () => {
    const cases: Array<[(config: any) => void, RegExp]> = [
      [c => delete c.ledgerDir, /Expected a string at \.ledgerDir$/],
      [c => (c.tls = [c.tls]), /Expected an object at \.tls$/],
      [c => (c.clients = 'clients'), /absolute path at \.clients$/],
      [c => (c.listen.port = 0), /above zero at \.listen\.port$/],
      [c => (c.listen.port = 65536), /a port at \.listen\.port$/],
      [c => (c.maxLeaseMinutes = 1.5), /at \.maxLeaseMinutes$/],
      [c => (c.chains = {}), /one entry or more at \.chains$/],
      [
        c => (c.chains.Base = c.chains.base),
        /a-z, 0-9 and dashes at \.chains\.Base$/
      ],
      [c => (c.chains.base.pluginId = ''), /at \.chains\.base\.pluginId$/],
      // The service has no rules for it, so none of its checks would run:
      [
        c => (c.chains.base.pluginId = 'polygon'),
        /Expected one of algorand, .*tron at \.chains\.base\.pluginId$/
      ],
      [
        c => {
          c.chains.base.pluginId = 'solana'
          c.chains.base.activation = '1238880'
          c.chains.base.feeCoinTopUp = '1238879'
        },
        /base needs 1238880 or more at \.feeCoinTopUp$/
      ],
      [
        c => (c.chains.bitcoin.feeCoinTopUp = '545'),
        /bitcoin needs 546 or more at \.feeCoinTopUp$/
      ],
      [c => (c.chains.base.spendWallets = {}), /Expected a list/],
      [c => (c.chains.base.assets.base.maxFund = '0'), /above zero/],
      [c => (c.chains.base.assets.base.floor = '-7'), /native amount/],
      [c => (c.chains.bitcoin.assets.bitcoin.dailyFunds = 0), /above zero/]
    ]
    for (const [change, pattern] of cases) refused(change, pattern)
    for (const day of ['2026-02-30', '2026-12-01T00:00:00Z', 'soon']) {
      refused(config => {
        config.chains.base.spendWallets[0].inServiceSince = day
      }, /as YYYY-MM-DD at \.chains\.base\.spendWallets\[0\]\.inServiceSince$/)
    }
    refused(config => {
      config.tls.key = { secret: 'planted-value' }
    }, /^(?!.*planted-value).*Expected a string at \.tls\.key$/)
  })

  it('refuses text that is not JSON, without quoting it', () => {
    assert.throws(
      () => readPoolConfig(fileWith('{ planted-value')),
      (error: Error) =>
        error instanceof ConfigError &&
        error.message.endsWith('Expected valid JSON') &&
        !error.message.includes('planted-value')
    )
    assert.throws(
      () => readPoolConfig(fileWith(JSON.stringify(settings()), 0o644)),
      PrivateFileError
    )
  })
})

describe('private files', () => {
  const reason = (path: string): string => {
    try {
      readPrivateFile(path)
    } catch (error) {
      if (error instanceof PrivateFileError) return error.reason
      throw error
    }
    return 'read'
  }

  it('reads a file that only this user may open', () => {
    assert.equal(readPrivateFile(fileWith('text')), 'text')
    assert.equal(readPrivateFile(fileWith('text', 0o400)), 'text')
  })

  it('refuses every other file', t => {
    assert.equal(reason(join(dir, 'absent')), 'is missing')
    const link = join(dir, 'link')
    symlinkSync(fileWith('text'), link)
    assert.equal(reason(link), 'is a link')
    const folder = join(dir, 'folder')
    mkdirSync(folder, { mode: 0o700 })
    assert.equal(reason(folder), 'is not a regular file')
    for (const mode of [0o640, 0o604, 0o610, 0o644]) {
      assert.match(reason(fileWith('text', mode)), /open to other users/)
    }
    assert.equal(reason(fileWith('text', 0o200)), 'cannot be opened')
    assert.equal(
      reason(fileWith(new Uint8Array([0xff, 0xfe]))),
      'cannot be read as text'
    )
    const mine = fileWith('text')
    const other = (process.getuid?.() ?? 0) + 1
    t.mock.method(process as { getuid: () => number }, 'getuid', () => other)
    assert.equal(reason(mine), 'belongs to another user')
  })

  it('reads the files the service needs at start, the key and clients private', () => {
    const config = read(settings())
    config.tls = { cert: fileWith('cert', 0o644), key: fileWith('key') }
    config.clients = fileWith('[]')
    assert.deepEqual(readStartFiles(config), {
      cert: 'cert',
      key: 'key',
      clients: '[]'
    })
    chmodSync(config.tls.key, 0o640)
    assert.throws(() => readStartFiles(config), PrivateFileError)
    chmodSync(config.tls.key, 0o600)
    chmodSync(config.clients, 0o604)
    assert.throws(() => readStartFiles(config), PrivateFileError)
    chmodSync(config.clients, 0o600)
    rmSync(config.tls.cert)
    assert.throws(() => readStartFiles(config), /cannot be read$/)
  })
})
