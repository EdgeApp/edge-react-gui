import { connect } from 'node:net'

/**
 * The few Redis commands the control server sends, over RESP with no
 * dependency: one connection per call, closed once its replies are read.
 */
export interface RedisClient {
  set: (key: string, value: string) => Promise<void>
  /** Deletes keys; answers how many were there. */
  del: (keys: string[]) => Promise<number>
  /** Every key matching a glob pattern (SCAN, never KEYS). */
  scan: (pattern: string) => Promise<string[]>
}

export type RespValue = string | number | null | RespValue[]

export class RedisError extends Error {}

/** Encodes one command as a RESP array of bulk strings. */
export function encodeCommand(args: string[]): Buffer {
  const parts = [`*${args.length}\r\n`]
  for (const arg of args) {
    parts.push(`$${Buffer.byteLength(arg)}\r\n${arg}\r\n`)
  }
  return Buffer.from(parts.join(''), 'utf8')
}

/**
 * Parses one RESP reply from the start of `buffer`. Answers it and the
 * bytes it took, or undefined while the reply is still incomplete.
 */
export function parseReply(
  buffer: Buffer,
  start = 0
): { value: RespValue | RedisError; end: number } | undefined {
  const lineEnd = buffer.indexOf('\r\n', start)
  if (lineEnd < 0) return
  const type = String.fromCharCode(buffer[start])
  const line = buffer.toString('utf8', start + 1, lineEnd)
  const next = lineEnd + 2
  switch (type) {
    case '+':
      return { value: line, end: next }
    case '-':
      return { value: new RedisError(line), end: next }
    case ':':
      return { value: Number(line), end: next }
    case '$': {
      const length = Number(line)
      if (length < 0) return { value: null, end: next }
      if (buffer.length < next + length + 2) return
      return {
        value: buffer.toString('utf8', next, next + length),
        end: next + length + 2
      }
    }
    case '*': {
      const count = Number(line)
      if (count < 0) return { value: null, end: next }
      const items: RespValue[] = []
      let at = next
      for (let i = 0; i < count; i++) {
        const item = parseReply(buffer, at)
        if (item == null) return
        if (item.value instanceof RedisError)
          return { value: item.value, end: item.end }
        items.push(item.value)
        at = item.end
      }
      return { value: items, end: at }
    }
    default:
      return { value: new RedisError(`unknown reply type ${type}`), end: next }
  }
}

/**
 * Sends commands on one connection and answers their replies in order;
 * a Redis error reply rejects, naming the command.
 */
async function send(
  host: string,
  port: number,
  commands: string[][],
  timeoutMs: number
): Promise<RespValue[]> {
  return await new Promise((resolve, reject) => {
    const socket = connect({ host, port })
    let buffer = Buffer.alloc(0)
    const replies: RespValue[] = []
    const fail = (error: Error): void => {
      socket.destroy()
      reject(error)
    }
    socket.setTimeout(timeoutMs, () => {
      fail(new RedisError(`redis at ${host}:${port} did not answer`))
    })
    socket.on('error', fail)
    socket.on('connect', () => {
      socket.write(Buffer.concat(commands.map(encodeCommand)))
    })
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      while (replies.length < commands.length) {
        const reply = parseReply(buffer)
        if (reply == null) return
        buffer = buffer.subarray(reply.end)
        if (reply.value instanceof RedisError) {
          fail(
            new RedisError(
              `${commands[replies.length][0]}: ${reply.value.message}`
            )
          )
          return
        }
        replies.push(reply.value)
      }
      socket.end()
      resolve(replies)
    })
  })
}

/** A client for `redis://[:password@]host[:port][/db]`. */
export function makeRedisClient(url: string, timeoutMs = 5000): RedisClient {
  const parsed = new URL(url)
  if (parsed.protocol !== 'redis:') {
    throw new TypeError('redis url must start with redis://')
  }
  const host = parsed.hostname === '' ? '127.0.0.1' : parsed.hostname
  const port = parsed.port === '' ? 6379 : Number(parsed.port)
  const db = parsed.pathname.replace(/^\//, '')
  const preamble: string[][] = []
  if (parsed.password !== '') {
    preamble.push(['AUTH', decodeURIComponent(parsed.password)])
  }
  if (db !== '' && db !== '0') preamble.push(['SELECT', db])

  const call = async (commands: string[][]): Promise<RespValue[]> =>
    (await send(host, port, [...preamble, ...commands], timeoutMs)).slice(
      preamble.length
    )

  return {
    set: async (key, value) => {
      await call([['SET', key, value]])
    },
    del: async keys => {
      if (keys.length === 0) return 0
      const [count] = await call([['DEL', ...keys]])
      return Number(count)
    },
    scan: async pattern => {
      const keys = new Set<string>()
      let cursor = '0'
      do {
        const [reply] = await call([
          ['SCAN', cursor, 'MATCH', pattern, 'COUNT', '100']
        ])
        const [nextCursor, found] = reply as [string, string[]]
        cursor = nextCursor
        for (const key of found) keys.add(key)
      } while (cursor !== '0')
      return [...keys].sort()
    }
  }
}
