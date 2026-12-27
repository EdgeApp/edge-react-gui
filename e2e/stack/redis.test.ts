/**
 * @jest-environment node
 */
import {
  type AddressInfo,
  createServer,
  type Server,
  type Socket
} from 'node:net'

import { afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals'

import { encodeCommand, makeRedisClient, parseReply, RedisError } from './redis'

// The fake Redis splits its replies with a real timer:
beforeAll(() => {
  jest.useRealTimers()
})

let server: Server | undefined
const sockets = new Set<Socket>()

afterEach(async () => {
  for (const socket of sockets) socket.destroy()
  sockets.clear()
  if (server != null) await new Promise(resolve => server?.close(resolve))
  server = undefined
})

/**
 * A tiny Redis: answers each command with `answer(args)`, the RESP text to
 * send back, and records every command it read. Replies are split in two
 * writes, to prove the client reads a reply across chunks.
 */
async function fakeRedis(
  answer: (args: string[]) => string
): Promise<{ url: string; seen: string[][] }> {
  const seen: string[][] = []
  server = createServer(socket => {
    sockets.add(socket)
    let buffer = Buffer.alloc(0)
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk])
      let replies = ''
      for (;;) {
        const parsed = parseReply(buffer)
        if (parsed == null) break
        buffer = buffer.subarray(parsed.end)
        const args = parsed.value as string[]
        seen.push(args)
        replies += answer(args)
      }
      if (replies === '') return
      const half = Math.floor(replies.length / 2)
      socket.write(replies.slice(0, half))
      setTimeout(() => socket.write(replies.slice(half)), 5)
    })
  })
  await new Promise<void>(resolve => server?.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { url: `redis://127.0.0.1:${port}`, seen }
}

describe('RESP', () => {
  it('encodes commands as arrays of bulk strings', () => {
    expect(encodeCommand(['SET', 'k', 'vé']).toString('utf8')).toBe(
      '*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$3\r\nvé\r\n'
    )
  })

  it('parses every reply type, and waits for a whole reply', () => {
    const parse = (text: string): unknown =>
      parseReply(Buffer.from(text))?.value
    expect(parse('+OK\r\n')).toBe('OK')
    expect(parse(':3\r\n')).toBe(3)
    expect(parse('$-1\r\n')).toBe(null)
    expect(parse('*-1\r\n')).toBe(null)
    expect(parse('$2\r\nhi\r\n')).toBe('hi')
    expect(parse('*2\r\n$1\r\n0\r\n*1\r\n$1\r\na\r\n')).toEqual(['0', ['a']])
    expect(parse('-ERR no\r\n')).toEqual(new RedisError('ERR no'))
    expect(parse('*1\r\n-ERR inner\r\n')).toEqual(new RedisError('ERR inner'))
    expect(parse('?x\r\n')).toEqual(new RedisError('unknown reply type ?'))
    expect(parseReply(Buffer.from('$5\r\nhi'))).toBeUndefined()
    expect(parseReply(Buffer.from('*2\r\n:1\r\n'))).toBeUndefined()
    expect(parseReply(Buffer.from('+O'))).toBeUndefined()
  })
})

describe('makeRedisClient', () => {
  it('sets, deletes and scans through every cursor', async () => {
    const { url, seen } = await fakeRedis(args => {
      if (args[0] === 'SET') return '+OK\r\n'
      if (args[0] === 'DEL') return `:${args.length - 1}\r\n`
      if (args[0] === 'SCAN' && args[1] === '0')
        return '*2\r\n$1\r\n7\r\n*2\r\n$1\r\nb\r\n$1\r\na\r\n'
      return '*2\r\n$1\r\n0\r\n*1\r\n$1\r\nb\r\n'
    })
    const redis = makeRedisClient(url)
    await redis.set('k', 'v')
    expect(await redis.del(['a', 'b'])).toBe(2)
    expect(await redis.del([])).toBe(0)
    expect(await redis.scan('coinrank_*')).toEqual(['a', 'b'])
    expect(seen).toEqual([
      ['SET', 'k', 'v'],
      ['DEL', 'a', 'b'],
      ['SCAN', '0', 'MATCH', 'coinrank_*', 'COUNT', '100'],
      ['SCAN', '7', 'MATCH', 'coinrank_*', 'COUNT', '100']
    ])
  })

  it('authenticates and selects a database before each command', async () => {
    const { url, seen } = await fakeRedis(() => '+OK\r\n')
    const redis = makeRedisClient(url.replace('//', '//:p%40ss@') + '/2')
    await redis.set('k', 'v')
    expect(seen).toEqual([
      ['AUTH', 'p@ss'],
      ['SELECT', '2'],
      ['SET', 'k', 'v']
    ])
  })

  it('rejects an error reply naming the command, a refused connection and a silent server', async () => {
    const { url } = await fakeRedis(() => '-ERR wrong\r\n')
    await expect(makeRedisClient(url).set('k', 'v')).rejects.toThrow(
      'SET: ERR wrong'
    )
    const port = Number(new URL(url).port)
    sockets.forEach(socket => socket.destroy())
    await new Promise(resolve => server?.close(resolve))
    server = undefined
    await expect(
      makeRedisClient(`redis://127.0.0.1:${port}`).set('k', 'v')
    ).rejects.toThrow()

    server = createServer(socket => {
      sockets.add(socket)
    })
    await new Promise<void>(resolve => server?.listen(0, '127.0.0.1', resolve))
    const silent = (server.address() as AddressInfo).port
    await expect(
      makeRedisClient(`redis://127.0.0.1:${silent}`, 50).set('k', 'v')
    ).rejects.toThrow(`redis at 127.0.0.1:${silent} did not answer`)
  })

  it('takes only redis urls, with the default host, port and database', () => {
    expect(() => makeRedisClient('http://x')).toThrow(
      'redis url must start with redis://'
    )
    expect(makeRedisClient('redis://')).toBeDefined()
  })
})
