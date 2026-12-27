import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs, {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, describe, it } from 'node:test'

import { main } from './cli'
import { ClientKeys, hashKey } from './clientKeys'
import { readPoolConfig } from './config'
import { type Clock, realClock } from './engineClient'
import { canVoidSaved, Ledger, type NewEntry } from './ledger'
import { leastPaid, PLUGIN_IDS } from './plugins'
import { pinOf, STATUSES } from './server'
import { FakeEngine } from './test/fakeEngine'
import {
  chainSettings,
  freePort,
  type Install,
  installPool,
  writePrivate
} from './test/install'
import { TLS } from './test/service'

const MINUTES = 60 * 1000
const HOURS = 60 * MINUTES

const root = mkdtempSync(join(tmpdir(), 'fund-pool-cli-'))
let counter = 0
const place = (): string => join(root, `install-${++counter}`)

after(() => {
  rmSync(root, { recursive: true, force: true })
})

/** The real clock, set ahead by as long as a test lets pass at once. */
let aheadMs = 0
const clock: Clock = {
  now: () => new Date(Date.now() + aheadMs),
  after: realClock.after
}

afterEach(() => {
  aheadMs = 0
})

/** Runs a command as a person types it, and answers its code and its words. */
async function type(
  pool: Install,
  ...argv: string[]
): Promise<{ code: number; text: string }> {
  const lines: string[] = []
  const code = await main([...argv, '--config', pool.configPath], {
    print: line => lines.push(line),
    clock,
    signals: new EventEmitter()
  })
  return { code, text: lines.join('\n') }
}

const ledgerText = ({ ledgerDir }: Install): string =>
  readdirSync(ledgerDir)
    .filter(name => name.endsWith('.jsonl'))
    .map(name => readFileSync(join(ledgerDir, name), 'utf8'))
    .join('')

/** Enters lines as the service would, and answers the ledger's state after. */
function enter(pool: Install, ...entries: NewEntry[]): Ledger['state'] {
  const ledger = new Ledger(pool.ledgerDir, clock.now)
  for (const entry of entries) ledger.append(entry)
  ledger.close()
  return ledger.state
}

let payments = 0
const intent = (
  id: string,
  pluginId = 'litecoin',
  txid?: string
): NewEntry => ({
  kind: 'intent',
  id,
  purpose: 'fund',
  key: `fund:${id}`,
  leaseId: null,
  chain: pluginId,
  pluginId,
  // One wallet each, since an open payment holds its wallet:
  source: `wallet${++payments}`,
  walletId: `wallet${payments}`,
  address: 'payee',
  currency: pluginId,
  tokenId: null,
  nativeAmount: '5',
  feeNative: '1',
  feeMicros: 7,
  run: { runId: 'r', lane: 'l', scenario: 's', surface: 'p' },
  txid: txid ?? null,
  signedWith: canVoidSaved(pluginId) ? '4' : null,
  coins: null
})

describe('the command line', () => {
  it('refuses what is not a command, and says what is one', async () => {
    const pool = installPool(place())
    for (const argv of [
      [],
      ['fund'],
      ['serve', 'more'],
      ['mint-key'],
      ['mint-key', 'Not A Name'],
      ['check', '--not-sent'],
      ['settle', 'id'],
      ['settle', '--not-sent'],
      ['settle', 'id', '--sent', 'tx', '--not-sent'],
      ['settle', 'id', '--sent', 'no/txid'],
      ['check', '--force']
    ]) {
      const { code, text } = await type(pool, ...argv)
      assert.equal(code, 2, argv.join(' '))
      assert.match(text, /^error: .*\nUsage: /, argv.join(' '))
    }
    const lines: string[] = []
    const print = (line: string): void => {
      lines.push(line)
    }
    const deps = { print, clock: realClock, signals: new EventEmitter() }
    assert.equal(await main(['check'], deps), 2)
    assert.match(lines.join(), /--config is needed/)
  })

  it('names the settings that cannot be used', async () => {
    const pool = installPool(place())
    chmodSync(pool.configPath, 0o644)
    const { code, text } = await type(pool, 'check')
    assert.equal(code, 1)
    assert.match(text, /pool\.json is open to other users/)
  })
})

describe('init-ledger', () => {
  it('makes the ledger once', async () => {
    const pool = installPool(place())
    const again = await type(pool, 'init-ledger')
    assert.equal(again.code, 1)
    assert.match(again.text, /in use already/)

    rmSync(pool.ledgerDir, { recursive: true })
    assert.equal((await type(pool, 'init-ledger')).code, 0)
    assert.deepEqual(enter(pool).intents.size, 0)
  })
})

describe('mint-key', () => {
  it('prints a key once and stores only its hash', async () => {
    const pool = installPool(place())
    rmSync(pool.clients)
    const first = await type(pool, 'mint-key', 'runner')
    assert.equal(first.code, 0)
    assert.match(first.text, /^[\w-]{43}$/)
    const second = await type(pool, 'mint-key', 'other')
    assert.notEqual(second.text, first.text)

    const text = readFileSync(pool.clients, 'utf8')
    assert.ok(!text.includes(first.text) && !text.includes(second.text))
    assert.deepEqual(JSON.parse(text), [
      { name: 'runner', sha256: hashKey(first.text) },
      { name: 'other', sha256: hashKey(second.text) }
    ])
    assert.equal(new ClientKeys(text).nameOf(first.text), 'runner')
    assert.equal(statSync(pool.clients).mode & 0o777, 0o600)
    // Nothing half written is left beside it:
    assert.deepEqual(
      readdirSync(pool.dir).filter(name => name.includes('tmp')),
      []
    )
  })

  it('changes nothing for a name it has, or a file it cannot read', async () => {
    const pool = installPool(place())
    const before = readFileSync(pool.clients, 'utf8')
    const twice = await type(pool, 'mint-key', 'tester')
    assert.equal(twice.code, 1)
    assert.match(twice.text, /of this name already/)
    assert.equal(readFileSync(pool.clients, 'utf8'), before)

    writeFileSync(pool.clients, '[')
    assert.equal((await type(pool, 'mint-key', 'new')).code, 1)
    assert.equal(readFileSync(pool.clients, 'utf8'), '[')
    chmodSync(pool.clients, 0o640)
    assert.match(
      (await type(pool, 'mint-key', 'new')).text,
      /open to other users/
    )
  })

  it('stores all of the file or leaves the old one', async t => {
    const { writeSync } = fs
    const pool = installPool(place())
    const before = readFileSync(pool.clients, 'utf8')
    // The system may take a part, as when a disk fills up:
    const inParts = (fd: number, bytes: any, from = 0): number =>
      writeSync(fd, Buffer.from(bytes), from, Math.min(40, bytes.length - from))
    t.mock.method(fs, 'writeSync', inParts)
    const { code, text } = await type(pool, 'mint-key', 'new')
    t.mock.restoreAll()
    assert.equal(code, 0)
    const after = readFileSync(pool.clients, 'utf8')
    assert.equal(new ClientKeys(after).nameOf(text), 'new')

    writeFileSync(pool.clients, before)
    t.mock.method(fs, 'fsyncSync', () => {
      throw Object.assign(new Error('planted'), { code: 'ENOSPC' })
    })
    const full = await type(pool, 'mint-key', 'new')
    t.mock.restoreAll()
    assert.equal(full.code, 1)
    assert.match(full.text, /cannot be written \(ENOSPC\)/)
    assert.equal(readFileSync(pool.clients, 'utf8'), before)
    const left = readdirSync(pool.dir).filter(name => name.includes('tmp'))
    assert.deepEqual(left, [])
  })

  it('prints no key that it could not store', async () => {
    const pool = installPool(place())
    chmodSync(pool.dir, 0o500)
    const { code, text } = await type(pool, 'mint-key', 'new')
    chmodSync(pool.dir, 0o700)
    assert.equal(code, 1)
    assert.match(text, /cannot be written \(EACCES\)/)
  })
})

describe('check', () => {
  const token = { tokenId: 'usdcId', maxFund: '1', floor: '0' }
  const chains = {
    litecoin: chainSettings('litecoin'),
    base: chainSettings('base', {
      assets: {
        base: { tokenId: null, maxFund: '1', floor: '0' },
        'base-usdc': token
      }
    }),
    ripple: chainSettings('ripple', {
      spendWallets: [
        { walletId: 'spend1', inServiceSince: '2026-12-01' },
        { walletId: 'retired', inServiceSince: '2026-12-01' }
      ],
      activation: '1'
    })
  }
  let pool: Install
  let fake: FakeEngine

  before(async () => {
    pool = installPool(place(), { chains })
    fake = new FakeEngine({ runDir: pool.engineRunDir, clock: realClock })
    await fake.start()
    fake.addWallet({ id: 'litecoinFunding', pluginId: 'litecoin' })
    fake.addWallet({
      id: 'baseFunding',
      pluginId: 'base',
      enabledTokenIds: ['usdcId']
    })
    fake.addWallet({ id: 'rippleFunding', pluginId: 'ripple' })
    fake.addWallet({ id: 'spend1', pluginId: 'ripple' })
    fake.pollAll()
  })
  after(async () => {
    await fake.stop()
  })

  it('finds all of it good, prints the pin and moves nothing', async () => {
    const before = ledgerText(pool)
    const { code, text } = await type(pool, 'check')
    assert.equal(code, 0, text)
    const lines = text.split('\n')
    assert.ok(lines.every(line => line.startsWith('ok ')))
    assert.ok(text.includes(pinOf(TLS.cert)))
    for (const line of [
      /settings: litecoin, base, ripple$/,
      /certificate: good until \d{4}-\d\d-\d\d, with the pin /,
      /client keys: tester$/,
      /ledger: it loads, with 0 open payments$/,
      /engine: signed in, with 4 wallets loaded$/,
      /litecoin: the funding wallet is synced$/,
      /base: the funding wallet is synced$/,
      /ripple: the funding wallet is synced, and 1 of 2 spend wallets loaded$/
    ]) {
      assert.ok(
        lines.some(item => line.test(item)),
        String(line)
      )
    }
    assert.deepEqual(
      new Set(fake.calls.map(({ route }) => route)),
      new Set(['currencyWallets'])
    )
    assert.equal(ledgerText(pool), before)
    assert.ok(!text.includes(fake.token) && !text.includes(fake.sessionId))
  })

  it('says that a running service has the ledger', async () => {
    const ledger = new Ledger(pool.ledgerDir, () => new Date())
    const { code, text } = await type(pool, 'check')
    ledger.close()
    assert.equal(code, 0)
    assert.match(text, /ledger: in use, as by a running service/)
  })

  it('names each wallet that is not what the settings mean', async () => {
    const funding = fake.wallet('litecoinFunding')
    const failure = async (wanted: RegExp): Promise<void> => {
      const { code, text } = await type(pool, 'check')
      assert.equal(code, 1)
      assert.match(text, wanted)
      // One that is wrong hides no other:
      assert.match(text, /^ok {6}ripple:/m)
    }
    funding.ratio = 0.999
    await failure(/^FAILED {2}litecoin: The funding wallet is 99% synced$/m)
    funding.ratio = 1
    funding.type = 'wallet:other'
    await failure(
      /^FAILED {2}litecoin: One of its wallets is of another type$/m
    )
    funding.type = 'wallet:litecoin'
    funding.loaded = false
    await failure(/^FAILED {2}litecoin: The funding wallet is not loaded yet/m)
    funding.loaded = true
    fake.wallet('baseFunding').enabledTokenIds = []
    await failure(
      /^FAILED {2}base: The funding wallet has base-usdc not enabled$/m
    )
  })

  it('goes on past each part that is missing', async () => {
    const other = installPool(place())
    writePrivate(other.clients, [])
    rmSync(other.settings.tls.cert)
    rmSync(other.ledgerDir, { recursive: true })
    const { code, text } = await type(other, 'check')
    assert.equal(code, 1)
    assert.match(
      text,
      /^FAILED {2}certificate: The certificate cannot be read/m
    )
    assert.match(text, /^FAILED {2}client keys: /m)
    assert.match(text, /^FAILED {2}ledger: The ledger directory is missing/m)
    assert.match(
      text,
      /^FAILED {2}engine: The engine's engine.json is missing/m
    )

    writeFileSync(other.settings.tls.cert, 'not a certificate')
    assert.match(
      (await type(other, 'check')).text,
      /certificate: The certificate and the key do not fit together/
    )
  })

  it('gives the place and not the words of an error nobody foresaw', async t => {
    const other = installPool(place())
    t.mock.getter(ClientKeys.prototype, 'names', () => {
      throw new RangeError('a secret value')
    })
    const { text } = await type(other, 'check')
    assert.match(text, /client keys: An unforeseen RangeError at /)
    assert.ok(!text.includes('a secret value'))
  })
})

describe('settle', () => {
  /** Past every chain's wait. */
  const LONG = 3 * HOURS + MINUTES

  it('takes no payment for never sent while the chain can take it', async () => {
    const all =
      'With no txid, look through all payments to its address from its `at` until now'
    const again = `Only after that, look for the payment once more. ${all}`
    for (const [pluginId, waitMs, words] of [
      ['ripple', 10 * MINUTES, 'more than 20 ledgers since'],
      ['solana', 10 * MINUTES, 'more than 150 blocks'],
      [
        'tron',
        10 * MINUTES,
        "dated more than 10 minutes after the payment's `at`, both in UTC"
      ],
      ['algorand', 3 * HOURS, 'more than 1,000 rounds'],
      ['cardano', 3 * HOURS, 'not be on the chain']
    ] as const) {
      const pool = installPool(place())
      const { intents } = enter(pool, intent('one', pluginId))
      const at = Date.parse(intents.get('one')?.line.at ?? '')
      const before = ledgerText(pool)
      const settleAt = async (now: number): Promise<[number, string]> => {
        const lines: string[] = []
        const code = await main(
          ['settle', 'one', '--not-sent', '--config', pool.configPath],
          {
            print: line => lines.push(line),
            clock: { now: () => new Date(now), after: realClock.after },
            signals: new EventEmitter()
          }
        )
        return [code, lines.join()]
      }
      const until = at + waitMs
      const [early, refusal] = await settleAt(until - 1)
      assert.equal(early, 1, pluginId)
      assert.ok(refusal.includes(new Date(until).toISOString()), refusal)
      assert.ok(refusal.includes(words), refusal)
      assert.match(refusal, /If it is there, enter it with --sent$/)
      assert.equal(ledgerText(pool), before)
      const [code, text] = await settleAt(until)
      assert.equal(code, 0, pluginId)
      assert.ok(text.includes(words), text)
      for (const told of [refusal, text]) {
        assert.ok(told.includes(all), told)
        assert.equal(told.includes(again), pluginId !== 'cardano', told)
      }
    }
  })

  it('says what must be true where time proves nothing', async () => {
    const byNumber = "with the payment's number"
    const byCoins = 'Every coin that the wallet had'
    for (const [pluginId, words] of [
      ['base', byNumber],
      ['bitcoin', byCoins],
      ['cosmoshub', byNumber],
      ['dogecoin', byCoins],
      ['litecoin', byCoins],
      ['osmosis', byNumber],
      ['stellar', byNumber],
      ['thorchainrune', byNumber]
    ]) {
      const pool = installPool(place())
      enter(pool, intent('one', pluginId))
      const { code, text } = await type(pool, 'settle', 'one', '--not-sent')
      assert.equal(code, 0)
      assert.ok(text.includes(words), text)
      assert.match(text, /never runs out of time/)
    }
    // The pool pays nobody but itself here, so to be absent is enough:
    const pool = installPool(place())
    const home = { ...intent('one', 'base'), purpose: 'return', key: null }
    enter(pool, home as NewEntry)
    const { code, text } = await type(pool, 'settle', 'one', '--not-sent')
    assert.equal(code, 0)
    assert.match(text, /It must not be on the chain\. If any of it is not true/)
  })

  it('enters an open payment as sent', async () => {
    const pool = installPool(place())
    enter(pool, intent('one', 'tron'))
    const { code, text } = await type(pool, 'settle', 'one', '--sent', 'tx1')
    assert.equal(code, 0)
    assert.equal(text, 'The fund of 5 tron is entered as sent')
    const state = enter(pool)
    assert.equal(state.open.size, 0)
    assert.equal(state.intents.get('one')?.sentTxid, 'tx1')
    assert.equal(state.intents.get('one')?.saved, true)
  })

  it('enters one that was sent and not saved, by its own txid only', async () => {
    const pool = installPool(place())
    const txid = 'a'.repeat(64)
    enter(
      pool,
      intent('one', 'base', `0x${txid}`),
      { kind: 'sent', intent: 'one', txid: `0x${txid}` },
      intent('two', 'base', `0x${'b'.repeat(64)}`)
    )
    for (const id of ['one', 'two']) {
      const other = await type(pool, 'settle', id, '--sent', 'c'.repeat(64))
      assert.equal(other.code, 1)
      assert.match(other.text, /another txid/)
    }
    const { code } = await type(
      pool,
      ...['settle', 'one', '--sent', txid.toUpperCase()]
    )
    assert.equal(code, 0)
    assert.deepEqual([...enter(pool).open.keys()], ['two'])
  })

  it('enters an open payment as never sent, and frees its fee and its key', async () => {
    const pool = installPool(place())
    const [line] = enter(pool, intent('one', 'solana')).intents.values()
    aheadMs = LONG
    const { code, text } = await type(pool, 'settle', 'one', '--not-sent')
    assert.equal(code, 0)
    assert.match(text, /entered as not sent, and its fee is given back/)
    assert.match(text, /more than 150 blocks since the payment's `at`/)
    const state = enter(pool)
    assert.equal(state.open.size, 0)
    assert.equal(state.spentMicros(line.line.day), 0)
    assert.equal(state.paymentFor('fund:one'), undefined)
  })

  it("refuses another payment's txid", async () => {
    const pool = installPool(place())
    enter(
      pool,
      intent('one', 'tron'),
      { kind: 'sent', intent: 'one', txid: 'tx1' },
      { kind: 'saved', intent: 'one' },
      intent('two', 'tron')
    )
    const before = ledgerText(pool)
    const { code, text } = await type(pool, 'settle', 'two', '--sent', 'tx1')
    assert.equal(code, 1)
    assert.match(text, /repeats a txid/)
    assert.equal(ledgerText(pool), before)
  })

  it('takes back a saved payment on each chain that counts, and on no other', async () => {
    for (const pluginId of PLUGIN_IDS) {
      aheadMs = 0
      const pool = installPool(place())
      enter(
        pool,
        intent('one', pluginId),
        { kind: 'sent', intent: 'one', txid: 'tx1' },
        { kind: 'saved', intent: 'one' }
      )
      const counts = canVoidSaved(pluginId)
      // One that nothing can take back is refused for that, at any time:
      aheadMs = counts ? LONG : 0
      const { code, text } = await type(pool, 'settle', 'one', '--not-sent')
      assert.equal(code, counts ? 0 : 1, pluginId)
      if (!counts) assert.match(text, /does not allow/)
      // It loads afterwards, either way:
      assert.equal(enter(pool).intents.get('one')?.void, counts)
    }
  })

  it('refuses a void payment and an id it does not know', async () => {
    const pool = installPool(place())
    enter(pool, intent('one', 'base'))
    assert.equal((await type(pool, 'settle', 'one', '--not-sent')).code, 0)
    for (const how of [['--not-sent'], ['--sent', 'tx1']]) {
      const again = await type(pool, 'settle', 'one', ...how)
      assert.equal(again.code, 1)
      assert.match(again.text, /follows the void/)
    }
    const unknown = await type(pool, 'settle', 'none', '--not-sent')
    assert.equal(unknown.code, 1)
    assert.match(unknown.text, /no payment with this id/)
  })
})

describe('serve', () => {
  it('starts nothing where it cannot listen, and frees the ledger', async () => {
    const taken = new FakeEngine({ runDir: join(place()), clock: realClock })
    await taken.start()
    const { tcpPort } = JSON.parse(
      readFileSync(join(taken.opts.runDir, 'engine.json'), 'utf8')
    )
    const pool = installPool(place(), { port: tcpPort })
    const { code, text } = await type(pool, 'serve')
    await taken.stop()
    assert.equal(code, 1)
    assert.match(text, /cannot listen where the settings say \(EADDRINUSE\)/)
    assert.ok(!text.includes('127.0.0.1'))
    enter(pool)
  })

  it('stops after an error that nothing caught, and names only its place', async () => {
    const pool = installPool(place(), { port: await freePort() })
    const signals = new EventEmitter()
    const lines: string[] = []
    const print = (line: string): void => {
      lines.push(line)
      if (line.includes('has started')) {
        signals.emit('uncaughtException', new Error('a secret value'))
      }
    }
    const deps = { print, clock: realClock, signals }
    assert.equal(await main(['serve', '--config', pool.configPath], deps), 1)
    const text = lines.join('\n')
    assert.match(text, /An unforeseen Error at [\w.]+:\d+/)
    assert.match(text, /The service has stopped$/)
    assert.ok(!text.includes('a secret value'))
    enter(pool)
  })

  it('goes on and stops when its log cannot be written', async () => {
    const pool = installPool(place(), { port: await freePort() })
    const signals = new EventEmitter()
    let failures = 0
    const print = (line: string): void => {
      if (line.includes('An unforeseen')) failures += 1
      // As the process does for an error of the write that comes later:
      if (failures < 5) signals.emit('uncaughtException', new Error('EPIPE'))
      throw new Error('EPIPE')
    }
    const deps = { print, clock: realClock, signals }
    assert.equal(await main(['serve', '--config', pool.configPath], deps), 1)
    assert.equal(failures, 1)
    enter(pool)
  })

  it('makes no ledger', async () => {
    const pool = installPool(place())
    rmSync(pool.ledgerDir, { recursive: true })
    const { code, text } = await type(pool, 'serve')
    assert.equal(code, 1)
    assert.match(text, /The ledger directory is missing/)
    assert.throws(() => statSync(pool.ledgerDir))
  })
})

describe('the hand install', () => {
  // Without the spaces that line up the columns of its tables:
  const readme = readFileSync(join(__dirname, 'README.md'), 'utf8').replace(
    / {2,}\|/g,
    ' |'
  )
  const template = readFileSync(
    join(__dirname, 'launchd.plist.template'),
    'utf8'
  )

  /** The README's own commands, by the text one of them holds. */
  const commandWith = (text: string): string => {
    const [found] = [...readme.matchAll(/```sh\n([\s\S]*?)```/g)]
      .map(([, block]) => block.replace(/^ {3}/gm, ''))
      .filter(block => block.includes(text))
    assert.ok(found != null, text)
    return found
  }

  it("has settings in the README that the service takes, and names every chain's field", async () => {
    const pool = installPool(place())
    const values: Record<string, string> = {
      HOST: '127.0.0.1',
      POOL: pool.dir,
      RUN_DIR: pool.engineRunDir,
      WALLET_ID: 'litecoinFunding'
    }
    const [, first] =
      /<<END\n([\s\S]*?)\nEND/.exec(commandWith('cat > "$CONFIG"')) ?? []
    const text = first.replace(/\$(\w+)/g, (_, name: string) => values[name])
    writeFileSync(pool.configPath, text)
    const { chains } = readPoolConfig(pool.configPath)
    assert.deepEqual([...chains.keys()], ['litecoin'])

    const [, more] = /```json\n([\s\S]*?)```/.exec(readme) ?? []
    const filled = more
      .replace(/<(wei|units|drops)>/g, '10')
      .replace('<the day it was made, as YYYY-MM-DD>', '2026-12-01')
      .replace(/<wallet id>/g, () => `wallet${++payments}`)
      .replace('<token id>', 'usdcId')
    const settings = JSON.parse(text)
    Object.assign(settings.chains, JSON.parse(filled))
    writePrivate(pool.configPath, settings)
    const all = readPoolConfig(pool.configPath).chains
    assert.deepEqual([...all.keys()], ['litecoin', 'base', 'ripple'])
    for (const field of [
      ...['feeCoinTopUp', 'spendWallets', 'activation', 'dailyFunds'],
      ...['maxFund', 'floor', 'tokenId', 'maxLeaseMinutes']
    ]) {
      assert.ok(readme.includes(`| \`${field}\` |`), field)
    }
  })

  it('names no command, option or route that does not exist', async () => {
    const pool = installPool(place())
    const typed = [...readme.matchAll(/(?:^|`)\s*pool ([a-z][^`\n]*)/gm)].map(
      ([, words]) => words
    )
    const names = new Set(typed.map(words => words.split(' ')[0]))
    assert.deepEqual(
      names,
      new Set(['init-ledger', 'mint-key', 'check', 'settle'])
    )
    for (const words of typed) {
      const argv = words
        .replace(/<intent id>/, 'none')
        .replace(/<txid>/, 'tx1')
        .replace(/<name>/, 'new')
        .split(' ')
      const { code, text } = await type(pool, ...argv)
      assert.notEqual(code, 2, `${words}: ${text}`)
    }
    const { poolRoutes } = await import('./routes')
    const routes = poolRoutes({ chains: new Map() } as any)
    for (const name of routes.keys()) {
      assert.ok(readme.includes(`| \`${name}\` |`), name)
    }
  })

  it('has every code with its status, and every chain with its least', () => {
    const codes = [...readme.matchAll(/^\| (\d{3}) \| `([^`]+)` \|/gm)]
    assert.deepEqual(
      codes.map(([, status, code]) => `${status} ${code}`).sort(),
      [
        ...Object.entries(STATUSES).map(
          ([code, status]) => `${status} ${code}`
        ),
        // Of a payment that an earlier call broadcast:
        '409 unresolved',
        '500 internal error'
      ].sort()
    )
    for (const pluginId of PLUGIN_IDS) {
      const least = leastPaid(pluginId)
      const row = new RegExp(
        `^\\| .*\`${pluginId}\`.* \\| \`${least}\` \\|$`,
        'm'
      )
      assert.match(readme, row)
    }
  })

  it("points only at the README's own headings", () => {
    const anchors = new Set(
      [...readme.matchAll(/^#+ (.*)$/gm)].map(([, title]) =>
        title
          .toLowerCase()
          .replace(/[^a-z0-9 -]/g, '')
          .replace(/ /g, '-')
      )
    )
    for (const [, anchor] of readme.matchAll(/\]\(#([^)]*)\)/g)) {
      assert.ok(anchors.has(anchor), anchor)
    }
  })

  it('mends a ledger whose last line is unfinished with the one command it gives', async () => {
    const pool = installPool(place())
    enter(pool, intent('one', 'tron'), {
      kind: 'sent',
      intent: 'one',
      txid: 'tx1'
    })
    const FILE = readdirSync(pool.ledgerDir).find(name =>
      name.endsWith('.jsonl')
    )
    assert.ok(FILE != null)
    const path = join(pool.ledgerDir, FILE)
    const whole = readFileSync(path, 'utf8')
    const env = { ...process.env, POOL: pool.dir, FILE }
    const run = (command: string): void => {
      execFileSync('/bin/zsh', ['-f', '-c', command], { env })
    }

    writeFileSync(path, whole.slice(0, -20))
    const { code, text } = await type(pool, 'check')
    assert.equal(code, 1)
    assert.match(text, /line 3 is unfinished: it has no newline/)
    run(commandWith('cp -p'))
    run(commandWith('perl'))
    const mended = whole.split('\n').slice(0, 2).join('\n') + '\n'
    assert.equal(readFileSync(path, 'utf8'), mended)
    assert.equal(statSync(path).mode & 0o777, 0o600)
    assert.equal(enter(pool).open.size, 1)
    // Typed a second time it takes nothing more:
    run(commandWith('perl'))
    assert.equal(readFileSync(path, 'utf8'), mended)
  })

  it('has a launchd template with nothing filled in, which is valid once it is', () => {
    const names = ['@NODE@', '@CHECKOUT@', '@CONFIG@', '@LOG@']
    assert.deepEqual(new Set(template.match(/@[A-Z]+@/g)), new Set(names))
    // Every other string is the same on every machine:
    const strings = [...template.matchAll(/<string>(.*?)<\/string>/g)]
      .map(([, text]) => text)
      .filter(text => !names.includes(text))
    assert.deepEqual(strings, [
      ...['app.edge.fund-pool', '-r', 'sucrase/register'],
      ...['e2e/fundPool/cli.ts', 'serve', '--config']
    ])

    const pool = installPool(place())
    const values = {
      NODE: process.execPath,
      CHECKOUT: join(__dirname, '..', '..'),
      CONFIG: pool.configPath,
      POOL: pool.dir,
      AGENTS: pool.dir
    }
    const env = { ...process.env, ...values }
    const answer = execFileSync(
      '/bin/zsh',
      ['-f', '-c', commandWith('launchd.plist.template')],
      { env, encoding: 'utf8' }
    )
    assert.match(answer, /: OK\n$/)
    const job = JSON.parse(
      execFileSync('plutil', [
        ...['-convert', 'json', '-o', '-'],
        join(pool.dir, 'app.edge.fund-pool.plist')
      ]).toString()
    )
    assert.deepEqual(job.ProgramArguments, [
      values.NODE,
      ...['-r', 'sucrase/register', 'e2e/fundPool/cli.ts'],
      ...['serve', '--config', values.CONFIG]
    ])
    assert.equal(job.WorkingDirectory, values.CHECKOUT)
    assert.equal(job.KeepAlive, true)
    // Longer than the six minutes that the service takes at the most:
    assert.equal(job.ExitTimeOut, 400)
    assert.equal(job.Umask, 0o077)
    assert.equal(job.StandardOutPath, join(pool.dir, 'service.log'))
  })
})
