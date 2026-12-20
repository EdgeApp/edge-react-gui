// The baseline check `stack up` ends with: the stack's own harness key creates
// an account through the stack's login server and deletes it again. It is raw
// HTTP, signed the way edge-core-js signs, so the runner needs no core.

import { createHmac, randomBytes } from 'node:crypto'

export interface ApiKeyPair {
  apiKey: string
  /** Lowercase hex. */
  apiSecret: string
}

/** The login server's HMAC header for one request. */
export function hmacHeader(
  key: ApiKeyPair,
  method: string,
  path: string,
  bodyText: string
): string {
  const text = `${method}\n${path}\n${method === 'GET' ? '' : bodyText}`
  const signature = createHmac('sha256', Buffer.from(key.apiSecret, 'hex'))
    .update(text, 'utf8')
    .digest('base64')
  return `HMAC ${key.apiKey} ${signature}`
}

async function post(
  fetchFn: typeof fetch,
  loginUrl: string,
  key: ApiKeyPair,
  path: string,
  body: object
): Promise<any> {
  const bodyText = JSON.stringify(body)
  const response = await fetchFn(`${loginUrl.replace(/\/$/, '')}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: hmacHeader(key, 'POST', path, bodyText)
    },
    body: bodyText
  })
  const text = await response.text()
  let reply: any
  try {
    reply = JSON.parse(text)
  } catch (error) {
    throw new Error(`${path} answered ${response.status} with no JSON`)
  }
  if (reply.status_code !== 0) {
    throw new Error(
      `${path} answered status ${String(reply.status_code)}: ${String(
        reply.message ?? ''
      )}`
    )
  }
  return reply.results
}

/** Creates a throwaway account and deletes it, through the login server. */
export async function baselineCheck(options: {
  loginUrl: string
  key: ApiKeyPair
  fetchFn?: typeof fetch
  random?: (size: number) => Buffer
}): Promise<void> {
  const { loginUrl, key, fetchFn = fetch, random = randomBytes } = options
  const loginId = random(32).toString('base64')
  const loginAuth = random(32).toString('base64')
  const box = {
    encryptionType: 0,
    iv_hex: random(16).toString('hex'),
    data_base64: random(48).toString('base64')
  }
  await post(fetchFn, loginUrl, key, '/api/v2/login/create', {
    data: { appId: '', loginId, loginAuth, loginAuthBox: box }
  })
  await post(fetchFn, loginUrl, key, '/api/v2/login/delete', {
    loginId,
    loginAuth
  })
}
