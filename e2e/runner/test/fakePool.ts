// A fund pool's service with scripted answers, on a real TLS port of this
// computer, and a clock that moves only when the client pauses or a request
// passes its limit.

import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { afterEach } from 'node:test'

import { pinOf } from '../../fundPool/server'
import { TLS } from '../../fundPool/test/service'
import type { PoolOptions, PoolRoute } from '../pool'
import { fakeClock } from './fakeClock'

/**
 * One answer: a body with its status, 200 unless given, or text as it is.
 * `drop` closes the connection with no answer, `cut` does it in the middle of
 * one, and `hang` lets the request pass its limit.
 */
export type FakeReply =
  | { status?: number; body: unknown }
  | { status: number; text: string }
  | 'drop'
  | 'cut'
  | 'hang'

/** What the service words a refusal with, which no error may quote. */
export const POOL_WORDS = 'words-of-the-service'

export const refusedWith = (
  code: string,
  status = 409,
  id?: string
): FakeReply => ({ status, body: { error: POOL_WORDS, code, id } })

export interface FakePool {
  /** All that `openPool` takes. */
  options: Required<PoolOptions>
  /** The connections made, whether or not a request came over them. */
  connections: () => number
  /** Every request heard, its body as it was sent. */
  asked: Array<{ route: string; authorization?: string; body: string }>
  /** Has a route give these answers in order, and then the last one again. */
  answer: (route: PoolRoute, ...replies: FakeReply[]) => void
  /** Runs as each request is heard, before its answer. */
  onAsked: (route: string) => void
  /** The limit of each request so far, in minutes. */
  limits: number[]
  clock: ReturnType<typeof fakeClock>
  /** Takes no more connections, and ends those it has. */
  stop: () => Promise<void>
}

const MINUTES = 60 * 1000

async function fakePool(): Promise<FakePool> {
  const clock = fakeClock()
  const scripts = new Map<string, FakeReply[]>()
  const timers = new Set<() => void>()
  let connections = 0

  const server = createServer(TLS, (request, response) => {
    const parts: Buffer[] = []
    request.on('data', (part: Buffer) => parts.push(part))
    request.on('end', () => {
      const route = (request.url ?? '').slice(1)
      pool.asked.push({
        route: `${request.method ?? ''} ${request.url ?? ''}`,
        authorization: request.headers.authorization,
        body: Buffer.concat(parts).toString('utf8')
      })
      pool.onAsked(route)
      const replies = scripts.get(route) ?? []
      const reply = replies.length > 1 ? replies.shift() : replies[0]
      if (reply == null || reply === 'drop') {
        request.socket.destroy()
      } else if (reply === 'cut') {
        response.writeHead(200, { 'content-length': 100 })
        response.write('{"id":', () => request.socket.destroy())
      } else if (reply === 'hang') {
        for (const expire of [...timers]) expire()
      } else {
        response.writeHead(reply.status ?? 200)
        response.end('text' in reply ? reply.text : JSON.stringify(reply.body))
      }
    })
  })
  server.on('connection', () => {
    connections += 1
  })
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo

  const pool: FakePool = {
    options: {
      url: `https://127.0.0.1:${port}`,
      pin: pinOf(TLS.cert),
      key: 'test-pool-client-key-0001',
      now: clock.now,
      sleep: clock.pause,
      after: (ms, run) => {
        pool.limits.push(ms / MINUTES)
        const expire = (): void => {
          timers.delete(expire)
          clock.pause(ms).catch(() => {})
          run()
        }
        timers.add(expire)
        return () => {
          timers.delete(expire)
        }
      }
    },
    connections: () => connections,
    asked: [],
    answer: (route, ...replies) => {
      scripts.set(route, replies)
    },
    onAsked: () => {},
    limits: [],
    clock,
    stop: async () => {
      if (!server.listening) return
      await new Promise<void>(resolve => {
        server.close(() => {
          resolve()
        })
        server.closeAllConnections()
      })
    }
  }
  return pool
}

/** For a file of tests: opens fake pools, and stops them after each test. */
export function closingFakePools(): typeof fakePool {
  const open: FakePool[] = []
  afterEach(async () => {
    for (const pool of open.splice(0)) await pool.stop()
  })
  return async () => {
    const pool = await fakePool()
    open.push(pool)
    return pool
  }
}
