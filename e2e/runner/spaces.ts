// A Space (the testing bucket, the Edge dev Space) over the S3 protocol. Its
// key, bucket and region come from the testing secrets' Mason project
// (testingSecrets.ts); this client names none of them.

import { createHash, createHmac } from 'node:crypto'

import { HarnessFault } from './errors'

export interface SpaceKey {
  accessKey: string
  secretKey: string
}

const sha256 = (data: string | Buffer): string =>
  createHash('sha256').update(data).digest('hex')
const hmac = (key: string | Buffer, text: string): Buffer =>
  createHmac('sha256', key).update(text).digest()

const encodePath = (path: string): string =>
  path.split('/').map(encodeURIComponent).join('/')

const ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  quot: '"'
}

/** The texts of an XML answer's elements of one name, entities read. */
const elementsOf = (xml: string, name: string): string[] =>
  [...xml.matchAll(new RegExp(`<${name}>([^<]+)</${name}>`, 'g'))].map(
    ([, text]) =>
      text.replace(
        /&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi,
        (whole, hex?: string, decimal?: string, entity?: string) => {
          if (hex != null) return String.fromCodePoint(parseInt(hex, 16))
          if (decimal != null) return String.fromCodePoint(Number(decimal))
          return ENTITIES[entity ?? ''] ?? whole
        }
      )
  )

/** An AWS Signature Version 4 header set for one request. */
export function signRequest(options: {
  method: string
  url: URL
  body?: string | Buffer
  key: SpaceKey
  region: string
  now?: Date
  headers?: Record<string, string>
}): Record<string, string> {
  const {
    method,
    url,
    body = '',
    key,
    region,
    now = new Date(),
    headers = {}
  } = options
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
  const day = stamp.slice(0, 8)
  const payload = sha256(body)
  const signed: Record<string, string> = {
    host: url.host,
    'x-amz-content-sha256': payload,
    'x-amz-date': stamp,
    ...headers
  }
  const names = Object.keys(signed).sort()
  const query = [...url.searchParams.entries()]
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .sort()
    .join('&')
  const canonical = [
    method,
    url.pathname,
    query,
    names.map(name => `${name}:${signed[name]}\n`).join(''),
    names.join(';'),
    payload
  ].join('\n')
  const scope = `${day}/${region}/s3/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonical)].join(
    '\n'
  )
  const signingKey = ['s3', 'aws4_request'].reduce<Buffer>(
    (k, part) => hmac(k, part),
    hmac(hmac(`AWS4${key.secretKey}`, day), region)
  )
  const signature = createHmac('sha256', signingKey)
    .update(toSign)
    .digest('hex')
  const { host, ...sent } = signed
  return {
    ...sent,
    Authorization: `AWS4-HMAC-SHA256 Credential=${
      key.accessKey
    }/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
  }
}

export interface SpacesClient {
  /** True when the bucket exists (asked unsigned: a missing bucket answers 404 to anyone). */
  bucketExists: (bucket: string) => Promise<boolean>
  createBucket: (key: SpaceKey, bucket: string) => Promise<void>
  /** An object's bytes, or undefined when it is missing. */
  getObject: (
    key: SpaceKey,
    bucket: string,
    object: string
  ) => Promise<Buffer | undefined>
  /** Writes an object, private unless `acl` says otherwise. */
  putObject: (
    key: SpaceKey,
    bucket: string,
    object: string,
    body: string | Buffer,
    contentType?: string,
    options?: { acl?: 'private' | 'public-read' }
  ) => Promise<void>
  /** A signed HEAD: true for 200, false for 404; anything else throws. */
  objectExists: (
    key: SpaceKey,
    bucket: string,
    object: string
  ) => Promise<boolean>
  deleteObject: (key: SpaceKey, bucket: string, object: string) => Promise<void>
  /** Every object name under a prefix, however many pages they take. */
  listObjects: (
    key: SpaceKey,
    bucket: string,
    prefix: string
  ) => Promise<string[]>
}

/** Answers an S3 client for one Spaces endpoint. */
export function spacesClient(options: {
  endpoint: string
  region: string
  fetchFn?: typeof fetch
  /** Read attempts on a dropped connection or a 5xx. */
  readTries?: number
  /** The pause before the first retry of a read; it doubles after each. */
  retryMs?: number
}): SpacesClient {
  const {
    endpoint,
    region,
    fetchFn = fetch,
    readTries = 4,
    retryMs = 2000
  } = options
  const call = async (
    key: SpaceKey | undefined,
    method: string,
    path: string,
    extra: {
      query?: string
      body?: string | Buffer
      headers?: Record<string, string>
    } = {}
  ): Promise<{ status: number; body: Buffer }> => {
    const { query = '', body = '', headers = {} } = extra
    const url = new URL(`${endpoint}/${encodePath(path)}${query}`)
    const sent =
      key == null
        ? headers
        : signRequest({ method, url, body, key, region, headers })
    // Reads are retried through a dropped connection or a 5xx; a write is
    // tried once. Spaces failing is the infrastructure's fault, not the
    // test's: a harness error, naming the call.
    const tries = method === 'GET' || method === 'HEAD' ? readTries : 1
    let last = ''
    for (let i = 0; i < tries; ++i) {
      if (i > 0)
        await new Promise(resolve =>
          setTimeout(resolve, retryMs * 2 ** (i - 1))
        )
      let response: Response
      try {
        response = await fetchFn(url, {
          method,
          // Signed again each try: the signature carries the time.
          headers:
            i === 0 || key == null
              ? sent
              : signRequest({ method, url, body, key, region, headers }),
          body: body === '' || body.length === 0 ? undefined : body
        })
      } catch (error) {
        last = (error as Error).message
        continue
      }
      if (response.status >= 500) {
        last = `answered ${response.status}`
        await response.arrayBuffer()
        continue
      }
      return {
        status: response.status,
        body: Buffer.from(await response.arrayBuffer())
      }
    }
    throw new HarnessFault(
      `Spaces ${method} ${url.host}${url.pathname} failed: ${last}`
    )
  }
  const need = (answer: { status: number }, what: string): void => {
    if (answer.status >= 300)
      throw new Error(`${what} answered ${answer.status}`)
  }
  return {
    bucketExists: async bucket =>
      (await call(undefined, 'HEAD', bucket)).status !== 404,
    createBucket: async (key, bucket) => {
      need(await call(key, 'PUT', bucket), `creating the bucket ${bucket}`)
    },
    getObject: async (key, bucket, object) => {
      const answer = await call(key, 'GET', `${bucket}/${object}`)
      if (answer.status === 404) return undefined
      need(answer, `reading ${object}`)
      return answer.body
    },
    putObject: async (
      key,
      bucket,
      object,
      body,
      contentType = 'application/octet-stream',
      options = {}
    ) => {
      need(
        await call(key, 'PUT', `${bucket}/${object}`, {
          body,
          headers: {
            'content-type': contentType,
            'x-amz-acl': options.acl ?? 'private'
          }
        }),
        `writing ${object}`
      )
    },
    objectExists: async (key, bucket, object) => {
      const answer = await call(key, 'HEAD', `${bucket}/${object}`)
      if (answer.status === 404) return false
      if (answer.status === 200) return true
      throw new Error(`checking ${object} answered ${answer.status}`)
    },
    deleteObject: async (key, bucket, object) => {
      const answer = await call(key, 'DELETE', `${bucket}/${object}`)
      if (answer.status !== 404) need(answer, `deleting ${object}`)
    },
    listObjects: async (key, bucket, prefix) => {
      const names: string[] = []
      let token: string | undefined
      for (;;) {
        const next: string =
          token == null
            ? ''
            : `&continuation-token=${encodeURIComponent(token)}`
        const answer = await call(key, 'GET', bucket, {
          query: `?list-type=2&prefix=${encodeURIComponent(prefix)}${next}`
        })
        need(answer, `listing ${bucket}/${prefix}`)
        const page = answer.body.toString('utf8')
        names.push(...elementsOf(page, 'Key'))
        const [truncated] = elementsOf(page, 'IsTruncated')
        if (truncated === 'false') return names
        // Never a short list, which would pass for a whole one:
        const [following] = elementsOf(page, 'NextContinuationToken')
        if (truncated !== 'true' || following == null || following === token) {
          throw new HarnessFault(
            `listing ${bucket}/${prefix} ended before the list was whole`
          )
        }
        token = following
      }
    }
  }
}
