import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { describe, it } from 'node:test'

import type { ApiKeyPair } from '../../../src/util/apiKeyPair'
import { baselineCheck, hmacHeader } from './baseline'

const KEY: ApiKeyPair = {
  apiKey: 'test-harness-key',
  apiSecret: '00112233445566778899aabbccddeeff'
}
const LOGIN_URL = 'https://login.p01.example.com/'

function expectedHeader(
  key: ApiKeyPair,
  method: string,
  path: string,
  body: string
): string {
  const signature = createHmac('sha256', Buffer.from(key.apiSecret, 'hex'))
    .update(`${method}\n${path}\n${body}`)
    .digest('base64')
  return `HMAC ${key.apiKey} ${signature}`
}

interface Posted {
  url: string
  path: string
  body: any
  headers: Record<string, string>
}

function fakeLogin(
  reply: (path: string) => [number, string] = () => [
    200,
    '{"status_code":0,"results":{}}'
  ]
): {
  fetchFn: typeof fetch
  posted: Posted[]
} {
  const posted: Posted[] = []
  const fetchFn: typeof fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : input.toString()
    const path = new URL(url).pathname
    const text = init.body as string
    const headers = (init.headers ?? {}) as Record<string, string>
    assert.equal(init.method, 'POST')
    assert.equal(
      headers.authorization,
      expectedHeader(KEY, 'POST', path, text),
      `a valid HMAC on ${path}`
    )
    posted.push({ url, path, body: JSON.parse(text), headers })
    const [status, answer] = reply(path)
    return new Response(answer, { status })
  }
  return { fetchFn, posted }
}

describe('hmacHeader', () => {
  it('matches an independent HMAC-SHA256', () => {
    const body = '{"data":{"loginId":"x"}}'
    assert.equal(
      hmacHeader(KEY, 'POST', '/api/v2/login/create', body),
      expectedHeader(KEY, 'POST', '/api/v2/login/create', body)
    )
    assert.match(
      hmacHeader(KEY, 'POST', '/p', body),
      /^HMAC test-harness-key [A-Za-z0-9+/]+=*$/
    )
  })

  it('signs no body on a GET', () => {
    assert.equal(
      hmacHeader(KEY, 'GET', '/api/v2/x', 'ignored'),
      expectedHeader(KEY, 'GET', '/api/v2/x', '')
    )
  })
})

describe('baselineCheck', () => {
  it('creates then deletes one account, each signed', async () => {
    const { fetchFn, posted } = fakeLogin()
    let n = 0
    const random = (size: number): Buffer => Buffer.alloc(size, ++n)
    await baselineCheck({ loginUrl: LOGIN_URL, key: KEY, fetchFn, random })
    assert.deepEqual(
      posted.map(post => post.url),
      [
        'https://login.p01.example.com/api/v2/login/create',
        'https://login.p01.example.com/api/v2/login/delete'
      ]
    )
    const [create, remove] = posted
    assert.equal(create.headers['content-type'], 'application/json')
    const data = create.body.data
    assert.deepEqual(Object.keys(create.body), ['data'])
    assert.equal(data.appId, '')
    assert.equal(data.loginId, Buffer.alloc(32, 1).toString('base64'))
    assert.equal(data.loginAuth, Buffer.alloc(32, 2).toString('base64'))
    assert.deepEqual(data.loginAuthBox, {
      encryptionType: 0,
      iv_hex: Buffer.alloc(16, 3).toString('hex'),
      data_base64: Buffer.alloc(48, 4).toString('base64')
    })
    assert.deepEqual(remove.body, {
      loginId: data.loginId,
      loginAuth: data.loginAuth
    })
  })

  it('uses real randomness by default', async () => {
    const { fetchFn, posted } = fakeLogin()
    await baselineCheck({ loginUrl: LOGIN_URL, key: KEY, fetchFn })
    assert.equal(Buffer.from(posted[0].body.data.loginId, 'base64').length, 32)
    assert.equal(posted[1].body.loginId, posted[0].body.data.loginId)
  })

  it('throws on a non-zero status_code, naming the path', async () => {
    const { fetchFn, posted } = fakeLogin(() => [
      200,
      '{"status_code":3,"message":"Not authorized"}'
    ])
    await assert.rejects(
      baselineCheck({ loginUrl: LOGIN_URL, key: KEY, fetchFn }),
      {
        message: '/api/v2/login/create answered status 3: Not authorized'
      }
    )
    assert.equal(posted.length, 1)
    const { fetchFn: noMessage } = fakeLogin(path =>
      path.endsWith('delete')
        ? [200, '{"status_code":1}']
        : [200, '{"status_code":0}']
    )
    await assert.rejects(
      baselineCheck({ loginUrl: LOGIN_URL, key: KEY, fetchFn: noMessage }),
      {
        message: '/api/v2/login/delete answered status 1: '
      }
    )
  })

  it('throws on a reply that is not JSON', async () => {
    const { fetchFn } = fakeLogin(() => [502, '<html>bad gateway</html>'])
    await assert.rejects(
      baselineCheck({ loginUrl: LOGIN_URL, key: KEY, fetchFn }),
      {
        message: '/api/v2/login/create answered 502 with no JSON'
      }
    )
  })
})
