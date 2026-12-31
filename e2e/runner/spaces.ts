// A Space (the testing bucket, the Edge dev Space, the escrow's) over the S3
// protocol. Its key, bucket and region come from the testing secrets' Mason
// project (testingSecrets.ts); this client names none of them. `escrow setup`
// alone reads and writes a bucket's lifecycle rules, with a key from its
// caller's environment.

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

/**
 * A text with each character percent-encoded that Signature Version 4 wants
 * so, which is all but letters, digits and `-_.~`. `encodeURIComponent` leaves
 * five more, and a path that has one of them gets another signature there.
 */
export const encodeStrictly = (text: string): string =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  )

const encodePath = (path: string): string =>
  path.split('/').map(encodeStrictly).join('/')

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
    .map(([k, v]) => `${encodeStrictly(k)}=${encodeStrictly(v)}`)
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

/** A Space that answered, and not with what was asked for. */
export class SpaceRefusal extends Error {
  constructor(what: string, readonly status: number) {
    super(`${what} answered ${status}`)
  }
}

/** One of a bucket's lifecycle rules, as far as this client knows them. */
export interface LifecycleRule {
  prefix: string
  /** After how many days an object under the prefix is deleted. */
  days: number
}

/** A rule's parts that this client writes, and so can read. */
const RULE = new RegExp(
  [
    '^(?:<ID>[^<]*</ID>)?',
    '(?:<Filter><Prefix>([^<]*)</Prefix></Filter>|<Prefix>([^<]*)</Prefix>)',
    '<Status>Enabled</Status>',
    '<Expiration><Days>(\\d+)</Days></Expiration>$'
  ].join('')
)

/** Reads the rules, each `undefined` that is of any other form. */
function lifecycleRulesOf(xml: string): Array<LifecycleRule | undefined> {
  const rules = xml.replace(/>\s+</g, '><').split('<Rule>').slice(1)
  return rules.map(text => {
    // The parts can come in any order:
    const parts = text.split('</Rule>')[0]
    const sorted = ['ID', 'Filter', 'Prefix', 'Status', 'Expiration']
      .map(name => {
        const [part = ''] =
          new RegExp(`(?<!<Filter>)<${name}>.*?</${name}>`).exec(parts) ?? []
        return part
      })
      .join('')
    const match = RULE.exec(sorted)
    if (match == null || sorted.length !== parts.length) return undefined
    const [, filtered, bare, days] = match
    return { prefix: filtered ?? bare, days: Number(days) }
  })
}

export interface PutOptions {
  acl?: 'private' | 'public-read'
  /**
   * Tries again through a dropped connection or a 5xx, as a read does: for an
   * object that only its writer knows, and reads back.
   */
  retries?: boolean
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
    options?: PutOptions
  ) => Promise<void>
  /** A signed HEAD: true for 200, false for 404; anything else throws. */
  objectExists: (
    key: SpaceKey,
    bucket: string,
    object: string
  ) => Promise<boolean>
  /** Deletes an object, or finds it gone. With `retries` as `PutOptions` has it. */
  deleteObject: (
    key: SpaceKey,
    bucket: string,
    object: string,
    options?: Pick<PutOptions, 'retries'>
  ) => Promise<void>
  /** Every object name under a prefix, however many pages they take. */
  listObjects: (
    key: SpaceKey,
    bucket: string,
    prefix: string
  ) => Promise<string[]>
  /**
   * The bucket's lifecycle rules, none when it has none. One that is more or
   * other than a `LifecycleRule` is `undefined`.
   */
  getLifecycle: (
    key: SpaceKey,
    bucket: string
  ) => Promise<Array<LifecycleRule | undefined>>
  /** Writes the bucket's one rule, in place of all that it has. */
  setLifecycle: (
    key: SpaceKey,
    bucket: string,
    rule: LifecycleRule
  ) => Promise<void>
}

/** Answers an S3 client for one Spaces endpoint. */
export function spacesClient(options: {
  endpoint: string
  region: string
  fetchFn?: typeof fetch
  /**
   * Attempts of a read, and of a write or a delete with `retries`, on a dropped
   * connection or a 5xx.
   */
  readTries?: number
  /** The pause before the first retry; it doubles after each. */
  retryMs?: number
  /**
   * How long one try may take, its answer included. One that is cut off is as
   * one on a dropped connection: what it wrote may be there. With none, a large
   * file has all the time that it needs.
   */
  limitMs?: number
}): SpacesClient {
  const {
    endpoint,
    region,
    limitMs,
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
      retries?: boolean
    } = {}
  ): Promise<{ status: number; body: Buffer }> => {
    const { query = '', body = '', headers = {} } = extra
    const url = new URL(`${endpoint}/${encodePath(path)}${query}`)
    const sent =
      key == null
        ? headers
        : signRequest({ method, url, body, key, region, headers })
    // Reads are retried through a dropped connection or a 5xx; a write is
    // tried once, unless its caller says otherwise. Spaces failing is the
    // infrastructure's fault, not the test's: a harness error, naming the call.
    const { retries = method === 'GET' || method === 'HEAD' } = extra
    const tries = retries ? readTries : 1
    let last = ''
    for (let i = 0; i < tries; ++i) {
      if (i > 0)
        await new Promise(resolve =>
          setTimeout(resolve, retryMs * 2 ** (i - 1))
        )
      let response: Response
      let answer: Buffer
      try {
        response = await fetchFn(url, {
          method,
          signal: limitMs == null ? undefined : AbortSignal.timeout(limitMs),
          // Signed again each try: the signature carries the time.
          headers:
            i === 0 || key == null
              ? sent
              : signRequest({ method, url, body, key, region, headers }),
          body: body === '' || body.length === 0 ? undefined : body
        })
        answer = Buffer.from(await response.arrayBuffer())
      } catch (error) {
        last = (error as Error).message
        continue
      }
      if (response.status >= 500) {
        last = `answered ${response.status}`
        continue
      }
      return { status: response.status, body: answer }
    }
    throw new HarnessFault(
      `Spaces ${method} ${url.host}${url.pathname} failed: ${last}`
    )
  }
  const need = (answer: { status: number }, what: string): void => {
    if (answer.status >= 300) throw new SpaceRefusal(what, answer.status)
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
          retries: options.retries,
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
    deleteObject: async (key, bucket, object, { retries } = {}) => {
      const answer = await call(key, 'DELETE', `${bucket}/${object}`, {
        retries
      })
      if (answer.status !== 404) need(answer, `deleting ${object}`)
    },
    listObjects: async (key, bucket, prefix) => {
      const names: string[] = []
      let token: string | undefined
      for (;;) {
        const next: string =
          token == null ? '' : `&continuation-token=${encodeStrictly(token)}`
        const answer = await call(key, 'GET', bucket, {
          query: `?list-type=2&prefix=${encodeStrictly(prefix)}${next}`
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
    },
    getLifecycle: async (key, bucket) => {
      const answer = await call(key, 'GET', bucket, { query: '?lifecycle' })
      const xml = answer.body.toString('utf8')
      // A bucket that is missing is a 404 too:
      if (
        answer.status === 404 &&
        elementsOf(xml, 'Code')[0] === 'NoSuchLifecycleConfiguration'
      ) {
        return []
      }
      need(answer, "reading the bucket's lifecycle rules")
      if (!/<LifecycleConfiguration[\s/>]/.test(xml)) {
        throw new HarnessFault(
          "reading the bucket's lifecycle rules answered something else"
        )
      }
      return lifecycleRulesOf(xml)
    },
    setLifecycle: async (key, bucket, { prefix, days }) => {
      const body = [
        '<LifecycleConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
        `<Rule><ID>expire-${prefix.replace(/\W/g, '')}</ID>`,
        `<Filter><Prefix>${prefix}</Prefix></Filter><Status>Enabled</Status>`,
        `<Expiration><Days>${days}</Days></Expiration></Rule>`,
        '</LifecycleConfiguration>'
      ].join('')
      need(
        await call(key, 'PUT', bucket, {
          query: '?lifecycle',
          body,
          headers: {
            'content-md5': createHash('md5').update(body).digest('base64'),
            'content-type': 'application/xml'
          }
        }),
        "writing the bucket's lifecycle rule"
      )
    }
  }
}
