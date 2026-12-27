// The service's TLS server. It checks each request in one order: the client's
// key, the method and path, the body's size, its shape. The key comes first,
// so a caller without one learns nothing about the routes. The log has one line
// a request, with no body, header or address in it.

import { createHash, X509Certificate } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type Server } from 'node:https'
import type { AddressInfo, Socket } from 'node:net'

import type { Cleaner } from 'cleaners'

import { hide, remember } from '../runner/redact'
import type { ClientKeys } from './clientKeys'
import { ConfigError, parseStrictJson } from './config'
import { type Clock, EngineRefused } from './engineClient'
import { OwnError, unforeseen } from './errors'
import { RequestRefused } from './requests'
import type { Stopping } from './stopping'

/** The largest body, in bytes. */
export const BODY_LIMIT = 256 * 1024
/** How long a client may take to send a request. */
const RECEIVE_MS = 20 * 1000
export const MAX_CONNECTIONS = 64
/** The most a stop takes: a payment with an intent needs five and a half. */
const STOP_MS = 6 * 60 * 1000

/** Each code's status. README.md, "The routes", says what each means. */
export const STATUSES = {
  'bad request': 400,
  'request id reused': 400,
  'bad key': 401,
  'no route': 404,
  'unknown lease': 404,
  'already recorded': 409,
  'blocked: no free spend wallet': 409,
  'blocked: payment amount': 409,
  'blocked: pool budget': 409,
  'blocked: pool funds': 409,
  'lease over': 409,
  'wallet on hold': 409,
  'too large': 413,
  'refused by the engine': 502,
  /** After a broadcast. A repeat or a `record`, which sent nothing, is 409. */
  unresolved: 502,
  busy: 503,
  'engine unavailable': 503,
  'ledger unavailable': 503,
  'no price': 503,
  stopping: 503,
  'wallets loading': 503
}

/** The code of every refusal but one that nobody foresaw. */
export type RefusalCode = keyof typeof STATUSES

/** A request that is refused. What it sent before that is in the ledger. */
export class Refusal extends OwnError {
  constructor(readonly code: RefusalCode, message: string) {
    super(message)
  }
}

interface Answer {
  status: number
  body: object
}

/** An error's code and words, or undefined for one that nobody foresaw. */
export function refusalOf(
  error: any
): { code: RefusalCode; text: string } | undefined {
  let code: unknown = error?.code
  let text = String(error?.message)
  if (error instanceof EngineRefused) {
    if (error.engineCode === 'WALLET_NOT_FOUND') {
      // Wallets load in the background after a sign-in:
      code = 'wallets loading'
      text = 'The engine has not loaded the wallet'
    }
  }
  if (typeof code !== 'string' || !Object.hasOwn(STATUSES, code)) return
  return { code: code as RefusalCode, text }
}

function answerTo(error: any): Answer | undefined {
  const refusal = refusalOf(error)
  if (refusal == null) return
  const { code, text } = refusal
  const status =
    code === 'unresolved' && error instanceof RequestRefused
      ? 409
      : STATUSES[code]
  // An unresolved payment's own id, to settle it by:
  const id: unknown = code === 'unresolved' ? error.intentId : undefined
  return { status, body: { error: hide(text), code, id } }
}

/** One route: how it reads a body, and what it answers. */
export interface Route {
  /** Throws, naming the field, for a body that does not fit. */
  read: (raw: unknown) => { body: unknown; answer: () => Promise<object> }
}

export const route = <T>(
  clean: Cleaner<T>,
  answer: (body: T) => Promise<object>
): Route => ({
  read: raw => {
    const body = clean(raw)
    return { body, answer: async () => await answer(body) }
  }
})

/** By method and path, as `GET /budget`. */
export type Routes = ReadonlyMap<string, Route>

/** A log that hides every secret met so far, one line for each entry. */
export const hidingLog =
  (write: (line: string) => void, clock: Clock) =>
  (line: string): void => {
    write(`${clock.now().toISOString()} ${hide(line).replace(/[\r\n]+/g, ' ')}`)
  }

/** Says where an error came from, and not its words: they can quote a value. */
export function unforeseen(error: unknown): string {
  const { name, stack = '' } = error instanceof Error ? error : new Error()
  const [, place = 'unknown'] = /\n\s+at .*?([\w.]+:\d+):\d+/.exec(stack) ?? []
  return `An unforeseen ${name} at ${place}`
}

/** A certificate's pin, as `curl --pinnedpubkey` takes it. */
export function pinOf(cert: string): string {
  const key = new X509Certificate(cert).publicKey
  return `sha256//${createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('base64')}`
}

/** The client went away before its request was whole. */
class Gone extends Error {}

/** Reads a body up to the limit. What comes after it is read and dropped. */
async function readBody(request: IncomingMessage): Promise<string> {
  return await new Promise((resolve, reject) => {
    const tooLarge = (): void => {
      reject(new Refusal('too large', `The body is over ${BODY_LIMIT} bytes`))
    }
    if (Number(request.headers['content-length']) > BODY_LIMIT) {
      tooLarge()
      return
    }
    let parts: Buffer[] = []
    let size = 0
    request.on('data', (part: Buffer) => {
      size += part.length
      if (size > BODY_LIMIT) {
        parts = []
        tooLarge()
      } else {
        parts.push(part)
      }
    })
    request.on('end', () => {
      try {
        const decoder = new TextDecoder('utf-8', { fatal: true })
        resolve(decoder.decode(Buffer.concat(parts)))
      } catch {
        reject(new Refusal('bad request', 'The body is not text'))
      }
    })
    const gone = (): void => {
      reject(new Gone())
    }
    request.on('error', gone)
    request.on('close', gone)
  })
}

/**
 * Reads and drops the rest of a request. A connection that closes with some of
 * it unread is reset, and the client may lose the answer.
 */
async function drain(request: IncomingMessage): Promise<void> {
  if (request.complete || request.destroyed) return
  await new Promise<void>(resolve => {
    request.once('end', resolve)
    request.once('close', resolve)
    request.resume()
  })
}

export class PoolServer {
  private readonly server: Server
  /** The requests with an answer still to send. */
  private readonly underWay = new Set<Promise<void>>()

  constructor(
    private readonly opts: {
      tls: { cert: string; key: string }
      clients: ClientKeys
      routes: Routes
      clock: Clock
      /** Has `hidingLog` before it. */
      log: (line: string) => void
      stopping: Stopping
      /** Resolves when no payment that has an intent is under way. */
      finish: () => Promise<void>
      /** For a test that sends too slowly. */
      receiveMs?: number
    }
  ) {
    const { tls, receiveMs = RECEIVE_MS } = opts
    try {
      this.server = createServer(
        {
          cert: tls.cert,
          key: tls.key,
          minVersion: 'TLSv1.2',
          handshakeTimeout: receiveMs,
          requestTimeout: receiveMs,
          connectionsCheckingInterval: Math.min(1000, receiveMs)
        },
        (request, response) => {
          const work = this.handle(request, response).finally(() => {
            this.underWay.delete(work)
          })
          this.underWay.add(work)
        }
      )
    } catch {
      throw new ConfigError('The TLS certificate and key cannot be used')
    }
    this.server.maxConnections = MAX_CONNECTIONS
  }

  /** Answers the port. */
  async listen(host: string, port: number): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(port, host, () => {
        this.server.off('error', reject)
        resolve()
      })
    })
    return (this.server.address() as AddressInfo).port
  }

  /**
   * Takes no more connections, ends what has sent nothing, and waits for the
   * payments that have an intent and for every answer, but not for ever.
   */
  async stop(): Promise<void> {
    const { stopping, finish, clock } = this.opts
    this.server.close()
    stopping.begin()
    await new Promise<void>((resolve, reject) => {
      const cancel = clock.after(STOP_MS, resolve)
      const finished = async (): Promise<void> => {
        await finish()
        while (this.underWay.size > 0) await Promise.all(this.underWay)
      }
      finished().finally(cancel).then(resolve, reject)
    })
    this.server.closeAllConnections()
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> {
    const { clients, routes, clock, log, stopping } = this.opts
    const start = clock.now().getTime()
    const name = `${request.method} ${request.url}`
    const wanted = routes.get(name)
    const line = {
      client: null as string | null,
      // Not a path that is no route: it could hold anything.
      route: wanted == null ? null : name,
      status: null as number | null,
      runId: null as string | null,
      lane: null as string | null
    }

    const work = async (): Promise<Answer> => {
      const [, key = ''] =
        /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '') ?? []
      const client = clients.nameOf(key)
      if (client == null) throw new Refusal('bad key', 'A client key is needed')
      remember(key)
      line.client = client
      if (wanted == null)
        throw new Refusal('no route', 'There is no such route')

      const text = await stopping.whileRunning(
        async () => await readBody(request)
      )
      let read: ReturnType<Route['read']>
      try {
        read = wanted.read(text === '' ? undefined : parseStrictJson(text))
      } catch (error: any) {
        throw new Refusal('bad request', String(error?.message))
      }
      const { runId, lane } = (read.body ?? {}) as Record<string, unknown>
      if (typeof runId === 'string') line.runId = runId
      if (typeof lane === 'string') line.lane = lane
      return { status: 200, body: await read.answer() }
    }

    let answer: Answer | undefined
    try {
      answer = await work()
    } catch (error) {
      if (!(error instanceof Gone)) {
        answer = answerTo(error) ?? this.unforeseen(error)
      }
    }
    if (answer != null) {
      line.status = answer.status
      // A stop does not wait for a body that nobody will read:
      await stopping
        .whileRunning(async () => {
          await drain(request)
        })
        .catch(() => {})
      await this.send(response, request.socket, answer)
    }
    log(JSON.stringify({ ...line, ms: clock.now().getTime() - start }))
  }

  private unforeseen(error: unknown): Answer {
    this.opts.log(unforeseen(error))
    return {
      status: 500,
      body: { error: 'The service failed', code: 'internal error' }
    }
  }

  /** Resolves when the answer is on its way, or the client is gone. */
  private async send(
    response: ServerResponse,
    socket: Socket,
    { status, body }: Answer
  ): Promise<void> {
    const last = this.opts.stopping.begun
    await new Promise<void>(resolve => {
      // The last answer is whole only when its connection is closed:
      ;(last ? socket : response).once('close', resolve)
      if (socket.destroyed) resolve()
      response.writeHead(status, {
        'content-type': 'application/json',
        ...(last ? { connection: 'close' } : {})
      })
      response.end(JSON.stringify(body))
    })
  }
}
