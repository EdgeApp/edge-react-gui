// The service on a real TLS port of this computer, in front of a pool with a
// fake engine, and a client that calls it. The certificate is made for the run.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'node:test'

import { ClientKeys, hashKey } from '../clientKeys'
import { poolRoutes } from '../routes'
import { hidingLog, PoolServer, type Routes } from '../server'
import type { Pool } from './helpers'

export const KEY = 'a-client-key-of-this-test-run'

const dir = mkdtempSync(join(tmpdir(), 'fund-pool-tls-'))
process.on('exit', () => {
  rmSync(dir, { recursive: true, force: true })
})
export const certPath = join(dir, 'cert')
export const keyPath = join(dir, 'private')
execFileSync(
  'openssl',
  [
    ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
    ...['-subj', '/CN=fund-pool', '-keyout', keyPath, '-out', certPath]
  ],
  { stdio: 'ignore' }
)
export const TLS = {
  cert: readFileSync(certPath, 'utf8'),
  key: readFileSync(keyPath, 'utf8')
}

export interface CallOptions {
  /** Undefined for the right key, and null for none. */
  authorization?: string | null
  /** Sent as JSON, unless it is text already. */
  body?: unknown
  headers?: Record<string, string>
}

export interface Reply {
  status: number
  body: any
  headers: Record<string, unknown>
}

/** One request over TLS to a service on this computer, and its whole answer. */
export async function callService(
  port: number,
  name: string,
  opts: CallOptions = {}
): Promise<Reply> {
  const [method, path] = name.split(' ')
  const { authorization = `Bearer ${KEY}`, body } = opts
  const text =
    body === undefined || typeof body === 'string' || Buffer.isBuffer(body)
      ? body
      : JSON.stringify(body)
  return await new Promise<Reply>((resolve, reject) => {
    const sending = httpsRequest(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        ca: TLS.cert,
        // The pin stands for the name, which the certificate leaves out:
        checkServerIdentity: () => undefined,
        agent: false,
        headers: {
          ...opts.headers,
          ...(authorization == null ? {} : { authorization })
        }
      },
      answer => {
        const parts: Buffer[] = []
        answer.on('data', (part: Buffer) => parts.push(part))
        answer.on('error', reject)
        answer.on('end', () => {
          const reply = Buffer.concat(parts).toString('utf8')
          resolve({
            status: answer.statusCode ?? 0,
            headers: answer.headers,
            body: reply === '' ? undefined : JSON.parse(reply)
          })
        })
      }
    )
    sending.on('error', reject)
    sending.end(text)
  })
}

export class Service {
  readonly server: PoolServer
  readonly logs: string[] = []
  port = 0
  /** The requests and answers on their way, which the clock waits for. */
  private moving = 0

  constructor(
    readonly pool: Pool,
    opts: {
      routes?: Routes
      receiveMs?: number
      finish?: () => Promise<void>
    } = {}
  ) {
    const { clock, stopping, spender } = pool
    const { routes = poolRoutes(pool), receiveMs } = opts
    this.server = new PoolServer({
      tls: TLS,
      clients: new ClientKeys(
        JSON.stringify([
          { name: 'other', sha256: hashKey('a-key-of-another-client') },
          { name: 'tester', sha256: hashKey(KEY) }
        ])
      ),
      routes: this.watch(routes),
      clock,
      log: hidingLog(line => this.logs.push(line), clock),
      stopping,
      finish:
        opts.finish ??
        (async () => {
          await spender.finish()
        }),
      receiveMs
    })
  }

  static async open(
    pool: Pool,
    opts?: ConstructorParameters<typeof Service>[1]
  ): Promise<Service> {
    const service = new Service(pool, opts)
    service.port = await service.server.listen('127.0.0.1', 0)
    return service
  }

  private move(by: 1 | -1): void {
    this.moving += by
    const { active } = this.pool.clock
    if (this.moving > 0) active.add('https')
    else active.delete('https')
  }

  /** Has the clock wait for a request but for the time a route works on it. */
  private watch(routes: Routes): Routes {
    return new Map(
      [...routes].map(([name, route]) => [
        name,
        {
          read: raw => {
            const { body, answer } = route.read(raw)
            return {
              body,
              answer: async () => {
                this.move(-1)
                try {
                  return await answer()
                } finally {
                  this.move(1)
                }
              }
            }
          }
        }
      ])
    )
  }

  /** One request over TLS, and its whole answer. */
  async call(name: string, opts: CallOptions = {}): Promise<Reply> {
    this.move(1)
    try {
      return await callService(this.port, name, opts)
    } finally {
      this.move(-1)
    }
  }

  /**
   * The pool's clock for a client that has its own connections: when it is, a
   * pause, and a request's limit, which it cancels when the request is over.
   */
  clientTime(): {
    now: () => Date
    sleep: (ms: number) => Promise<void>
    after: (ms: number, run: () => void) => () => void
  } {
    const { clock } = this.pool
    return {
      now: clock.now,
      sleep: async ms => {
        await new Promise<void>(resolve => clock.after(ms, resolve))
      },
      after: (ms, run) => {
        this.move(1)
        const stop = clock.after(ms, run)
        let isOver = false
        return () => {
          if (isOver) return
          isOver = true
          this.move(-1)
          stop()
        }
      }
    }
  }

  /** The same, and the clock runs until it is answered. */
  async run(name: string, body?: unknown): Promise<Reply> {
    return await this.pool.clock.run(this.call(name, { body }))
  }

  /** The requests' lines in the log. */
  requests(): any[] {
    return this.logs
      .filter(line => line.includes(' {'))
      .map(line => JSON.parse(line.slice(line.indexOf('{'))))
  }
}

/**
 * For a file of tests: opens services, and stops them all after each test. It
 * comes before `closingPools`, since a service needs its pool to stop.
 */
export function closingServices(): typeof Service.open {
  const open: Service[] = []
  afterEach(async () => {
    for (const { server, pool } of open.splice(0)) {
      await pool.clock.run(server.stop())
    }
  })
  return async (...args) => {
    const service = await Service.open(...args)
    open.push(service)
    return service
  }
}
