import { afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals'
import fs from 'fs'
import http from 'http'
import net from 'net'
import os from 'os'
import path from 'path'

import { ApiClient } from '../../cli/client/apiClient'

// Real timers: these drive a real socket.
beforeAll(() => {
  jest.useRealTimers()
})

const servers: Array<net.Server | http.Server> = []
const tempDirs: string[] = []
/**
 * Every connection these servers accepted.
 *
 * `close()` stops a server listening but does nothing about a connection it
 * has already accepted, and one case below deliberately accepts and then says
 * nothing. Left open, that connection keeps the listener open, jest reports
 * the open handles and force-exits the worker, and a live socket in a shared
 * worker is how an unrelated suite starts failing intermittently.
 */
const accepted: net.Socket[] = []

afterEach(async () => {
  for (const socket of accepted.splice(0)) socket.destroy()
  // Awaited: `close` is asynchronous, so returning before its callback would
  // leave the handle open for whatever runs next.
  await Promise.all(
    servers.splice(0).map(async server => {
      await new Promise<void>(resolve => {
        server.close(() => {
          resolve()
        })
      })
    })
  )
  for (const dir of tempDirs.splice(0)) {
    // The whole `mkdtemp` directory, not just the socket file inside it:
    // unlinking the file alone leaves one directory per case behind in
    // $TMPDIR.
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/**
 * A socket path this test owns: a unix socket in a fresh directory, or on
 * Windows, which cannot listen on a file path, a pipe named after one.
 */
function tempSocket(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-cli-api-'))
  tempDirs.push(dir)
  const socketPath = path.join(dir, 'engine.sock')
  return process.platform === 'win32'
    ? path.join('\\\\?\\pipe', socketPath)
    : socketPath
}

/** Listen on `socketPath` and hand each connection to `onConnection`. */
async function rawServer(
  socketPath: string,
  onConnection: (socket: net.Socket) => void
): Promise<void> {
  const server = net.createServer(socket => {
    accepted.push(socket)
    onConnection(socket)
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(socketPath, resolve))
}

describe('ApiClient.sendRequest', () => {
  it('rejects when the engine dies mid-response', async () => {
    const socketPath = tempSocket()
    // Headers, then a truncated body, then the connection drops. Node routes
    // this to the *response*, not the request, so without `res.on('error')`
    // and `res.on('aborted')` the promise would never settle: the CLI would
    // print nothing and exit 0, and `edge-cli spend … && echo sent` would
    // print `sent`.
    await rawServer(socketPath, socket => {
      socket.write(
        'HTTP/1.1 200 OK\r\n' +
          'Content-Type: application/json\r\n' +
          'Content-Length: 120\r\n' +
          '\r\n' +
          '{"apiVersion":"1.0.0","pid":1234,'
      )
      setTimeout(() => socket.destroy(), 20)
    })

    const client = new ApiClient({ socketPath, timeoutMs: 5000 })
    await expect(client.get('/engine/status')).rejects.toThrow(
      /closed the connection while answering/
    )
  })

  it('names the connection when the engine dies before answering', async () => {
    // The commonest way an engine dies — `SIGKILL`, the OOM killer, a
    // container stop — reaches the *request* as a bare `ECONNRESET`, before
    // any headers exist for `res.on('aborted')` to fire on. Unclassified it
    // would fall through `printError`'s generic arm as
    // `{"code":"INTERNAL_ERROR","status":500}` and exit 1, telling the
    // caller the engine answered 500 when it had answered nothing, and
    // under a code the catalogue declares `origin: 'engine'`.
    const socketPath = tempSocket()
    await rawServer(socketPath, socket => {
      // Gone before any headers exist. Node reports this to the request as
      // `EPIPE` when it dies during the write and `ECONNRESET` when it dies
      // after it; both are the same event to a caller.
      socket.destroy()
    })

    const client = new ApiClient({ socketPath, timeoutMs: 5000 })
    const error = await client.get('/engine/status').then(
      () => undefined,
      (error: unknown) => error as { code?: string; message?: string }
    )
    expect(error?.code).toBe('CONNECTION_CLOSED')
    expect(error?.message).toMatch(/closed the connection before answering/)
    expect(error?.message).toMatch(/may or may not have taken effect/)
  })

  it('keeps the session id and the query out of its messages', async () => {
    const socketPath = tempSocket()
    await rawServer(socketPath, socket => {
      socket.destroy()
    })

    const client = new ApiClient({ socketPath, timeoutMs: 5000 })
    await expect(
      client.get('/account/secret-session/transactions?searchString=rent')
    ).rejects.toThrow(
      'before answering GET /account/{sessionId}/transactions. The command'
    )
  })

  /** Starts an answer to a request, and drops the connection part way. */
  const dropMidAnswer =
    (head: string) =>
    (socket: net.Socket): void => {
      socket.write(`${head}\r\nContent-Length: 120\r\n\r\n{"partial":`)
      setTimeout(() => socket.destroy(), 20)
    }

  const secretPath = '/account/secret-session/transactions?searchString=rent'
  const shownPath = 'GET /account/{sessionId}/transactions'

  it('keeps them out of a timeout', async () => {
    const socketPath = tempSocket()
    await rawServer(socketPath, () => {})
    const client = new ApiClient({ socketPath, timeoutMs: 150 })
    await expect(client.get(secretPath)).rejects.toThrow(`${shownPath}. The`)
  })

  it('keeps them out of a half finished answer', async () => {
    const socketPath = tempSocket()
    await rawServer(socketPath, dropMidAnswer('HTTP/1.1 200 OK'))
    const client = new ApiClient({ socketPath, timeoutMs: 5000 })
    await expect(client.get(secretPath)).rejects.toThrow(`${shownPath}. The`)
  })

  it('keeps them out of a dropped stream', async () => {
    const socketPath = tempSocket()
    await rawServer(socketPath, dropMidAnswer('HTTP/1.1 200 OK'))
    const client = new ApiClient({ socketPath, timeoutMs: 5000 })
    await expect(client.stream(secretPath, () => {})).rejects.toThrow(
      `streaming ${shownPath}.`
    )
  })

  it('keeps them out of a dropped stream refusal', async () => {
    const socketPath = tempSocket()
    await rawServer(socketPath, dropMidAnswer('HTTP/1.1 404 Not Found'))
    const client = new ApiClient({ socketPath, timeoutMs: 5000 })
    await expect(client.stream(secretPath, () => {})).rejects.toThrow(
      `answering ${shownPath} with HTTP 404.`
    )
  })

  it.each([
    ['/admin/repo-get/secret-sync-key?path=x', '/admin/repo-get/{redacted}'],
    ['/admin/repo-get/secret-sync-key/', '/admin/repo-get/{redacted}/'],
    ['/admin/lobby-handle/delete/id', '/admin/lobby-handle/delete/{redacted}'],
    ['/admin/fetch-challenge', '/admin/fetch-challenge'],
    ['/object/%zz', '/object/%zz'],
    [
      '/account/sess/fetch-lobby/id',
      '/account/{sessionId}/fetch-lobby/{redacted}'
    ],
    [
      '/account/sess/fetch-lobby/id/',
      '/account/{sessionId}/fetch-lobby/{redacted}/'
    ],
    [
      '/account/sess/approve-login-request/id',
      '/account/{sessionId}/approve-login-request/{redacted}'
    ],
    [
      '/account/sess/object/pending_id',
      '/account/{sessionId}/object/{redacted}'
    ],
    [
      '/account/sess/object/delete/pending_id',
      '/account/{sessionId}/object/delete/{redacted}'
    ],
    ['/pending-edge-login/id', '/pending-edge-login/{redacted}'],
    [
      '/pending-edge-login/cancel-request/id',
      '/pending-edge-login/cancel-request/{redacted}'
    ],
    ['/pending-edge-login/cancel-request', '/pending-edge-login/cancel-request']
  ])('shows the path %s as %s', async (requested, shown) => {
    const socketPath = tempSocket()
    await rawServer(socketPath, socket => {
      socket.destroy()
    })
    const client = new ApiClient({ socketPath, timeoutMs: 5000 })
    await expect(client.get(requested)).rejects.toThrow(
      `before answering GET ${shown}. The command`
    )
  })

  it('rejects, rather than hanging, when the response ends with no body', async () => {
    const socketPath = tempSocket()
    await rawServer(socketPath, socket => {
      socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n')
      socket.end()
    })
    const client = new ApiClient({ socketPath, timeoutMs: 5000 })
    await expect(client.get('/engine/status')).rejects.toThrow(/HTTP 500/)
  })

  it('reports the route and the deadline when a request times out', async () => {
    const socketPath = tempSocket()
    // Accept and say nothing at all.
    await rawServer(socketPath, () => {})
    const client = new ApiClient({ socketPath, timeoutMs: 150 })
    await expect(client.get('/engine/status')).rejects.toThrow(
      /timed out after 0\.15s: GET \/engine\/status/
    )
  })

  it('cleans the error envelope rather than casting it', async () => {
    const socketPath = tempSocket()
    const server = http.createServer((req, res) => {
      accepted.push(req.socket)
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          error: {
            code: 'WALLET_NOT_FOUND',
            message: 'No wallet matches that id',
            status: 404
          }
        })
      )
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socketPath, resolve))

    const client = new ApiClient({ socketPath, timeoutMs: 5000 })
    await expect(client.get('/engine/status')).rejects.toMatchObject({
      code: 'WALLET_NOT_FOUND',
      status: 404
    })
  })
})

/**
 * The locale warning runs once, after the first *request* — and not after a
 * stream.
 *
 * `openStream` resolves when the stream ends, and the ordinary reason it ends
 * is that the engine went away: `engine-stop`, or the idle shutdown. Running
 * the hook there would send `/engine/status` at a socket with nothing
 * listening, and the client's own `onConnectFail` would then spawn a
 * replacement daemon purely to read a locale back. The warning is also
 * useless to `subscribe`, which could only hear it after its stream is over.
 */
describe('ApiClient first-response hook', () => {
  /** One SSE frame, then the engine ends the stream. */
  async function eventServer(socketPath: string): Promise<void> {
    await rawServer(socketPath, socket => {
      socket.write(
        'HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n' +
          'event: engine.ready\ndata: {}\n\n'
      )
      socket.end()
    })
  }

  it('does not run after a stream ends', async () => {
    const socketPath = tempSocket()
    await eventServer(socketPath)
    let hooks = 0
    const client = new ApiClient({
      socketPath,
      timeoutMs: 5000,
      onFirstResponse: async () => {
        hooks += 1
      }
    })

    const seen: string[] = []
    await client.stream('/engine/events', type => {
      seen.push(type)
    })
    expect(seen).toStrictEqual(['engine.ready'])
    expect(hooks).toBe(0)
  })

  it('still runs after an ordinary request', async () => {
    const socketPath = tempSocket()
    const server = http.createServer((req, res) => {
      accepted.push(req.socket)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: true }))
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socketPath, resolve))

    let hooks = 0
    const client = new ApiClient({
      socketPath,
      timeoutMs: 5000,
      onFirstResponse: async () => {
        hooks += 1
      }
    })
    await client.get('/engine/status')
    await client.get('/engine/status')
    // Once, however many requests follow it.
    expect(hooks).toBe(1)
  })
})

/**
 * The 503 arm.
 *
 * `shutdown()` sets `shuttingDown` before anything else and keeps the
 * socket bound through the drain, the logouts and `context.close()`, so for
 * that whole window the engine answers `503 ENGINE_SHUTTING_DOWN`. The
 * client has to wait it out rather than spawn a replacement that cannot
 * claim the profile, and has to stop waiting the moment the socket goes or
 * a new engine answers. The offline suites drive the cold-start arm on every
 * invocation and never this one, because nothing there races a stop against
 * a command.
 */
describe('ApiClient against an engine that is shutting down', () => {
  const shuttingDown = JSON.stringify({
    error: {
      code: 'ENGINE_SHUTTING_DOWN',
      message: 'The engine is shutting down',
      status: 503
    }
  })

  it('waits for the socket, then spawns once', async () => {
    const socketPath = tempSocket()
    let answers = 0
    const server = http.createServer((req, res) => {
      accepted.push(req.socket)
      res.setHeader('Content-Type', 'application/json')
      // One 503, then the engine is "gone" as far as this client is
      // concerned: a fresh one answering on the same socket.
      if (answers++ === 0) {
        res.statusCode = 503
        res.end(shuttingDown)
        return
      }
      res.end(JSON.stringify({ ok: true }))
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socketPath, resolve))

    let spawns = 0
    const client = new ApiClient({
      socketPath,
      timeoutMs: 5000,
      onConnectFail: async () => {
        spawns += 1
      }
    })
    const started = Date.now()
    expect(await client.get('/engine/status')).toStrictEqual({ ok: true })
    // Well inside the wait: the plain answer is the loop's exit. Without it
    // the client would poll for the whole `SHUTDOWN_WAIT_MS` against an
    // engine that is ready immediately.
    expect(Date.now() - started).toBeLessThan(5000)
    expect(spawns).toBe(1)
  })

  it('takes the socket going away as the end of the wait', async () => {
    const socketPath = tempSocket()
    const server = http.createServer((req, res) => {
      accepted.push(req.socket)
      res.setHeader('Content-Type', 'application/json')
      res.statusCode = 503
      res.end(shuttingDown)
      // The engine finishes its teardown: it stops listening, drops the
      // connection and unlinks the socket, which is the ENOENT exit the
      // wait is really looking for. A Windows pipe goes with the server.
      setTimeout(() => {
        req.socket.destroy()
        server.close()
        if (process.platform !== 'win32') fs.rmSync(socketPath, { force: true })
      }, 10)
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socketPath, resolve))

    let spawns = 0
    const client = new ApiClient({
      socketPath,
      timeoutMs: 5000,
      onConnectFail: async () => {
        spawns += 1
      }
    })
    const started = Date.now()
    // The spawn is a no-op here, so the retry finds nothing listening.
    await expect(client.get('/engine/status')).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(5000)
    expect(spawns).toBe(1)
  })

  it('reports a wedged engine rather than spawning a doomed replacement', async () => {
    const socketPath = tempSocket()
    // 503 for ever: the drain never finishes. The client reports what it
    // finds instead of spawning a replacement that could not claim the
    // profile: `claimRunFile` would fail `wx` against the live run file, the
    // user would be told to run the `engine-stop` they just ran, and the
    // child would truncate the live engine's `engine-startup.log`.
    const server = http.createServer((req, res) => {
      accepted.push(req.socket)
      res.setHeader('Content-Type', 'application/json')
      res.statusCode = 503
      res.end(shuttingDown)
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socketPath, resolve))

    let spawns = 0
    const client = new ApiClient({
      socketPath,
      timeoutMs: 5000,
      shutdownWaitMs: 500,
      onConnectFail: async () => {
        spawns += 1
      }
    })
    await expect(client.get('/engine/status')).rejects.toThrow(
      /still shutting down/
    )
    expect(spawns).toBe(0)
  })
})

/**
 * The budget the client gives the engine, as the engine receives it.
 *
 * `requestBudget.test.ts` tables `requestBudgetFor`; this is the call site.
 * Sending the client's whole timeout instead would let a listing that runs
 * out of rates time answer `REQUEST_TIMEOUT` rather than its
 * `unpricedCount`, and nothing else would notice the header carrying the
 * whole timeout.
 */
describe('the request budget header', () => {
  it('sends the engine less than the client will wait', async () => {
    const socketPath = tempSocket()
    let header: string | string[] | undefined
    const server = http.createServer((req, res) => {
      accepted.push(req.socket)
      header = req.headers['x-edge-timeout-ms']
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: true }))
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(socketPath, resolve))
    await new ApiClient({ socketPath, timeoutMs: 15_000 }).get('/engine/status')
    expect(header).toBe('13500')
  })
})
