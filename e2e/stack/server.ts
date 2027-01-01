import { execFile, type ExecFileException } from 'node:child_process'
import { timingSafeEqual } from 'node:crypto'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'

import { captureWorld } from './capture.ts'
import { loadStackConfig } from './config.ts'
import { makeCouchClient } from './couch.ts'
import { setIpValidation } from './ipValidation.ts'
import { makeRedisClient } from './redis.ts'
import {
  type ControlDeps,
  couchFind,
  couchPutDocs,
  couchRemoveDocs,
  createApiKey,
  deleteApiKey,
  health,
  notifyPush,
  type Reply,
  restoreWorld,
  seedCoinrank,
  serverLog,
  setCaptcha,
  setCoinrank,
  setFixedRates,
  UnitsNotReady
} from './routes.ts'

/** A restore may carry a whole world inline. */
export const MAX_BODY_BYTES = 16 * 1024 * 1024

class BodyError extends Error {}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY_BYTES) throw new BodyError('body too large')
    chunks.push(chunk as Buffer)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new BodyError('body is not JSON')
  }
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** Compares the bearer token in constant time. */
export function hasToken(header: string | undefined, token: string): boolean {
  const match = /^Bearer (.+)$/.exec(header ?? '')
  if (match == null) return false
  const given = Buffer.from(match[1])
  const expected = Buffer.from(token)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** Routes one request to its handler. Exported for the tests. */
export async function route(
  deps: ControlDeps,
  method: string,
  url: URL,
  readBody: () => Promise<unknown>
): Promise<Reply> {
  const { pathname, searchParams } = url
  if (method === 'GET' && pathname === '/health') return await health(deps)
  if (method === 'POST' && pathname === '/world/restore') {
    return await restoreWorld(deps, await readBody())
  }
  if (method === 'POST' && pathname === '/world/capture') {
    return await captureWorld(deps, await readBody())
  }
  if (method === 'POST' && pathname === '/couch/find') {
    return await couchFind(deps, await readBody())
  }
  if (method === 'POST' && pathname === '/couch/docs') {
    return await couchPutDocs(deps, await readBody())
  }
  if (method === 'POST' && pathname === '/couch/remove') {
    return await couchRemoveDocs(deps, await readBody())
  }
  if (method === 'POST' && pathname === '/rates/fixed') {
    return await setFixedRates(deps, await readBody())
  }
  if (method === 'POST' && pathname === '/rates/coinrank') {
    return await setCoinrank(deps, await readBody())
  }
  if (method === 'POST' && pathname === '/push/notify') {
    return await notifyPush(deps, await readBody())
  }
  if (method === 'POST' && pathname === '/login/api-keys') {
    return await createApiKey(deps, await readBody())
  }
  if (method === 'POST' && pathname === '/login/captcha') {
    return await setCaptcha(deps, await readBody())
  }
  if (method === 'POST' && pathname === '/login/ipValidation') {
    return await setIpValidation(deps, await readBody())
  }
  const keyMatch = /^\/login\/api-keys\/([^/]+)$/.exec(pathname)
  if (method === 'DELETE' && keyMatch != null) {
    let apiKey: string
    try {
      apiKey = decodeURIComponent(keyMatch[1])
    } catch {
      return { status: 400, body: { error: 'bad apiKey escape' } }
    }
    return await deleteApiKey(
      deps,
      apiKey,
      searchParams.get('appId') ?? undefined
    )
  }
  if (method === 'GET' && pathname === '/server-log') {
    return serverLog(deps, searchParams.get('unit'), searchParams.get('since'))
  }
  return { status: 404, body: { error: `No route ${method} ${pathname}` } }
}

export function makeControlServer(deps: ControlDeps): Server {
  return createServer((request: IncomingMessage, response: ServerResponse) => {
    const send = (reply: Reply): void => {
      response.writeHead(reply.status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(reply.body) + '\n')
    }
    if (!hasToken(request.headers.authorization, deps.config.token)) {
      send({ status: 401, body: { error: 'unauthorized' } })
      return
    }
    const url = new URL(request.url ?? '/', 'http://control')
    route(
      deps,
      request.method ?? 'GET',
      url,
      async () => await readJson(request)
    )
      .then(send)
      .catch((error: unknown) => {
        const status =
          error instanceof BodyError
            ? 400
            : error instanceof UnitsNotReady
            ? 503
            : 500
        send({ status, body: { error: messageOf(error) } })
      })
  })
}

/** Asks systemd for a unit's state; `is-active` exits non-zero for any state but active. */
export async function systemdUnitState(unit: string): Promise<string> {
  return await new Promise(resolve => {
    execFile('systemctl', ['is-active', unit], (_error, stdout) => {
      const state = String(stdout).trim()
      resolve(state === '' ? 'unknown' : state)
    })
  })
}

/**
 * Says why a `systemctl` call failed: its exit code (or the signal or spawn
 * error that ended it), and what it wrote to stderr. A caller of a route
 * reads this, so it holds nothing else of the process.
 */
export function systemctlFailure(
  args: string[],
  error: ExecFileException,
  stderr: string
): Error {
  const { code, message, signal } = error
  const how =
    typeof code === 'number' ? `exit ${code}` : code ?? signal ?? 'no exit code'
  const said = stderr.trim()
  return new Error(
    `systemctl ${args.join(' ')} failed (${how}): ${
      said === '' ? message.trim() : said
    }`
  )
}

/** Runs `systemctl`; the control server runs as root on the stack. */
async function systemctl(...args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFile('systemctl', args, (error, _stdout, stderr) => {
      if (error != null) reject(systemctlFailure(args, error, stderr))
      else resolve()
    })
  })
}

/**
 * Restarts a unit, however often it was just restarted. systemd refuses a
 * unit's sixth start within ten seconds and leaves it down as `failed`;
 * `reset-failed` sets that count back to zero.
 */
export async function systemdRestart(
  unit: string,
  run: (...args: string[]) => Promise<void> = systemctl
): Promise<void> {
  // It fails for a unit systemd has not loaded, which has no count. So it
  // matters only when the restart fails too:
  let uncleared: unknown
  await run('reset-failed', unit).catch((error: unknown) => {
    uncleared = error
  })
  try {
    await run('restart', unit)
  } catch (error: unknown) {
    if (uncleared == null) throw error
    throw new Error(`${messageOf(error)}; before it, ${messageOf(uncleared)}`)
  }
}

/** Whether anything answers HTTP on a local port, whatever its status. */
export async function httpProbe(port: number): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, 2000)
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      signal: controller.signal
    })
    await response.arrayBuffer()
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** `node e2e/stack/server.js --config <file>` */
export function main(argv: string[]): Server {
  const at = argv.indexOf('--config')
  if (at < 0 || argv[at + 1] == null) {
    throw new Error('Usage: node e2e/stack/server.js --config <file>')
  }
  const config = loadStackConfig(argv[at + 1])
  const redisUrl = config.rates?.coinrank?.redisUrl
  const deps: ControlDeps = {
    config,
    couch: makeCouchClient(config.couchUrl),
    unitState: systemdUnitState,
    restartUnit: systemdRestart,
    probe: httpProbe,
    ...(redisUrl == null ? {} : { redis: makeRedisClient(redisUrl) })
  }
  const server = makeControlServer(deps)
  server.listen(config.port, '127.0.0.1', () => {
    console.log(`e2e control server on 127.0.0.1:${config.port}`)
  })
  seedCoinrank(deps).then(
    seeded => {
      if (seeded) console.log("coinrank: the stack's own written to redis")
    },
    (error: unknown) => {
      console.error(`coinrank: not written: ${messageOf(error)}`)
    }
  )
  return server
}
