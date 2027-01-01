import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { connect as connectTcp, type Socket } from 'node:net'
import { describe, it } from 'node:test'
import { connect as connectTls, type TLSSocket } from 'node:tls'

import { ClientKeys, hashKey } from './clientKeys'
import { asExact, asText, ConfigError } from './config'
import { realClock } from './engineClient'
import {
  BODY_LIMIT,
  hidingLog,
  MAX_CONNECTIONS,
  pinOf,
  PoolServer,
  route,
  type Routes
} from './server'
import { Stopping } from './stopping'
import { closingPools, RUN } from './test/helpers'
import { certPath, closingServices, KEY, Service, TLS } from './test/service'

const MINUTES = 60 * 1000

const openService = closingServices()
const openPool = closingPools()

async function serve(
  opts: ConstructorParameters<typeof Service>[1] = {},
  ...plugins: string[]
): Promise<Service> {
  return await openService(await openPool(undefined, plugins), opts)
}

/** Answers its body's text, and nothing else is needed of it. */
const echo: Routes = new Map([
  ['POST /echo', route(asExact({ text: asText }), async body => body)]
])

const socketTo = async (
  { port }: Service,
  opts: object = {}
): Promise<TLSSocket> =>
  await new Promise((resolve, reject) => {
    const socket = connectTls(
      { host: '127.0.0.1', port, rejectUnauthorized: false, ...opts },
      () => {
        resolve(socket)
      }
    )
    socket.on('error', reject)
  })

/** All that a socket is sent until it closes. */
const readAll = async (socket: Socket): Promise<string> =>
  await new Promise(resolve => {
    let text = ''
    socket.on('data', part => {
      text += String(part)
    })
    socket.on('error', () => {})
    socket.on('close', () => {
      resolve(text)
    })
  })

describe('the client key', () => {
  it('is looked at before the path, the body or anything else', async () => {
    const service = await serve({}, 'litecoin')
    const wrong = [
      null,
      '',
      'Bearer',
      'Bearer ',
      'Bearer wrong',
      `Bearer ${KEY}x`,
      `Bearer ${KEY.slice(0, -1)}`,
      `Bearer ${KEY} ${KEY}`,
      `Basic ${KEY}`,
      KEY
    ]
    const replies = new Set<string>()
    for (const authorization of wrong) {
      for (const name of ['GET /budget', 'GET /nothing', 'DELETE /fund']) {
        const { status, body } = await service.call(name, { authorization })
        assert.equal(status, 401, `${authorization} ${name}`)
        assert.equal(body.code, 'bad key')
        replies.add(JSON.stringify(body))
      }
    }
    for (const body of ['not json', 'x'.repeat(BODY_LIMIT + 1)]) {
      const reply = await service.call('POST /fund', {
        body,
        authorization: null
      })
      assert.equal(reply.status, 401)
      replies.add(JSON.stringify(reply.body))
    }
    // They are all one answer, which tells nothing:
    assert.equal(replies.size, 1)
    assert.equal(service.pool.fake.calls.length, 0)
    assert.equal(
      (await service.call('GET /nothing', { authorization: `bearer ${KEY}` }))
        .status,
      404
    )
  })
})

describe('the routes', () => {
  it('are no others, by method and by path', async () => {
    const service = await serve({}, 'litecoin')
    const names = [
      'GET /',
      'GET /nothing',
      'GET /budget/',
      'GET /budget?all=1',
      'GET //budget',
      'GET /Budget',
      'GET /fund',
      'GET /record',
      'POST /budget',
      'POST /wallets',
      'PUT /fund',
      'DELETE /record',
      'OPTIONS /fund',
      'POST /spend',
      'POST /__proto__',
      'POST /constructor'
    ]
    for (const name of names) {
      const { status, body } = await service.call(name)
      assert.deepEqual([status, body.code], [404, 'no route'], name)
      assert.equal(typeof body.error, 'string')
    }
    assert.equal((await service.call('HEAD /budget')).status, 404)
    // A path that is no route could hold anything, so the log leaves it out:
    assert.deepEqual(
      service.requests().map(line => line.route),
      [...names, ''].map(() => null)
    )
    assert.equal(service.pool.fake.calls.length, 0)
  })
})

describe('a body', () => {
  const sized = (size: number): string => {
    const empty = JSON.stringify({ text: '' })
    return JSON.stringify({ text: 'x'.repeat(size - empty.length) })
  }

  it('is taken at the limit and refused one byte past it', async () => {
    assert.equal(BODY_LIMIT, 262144)
    const service = await serve({ routes: echo })
    for (const encoding of [undefined, 'chunked']) {
      const headers: Record<string, string> =
        encoding == null ? {} : { 'transfer-encoding': encoding }
      const most = await service.call('POST /echo', {
        headers,
        body: sized(BODY_LIMIT)
      })
      assert.equal(most.status, 200)
      assert.equal(JSON.stringify(most.body).length, BODY_LIMIT)
      for (const size of [BODY_LIMIT + 1, BODY_LIMIT * 20]) {
        const more = await service.call('POST /echo', {
          headers,
          body: sized(size)
        })
        assert.deepEqual([more.status, more.body.code], [413, 'too large'])
      }
    }
    // An unknown path comes before the size:
    const { status } = await service.call('POST /nothing', {
      body: sized(BODY_LIMIT + 1)
    })
    assert.equal(status, 404)
  })

  it('must be JSON with each field once, right and known', async () => {
    const service = await serve({ routes: echo })
    const cases: Array<[unknown, RegExp]> = [
      [undefined, /Expected an object/],
      ['not json', /valid JSON/],
      ['{"text":"a","text":"b"}', /"text" is given twice/],
      [Buffer.from([0x22, 0xff, 0x22]), /not text/],
      [[], /Expected an object/],
      ['null', /Expected an object/],
      [{}, /at \.text$/],
      [{ text: 7 }, /at \.text$/],
      [{ text: '' }, /at \.text$/],
      [{ text: 'a', other: 1 }, /"other"/]
    ]
    for (const [body, message] of cases) {
      const reply = await service.call('POST /echo', { body })
      assert.equal(reply.status, 400, String(body))
      assert.equal(reply.body.code, 'bad request')
      assert.match(reply.body.error, message)
    }
  })

  it('is waited for a while and no longer', async () => {
    const service = await serve({ routes: echo, receiveMs: 100 })
    const begun = await socketTo(service)
    begun.write(
      `POST /echo HTTP/1.1\r\nhost: a\r\nauthorization: Bearer ${KEY}\r\n` +
        'content-length: 100\r\n\r\n{'
    )
    assert.match(await readAll(begun), /^HTTP\/1.1 408 /)
    assert.equal(service.requests()[0].status, null)
    const silent = await socketTo(service)
    assert.match(await readAll(silent), /^(HTTP\/1.1 408 |$)/)
  })

  it('may take less time than its answer', async () => {
    const slow: Routes = new Map([
      [
        'POST /echo',
        route(asExact({ text: asText }), async body => {
          await new Promise(resolve => setTimeout(resolve, 350))
          return body
        })
      ]
    ])
    const service = await serve({ routes: slow, receiveMs: 100 })
    const { status } = await service.call('POST /echo', { body: { text: 'a' } })
    assert.equal(status, 200)
  })
})

describe('TLS', () => {
  it('has the pin that openssl and the client read from the certificate', async () => {
    const service = await serve({ routes: echo })
    const pem = execFileSync('openssl', [
      ...['x509', '-in', certPath, '-pubkey', '-noout']
    ])
    const der = execFileSync('openssl', ['pkey', '-pubin', '-outform', 'der'], {
      input: pem
    })
    const hash = execFileSync('openssl', ['dgst', '-sha256', '-binary'], {
      input: der
    }).toString('base64')
    assert.equal(pinOf(TLS.cert), ['sha256', hash].join('//'))
    const socket = await socketTo(service)
    const shown = socket.getPeerX509Certificate()?.toString() ?? ''
    socket.destroy()
    assert.equal(pinOf(shown), pinOf(TLS.cert))
  })

  it('is 1.2 at least', async () => {
    const service = await serve({ routes: echo })
    for (const version of ['TLSv1.2', 'TLSv1.3'] as const) {
      const socket = await socketTo(service, {
        minVersion: version,
        maxVersion: version
      })
      assert.equal(socket.getProtocol(), version)
      socket.destroy()
    }
    await assert.rejects(
      socketTo(service, {
        minVersion: 'TLSv1',
        maxVersion: 'TLSv1.1',
        ciphers: 'DEFAULT@SECLEVEL=0'
      })
    )
  })

  it('needs a certificate and its own key', () => {
    const opts = {
      clients: new ClientKeys(
        JSON.stringify([{ name: 'a', sha256: hashKey(KEY) }])
      ),
      routes: echo,
      clock: realClock,
      log: () => {},
      stopping: new Stopping(),
      finish: async () => {}
    }
    for (const tls of [
      { cert: TLS.cert, key: 'none' },
      { cert: 'none', key: TLS.key }
    ]) {
      assert.throws(() => new PoolServer({ ...opts, tls }), ConfigError)
    }
  })

  it('has room for 64 connections and no more', async () => {
    const service = await serve({ routes: echo })
    const sockets: Socket[] = []
    for (let i = 0; i < MAX_CONNECTIONS; ++i) {
      sockets.push(await socketTo(service))
    }
    assert.equal(sockets.length, 64)
    const over = connectTcp(service.port, '127.0.0.1')
    assert.equal(await readAll(over), '')
    assert.ok(sockets.every(socket => !socket.destroyed))
    const [first] = sockets
    const closed = readAll(first)
    first.end()
    await closed
    const again = await socketTo(service)
    for (const socket of [...sockets, again]) socket.destroy()
  })

  it('says why it cannot listen', async () => {
    const service = await serve({ routes: echo })
    const other = new Service(service.pool, { routes: echo })
    await assert.rejects(other.server.listen('127.0.0.1', service.port))
  })
})

describe('the log', () => {
  it('has one line a request, with no body, key, token or address', async () => {
    const service = await serve({}, 'litecoin')
    const { pool, logs } = service
    const { token, sessionId } = pool.fake
    const body = {
      requestId: 'request-1',
      currency: 'litecoin',
      address: 'plantedAddress',
      nativeAmount: '123456',
      ...RUN
    }
    await service.run('POST /fund', body)
    await service.run('GET /budget')
    // Even one that a caller puts where a name goes:
    await service.run('POST /fund', {
      ...body,
      requestId: 'request-2',
      runId: `run ${KEY} ${token} ${sessionId}`
    })
    await service.call('GET /plantedPath', { authorization: null })
    assert.equal(logs.length, 4)
    assert.ok(
      logs.every(line => /^\d{4}-\d\d-\d\dT[\d:.]+Z \{.*\}$/.test(line))
    )
    const [paid, read, hidden, refused] = service.requests()
    assert.equal(hidden.runId, 'run <hidden> <hidden> <hidden>')
    assert.ok(Number.isInteger(paid.ms))
    assert.deepEqual(paid, {
      client: 'tester',
      route: 'POST /fund',
      status: 200,
      runId: RUN.runId,
      lane: RUN.lane,
      ms: paid.ms
    })
    assert.deepEqual(
      [read.route, read.status, read.runId, read.lane],
      ['GET /budget', 200, null, null]
    )
    assert.deepEqual(
      [refused.client, refused.route, refused.status],
      [null, null, 401]
    )
    const all = logs.join('\n')
    for (const secret of [KEY, token, sessionId, 'planted', '123456']) {
      assert.ok(!all.includes(secret), secret)
    }
  })

  it('names the place of an unforeseen error, and not its words', async () => {
    const broken: Routes = new Map([
      [
        'GET /broken',
        route(
          () => undefined,
          async () => {
            throw new RangeError('planted words')
          }
        )
      ],
      [
        'GET /system',
        route(
          () => undefined,
          async () => readdirSync('/planted words') as object
        )
      ],
      [
        'GET /language',
        route(
          () => undefined,
          async () => ({ amount: BigInt('planted words') })
        )
      ],
      [
        'GET /odd',
        route(
          () => undefined,
          async () => {
            // eslint-disable-next-line @typescript-eslint/only-throw-error
            throw 'planted words'
          }
        )
      ]
    ])
    const service = await serve({ routes: broken })
    for (const name of broken.keys()) {
      const { status, body } = await service.call(name)
      assert.equal(status, 500)
      assert.deepEqual(body, {
        error: 'The service failed',
        code: 'internal error'
      })
    }
    assert.match(
      service.logs[0],
      /An unforeseen RangeError at server\.test\.ts:\d+$/
    )
    // One that Node threw is named by the line that called it:
    assert.match(
      service.logs.find(line => line.includes('unforeseen Error')) ?? '',
      /An unforeseen Error at server\.test\.ts:\d+$/
    )
    // And so is one that the language threw, whose own frame has no place:
    assert.match(
      service.logs.find(line => line.includes('SyntaxError')) ?? '',
      /An unforeseen SyntaxError at server\.test\.ts:\d+$/
    )
    assert.ok(!service.logs.join().includes('planted'))
  })

  it('keeps an entry on one line', () => {
    const lines: string[] = []
    hidingLog(line => lines.push(line), realClock)('one\r\ntwo\nthree')
    assert.match(lines[0], /Z one two three$/)
  })
})

describe('a client that goes away', () => {
  it('stops nothing, and its request is in the log', async () => {
    const service = await serve({}, 'litecoin')
    const { pool } = service
    const body = JSON.stringify({
      requestId: 'request-1',
      currency: 'litecoin',
      address: 'payee',
      nativeAmount: '1000000',
      ...RUN
    })
    const socket = await socketTo(service)
    const reached = new Promise<void>(resolve => {
      pool.fake.onCall = route => {
        if (route === 'makeSpend') {
          socket.destroy()
          resolve()
        }
      }
    })
    socket.write(
      `POST /fund HTTP/1.1\r\nhost: a\r\nauthorization: Bearer ${KEY}\r\n` +
        `content-length: ${body.length}\r\n\r\n${body}`
    )
    await reached
    await pool.clock.pass(MINUTES)
    assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
    assert.equal(service.requests()[0].status, 200)
    // It asks again, and is told what became of it:
    const again = await service.run('POST /fund', JSON.parse(body))
    assert.equal(again.body.txid, pool.sent('litecoin')[0].txid)
    assert.equal(pool.sent('litecoin').length, 1)
  })
})

describe('a stop', () => {
  const order = (currency: string, requestId: string): object => ({
    requestId,
    currency,
    address: 'payee',
    nativeAmount: '1000000',
    ...RUN
  })

  it('finishes a payment that has its intent, and nothing else', async () => {
    const service = await serve({}, 'litecoin', 'dogecoin', 'ripple')
    const { pool, server } = service
    const { fake, clock } = pool
    fake.next('broadcastTx', { how: 'slow', ms: 30 * 1000 })
    const paid = service.call('POST /fund', {
      body: order('litecoin', 'broadcast')
    })
    await clock.pass(1000)
    assert.deepEqual(pool.kinds(), ['intent'])

    const queued = service.call('POST /fund', {
      body: order('litecoin', 'queued')
    })
    fake.next('makeSpend', { how: 'hang' })
    const building = service.call('POST /fund', {
      body: order('dogecoin', 'building')
    })
    await clock.pass(1000)
    // This one waits for a block, between two tries:
    pool.funding('ripple').held.add('height')
    const waiting = service.call('POST /fund', {
      body: order('ripple', 'waiting')
    })
    await clock.pass(1000)
    fake.next('currencyWallets', { how: 'hang' })
    const reading = service.call('GET /budget')
    await clock.pass(1000)

    const stopped = server.stop()
    const refused = await Promise.all([queued, building, waiting, reading])
    for (const { status, body, headers } of refused) {
      assert.deepEqual([status, body.code], [503, 'stopping'])
      assert.equal(headers.connection, 'close')
    }
    // No time has passed for them, and the payment is still being sent:
    assert.deepEqual(pool.kinds(), ['intent'])
    await assert.rejects(service.call('GET /budget'), /ECONNREFUSED/)

    const reply = await clock.run(paid)
    await clock.run(stopped)
    assert.equal(reply.status, 200)
    assert.equal(reply.body.txid, pool.sent('litecoin')[0].txid)
    assert.deepEqual(pool.kinds(), ['intent', 'sent', 'saved'])
    assert.equal(fake.count('broadcastTx'), 1)
    assert.equal(pool.budget.totals('2026-12-10').day.reserved, 0)

    // The next service has nothing open, and makes what this one did not:
    pool.restartService()
    const next = await openService(pool)
    const made = await next.run('POST /fund', order('litecoin', 'queued'))
    assert.equal(made.status, 200)
    assert.equal(pool.sent('litecoin').length, 2)
  })

  it('comes before the intent or after it, and never between', async () => {
    const steps = ['wallet', 'makeSpend', 'ratesQuery']
    for (const step of [...steps, 'signTx', 'broadcastTx', 'saveTx']) {
      const service = await serve({}, 'litecoin')
      const { pool } = service
      let stopped: Promise<void> | undefined
      pool.fake.onCall = route => {
        if (route === step) stopped ??= service.server.stop()
      }
      const reply = await service.run('POST /fund', order('litecoin', 'one'))
      assert.ok(stopped != null, step)
      await pool.clock.run(stopped)
      // What was asked of the engine before the stop is answered after it:
      await pool.clock.pass(MINUTES)
      const isSent = step === 'broadcastTx' || step === 'saveTx'
      assert.equal(reply.status, isSent ? 200 : 503, step)
      assert.deepEqual(
        pool.kinds(),
        isSent ? ['intent', 'sent', 'saved'] : [],
        step
      )
      assert.equal(pool.sent('litecoin').length, isSent ? 1 : 0)
    }
  })

  it('is over when its unresolved payment is, inside five and a half minutes', async () => {
    const service = await serve({}, 'litecoin')
    const { pool, server } = service
    const hang = { how: 'hang' } as const
    pool.fake.next('broadcastTx', hang, hang, hang)
    pool.fake.next('getTransactions', hang)
    const paid = service.call('POST /fund', { body: order('litecoin', 'one') })
    await pool.clock.pass(1000)
    const minutes = await pool.clock.minutes(server.stop())
    assert.ok(minutes > 3 && minutes <= 5.5, String(minutes))
    const { status, body } = await paid
    assert.deepEqual([status, body.code], [502, 'unresolved'])
    assert.equal(pool.ledger.state.open.size, 1)
  })

  it('takes six minutes at most', async () => {
    const service = await serve({
      routes: echo,
      finish: async () => {
        await new Promise(() => {})
      }
    })
    const { clock } = service.pool
    assert.equal(await clock.minutes(service.server.stop()), 6)
  })

  it('refuses what still comes on an open connection, after its key', async () => {
    let end = (): void => {}
    const service = await serve({
      routes: echo,
      finish: async () => {
        await new Promise<void>(resolve => {
          end = resolve
        })
      }
    })
    const begun = await socketTo(service)
    // One whose body never comes does not hold the stop up:
    begun.write(
      `POST /echo HTTP/1.1\r\nhost: a\r\nauthorization: Bearer ${KEY}\r\n` +
        'content-length: 9\r\n\r\n'
    )
    const late = await socketTo(service)
    late.write('POST /echo HTTP/1.1\r\nhost: a\r\n')
    await new Promise(resolve => setTimeout(resolve, 50))
    const stopped = service.server.stop()
    assert.match(await readAll(begun), /^HTTP\/1.1 503 [^]*"code":"stopping"/)
    late.write(
      `authorization: Bearer ${KEY}\r\ncontent-length: 12\r\n\r\n{"text":"a"}`
    )
    const refusal = await readAll(late)
    assert.match(refusal, /^HTTP\/1.1 503 [^]*"code":"stopping"/)
    assert.match(refusal, /\r\nconnection: close\r\n/i)
    end()
    await stopped
  })
})
