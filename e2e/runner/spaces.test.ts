import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'

import {
  type LifecycleRule,
  signRequest,
  type SpaceKey,
  spacesClient
} from './spaces'
import { listingOf, PAGE, standardSignature, tokenOf } from './test/s3Parts'

const ENDPOINT = 'https://s3.example.com'
const REGION = 'fixture-1'
const BUCKET = 'fixture-bucket'
const NOW = new Date('2026-03-04T05:06:07.890Z')

interface FakeS3 {
  fetchFn: typeof fetch
  buckets: Map<string, Map<string, Buffer>>
  /** Keys the fake accepts: access key to secret and the bucket it may use ('' = every bucket). */
  keys: Map<string, { secret: string; bucket: string }>
  requests: Array<{
    method: string
    path: string
    signed: boolean
    acl?: string
  }>
  failBucketCreate: boolean
  /** Each bucket's lifecycle rules, as they were written. */
  lifecycles: Map<string, string>
  /** The answer to a listing in place of the fake's own, by its page. */
  listing?: (page: number) => string
}

/** An in-memory S3 that checks every signature by the standard. */
function fakeS3(
  lookup: (
    access: string
  ) => { secret: string; bucket: string } | undefined = () => undefined
): FakeS3 {
  const s3: FakeS3 = {
    buckets: new Map(),
    keys: new Map(),
    requests: [],
    failBucketCreate: false,
    lifecycles: new Map(),
    fetchFn: async (input, init = {}) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const method = init.method ?? 'GET'
      const headers = (init.headers ?? {}) as Record<string, string>
      const body = init.body == null ? '' : Buffer.from(init.body as any)
      const auth = headers.Authorization
      s3.requests.push({
        method,
        path: `${url.pathname}${url.search}`,
        signed: auth != null,
        ...(headers['x-amz-acl'] == null ? {} : { acl: headers['x-amz-acl'] })
      })
      const reply = (status: number, text?: string): Response =>
        new Response(
          status === 204 || method === 'HEAD' || text == null ? null : text,
          { status }
        )
      const [, bucket, ...rest] = url.pathname.split('/')
      const object = rest.map(decodeURIComponent).join('/')
      if (method === 'HEAD' && auth == null)
        return reply(s3.buckets.has(bucket) ? 200 : 404)
      // Every other request must be signed by a known key, correctly:
      const match =
        /^AWS4-HMAC-SHA256 Credential=([^/]+)\/\d{8}\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
          auth ?? ''
        )
      if (match == null) return reply(403, '<Error>no signature</Error>')
      const [, access, region, signedNames, signature] = match
      const known = s3.keys.get(access) ?? lookup(access)
      if (known == null || region !== REGION)
        return reply(403, '<Error>unknown key</Error>')
      const expected = standardSignature({
        ...{ method, url, body, headers, signedNames },
        secret: known.secret,
        region: REGION
      })
      if (expected !== signature)
        return reply(403, '<Error>SignatureDoesNotMatch</Error>')
      if (known.bucket !== '' && known.bucket !== bucket)
        return reply(403, '<Error>AccessDenied</Error>')
      if (url.search === '?lifecycle') {
        // Only a key of every bucket may read or set a rule:
        if (known.bucket !== '')
          return reply(403, '<Error><Code>AccessDenied</Code></Error>')
        const rules = s3.lifecycles.get(bucket)
        if (method === 'GET') {
          if (!s3.buckets.has(bucket))
            return reply(404, '<Error><Code>NoSuchBucket</Code></Error>')
          return rules == null
            ? reply(
                404,
                '<Error><Code>NoSuchLifecycleConfiguration</Code></Error>'
              )
            : reply(200, rules)
        }
        const md5 = createHash('md5').update(body).digest('base64')
        if (
          headers['content-md5'] !== md5 ||
          !signedNames.split(';').includes('content-md5')
        )
          return reply(400, '<Error><Code>InvalidDigest</Code></Error>')
        s3.lifecycles.set(bucket, String(body))
        return reply(200, '')
      }
      if (method === 'PUT' && object === '') {
        if (s3.failBucketCreate) return reply(500, '<Error>broke</Error>')
        if (s3.buckets.has(bucket)) return reply(409)
        s3.buckets.set(bucket, new Map())
        return reply(200, '')
      }
      const objects = s3.buckets.get(bucket)
      if (objects == null) return reply(404, '<Error>NoSuchBucket</Error>')
      if (
        method === 'GET' &&
        object === '' &&
        url.searchParams.get('list-type') === '2'
      ) {
        const page = listingOf([...objects.keys()], url.searchParams)
        if (page == null) return reply(400, '<Error>InvalidArgument</Error>')
        return reply(200, s3.listing?.(page.number) ?? page.xml)
      }
      if (method === 'PUT') {
        objects.set(object, body === '' ? Buffer.alloc(0) : body)
        return reply(200, '')
      }
      if (method === 'HEAD') return reply(objects.has(object) ? 200 : 404)
      if (method === 'GET') {
        const found = objects.get(object)
        return found == null
          ? reply(404, '<Error>NoSuchKey</Error>')
          : new Response(found, { status: 200 })
      }
      if (method === 'DELETE') {
        if (!objects.delete(object))
          return reply(404, '<Error>NoSuchKey</Error>')
        return reply(204)
      }
      return reply(405)
    }
  }
  return s3
}

describe('signRequest', () => {
  it('matches the AWS Signature Version 4 example', () => {
    const headers = signRequest({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      key: {
        accessKey: 'AKIAIOSFODNN7EXAMPLE',
        secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
      },
      region: 'us-east-1',
      now: new Date('2013-05-24T00:00:00Z'),
      headers: { range: 'bytes=0-9' }
    })
    assert.equal(
      headers.Authorization,
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
    )
  })

  it('is deterministic for a fixed now', () => {
    const options = {
      method: 'PUT',
      url: new URL(`${ENDPOINT}/${BUCKET}/a/b.txt?x=1&a=2`),
      body: 'hello',
      key: {
        accessKey: 'DOFAKEACCESS01',
        secretKey: 'fake-secret-for-tests-0001'
      },
      region: REGION,
      now: NOW
    }
    const one = signRequest(options)
    const two = signRequest(options)
    assert.deepEqual(one, two)
    assert.equal(one['x-amz-date'], '20260304T050607Z')
    assert.equal(
      one['x-amz-content-sha256'],
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
    )
    assert.equal(one.host, undefined)
    assert.match(
      one.Authorization,
      /^AWS4-HMAC-SHA256 Credential=DOFAKEACCESS01\/20260304\/fixture-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
    )
    const later = signRequest({
      ...options,
      now: new Date('2026-03-04T05:06:08Z')
    })
    assert.notEqual(later.Authorization, one.Authorization)
  })
})

describe('spacesClient', () => {
  const key: SpaceKey = {
    accessKey: 'DOFAKEACCESS01',
    secretKey: 'fake-secret-for-tests-0001'
  }
  const setup = (): { s3: FakeS3; client: ReturnType<typeof spacesClient> } => {
    const s3 = fakeS3()
    s3.keys.set(key.accessKey, { secret: key.secretKey, bucket: '' })
    return {
      s3,
      client: spacesClient({
        endpoint: ENDPOINT,
        region: REGION,
        fetchFn: s3.fetchFn
      })
    }
  }

  it('asks for a bucket unsigned', async () => {
    const { s3, client } = setup()
    assert.equal(await client.bucketExists(BUCKET), false)
    await client.createBucket(key, BUCKET)
    assert.equal(await client.bucketExists(BUCKET), true)
    assert.deepEqual(
      s3.requests.map(
        request => `${request.method} ${request.path} ${String(request.signed)}`
      ),
      [`HEAD /${BUCKET} false`, `PUT /${BUCKET} true`, `HEAD /${BUCKET} false`]
    )
  })

  it('puts, gets, lists and deletes objects', async () => {
    const { s3, client } = setup()
    await client.createBucket(key, BUCKET)
    await client.putObject(key, BUCKET, 'runs/one.txt', 'first', 'text/plain')
    await client.putObject(key, BUCKET, 'runs/two.bin', Buffer.from([1, 2, 3]))
    await client.putObject(key, BUCKET, 'other/x', 'x')
    assert.equal(
      (await client.getObject(key, BUCKET, 'runs/one.txt'))?.toString(),
      'first'
    )
    assert.deepEqual(
      [...((await client.getObject(key, BUCKET, 'runs/two.bin')) ?? [])],
      [1, 2, 3]
    )
    assert.deepEqual(await client.listObjects(key, BUCKET, 'runs/'), [
      'runs/one.txt',
      'runs/two.bin'
    ])
    assert.equal(
      s3.requests[s3.requests.length - 1].path,
      `/${BUCKET}?list-type=2&prefix=runs%2F`
    )
    await client.deleteObject(key, BUCKET, 'runs/one.txt')
    await client.deleteObject(key, BUCKET, 'runs/one.txt')
    assert.equal(await client.getObject(key, BUCKET, 'runs/one.txt'), undefined)
    assert.deepEqual(await client.listObjects(key, BUCKET, 'runs/'), [
      'runs/two.bin'
    ])
  })

  it('lists more than a thousand objects, page by page', async () => {
    const { s3, client } = setup()
    const names = Array.from(
      { length: 2 * PAGE + 1 },
      (_, i) => `open/${String(i).padStart(5, '0')}`
    )
    s3.buckets.set(
      BUCKET,
      new Map([...names, 'swept/x'].map(name => [name, Buffer.from('x')]))
    )
    assert.deepEqual(await client.listObjects(key, BUCKET, 'open/'), names)
    assert.deepEqual(
      s3.requests.map(({ path }) => path.split('&').slice(2)),
      [
        [],
        ['continuation-token=%2B%2F1000%2F%2B%3D%3D'],
        ['continuation-token=%2B%2F2000%2F%2B%3D%3D']
      ]
    )
    // A list that just fills its page has no other one:
    s3.buckets.set(
      BUCKET,
      new Map(names.slice(0, PAGE).map(name => [name, Buffer.from('x')]))
    )
    assert.equal((await client.listObjects(key, BUCKET, 'open/')).length, PAGE)
    assert.equal(s3.requests.length, 4)
    assert.deepEqual(await client.listObjects(key, BUCKET, 'none/'), [])
  })

  it('reads the entities in a name', async () => {
    const { s3, client } = setup()
    const names = ['a "b" & c', "d'e <f>", 'g&amp;h', 'line\rend']
    s3.buckets.set(BUCKET, new Map(names.map(name => [name, Buffer.from('x')])))
    assert.deepEqual(await client.listObjects(key, BUCKET, ''), names)
    s3.listing = () =>
      '<IsTruncated>false</IsTruncated><Key>&apos;&unknown;&#128512;</Key>'
    assert.deepEqual(await client.listObjects(key, BUCKET, ''), [
      "'&unknown;\u{1F600}"
    ])
  })

  it('signs a name of any character as the standard says', async () => {
    const { s3, client } = setup()
    await client.createBucket(key, BUCKET)
    const name = "open/a (b)*!'c%27 +&=?#\u{1F600}~_-./1-x%28y%29.json"
    await client.putObject(key, BUCKET, name, 'body')
    assert.deepEqual([...(s3.buckets.get(BUCKET)?.keys() ?? [])], [name])
    assert.equal(await client.objectExists(key, BUCKET, name), true)
    assert.equal(String(await client.getObject(key, BUCKET, name)), 'body')
    const prefix = name.slice(0, 14)
    assert.deepEqual(await client.listObjects(key, BUCKET, prefix), [name])
    await client.deleteObject(key, BUCKET, name)
    assert.deepEqual(await client.listObjects(key, BUCKET, ''), [])
    // A signature that differs is refused, so the check is one:
    const { fetchFn } = s3
    const twisted = spacesClient({
      endpoint: ENDPOINT,
      region: REGION,
      fetchFn: async (input, init) =>
        await fetchFn(new URL('x', input as URL), init)
    })
    await assert.rejects(twisted.getObject(key, BUCKET, name), /answered 403$/)
  })

  it('sets the one lifecycle rule and reads it back', async () => {
    const { s3, client } = setup()
    const rule: LifecycleRule = { prefix: 'swept/', days: 30 }
    await assert.rejects(client.getLifecycle(key, BUCKET), /answered 404$/)
    await client.createBucket(key, BUCKET)
    assert.deepEqual(await client.getLifecycle(key, BUCKET), [])
    await client.setLifecycle(key, BUCKET, rule)
    assert.deepEqual(await client.getLifecycle(key, BUCKET), [rule])
    assert.match(
      s3.lifecycles.get(BUCKET) ?? '',
      /<Prefix>swept\/<\/Prefix>.*<Days>30<\/Days>/
    )

    // The same body with another sum, or none, is refused:
    const { fetchFn } = s3
    for (const sum of [undefined, 'AAAA']) {
      const wrong = spacesClient({
        endpoint: ENDPOINT,
        region: REGION,
        fetchFn: async (input, init = {}) => {
          const url = input as URL
          const body = init.body as string
          const headers = signRequest({
            ...{ method: 'PUT', url, body, key, region: REGION },
            headers: sum == null ? {} : { 'content-md5': sum }
          })
          return await fetchFn(input, { ...init, headers })
        }
      })
      await assert.rejects(
        wrong.setLifecycle(key, BUCKET, rule),
        /answered 400$/
      )
    }
  })

  it('tells a lifecycle rule that it does not know', async () => {
    const { s3, client } = setup()
    await client.createBucket(key, BUCKET)
    const read = async (rules: string): Promise<unknown> => {
      s3.lifecycles.set(
        BUCKET,
        `<?xml version="1.0"?>\n<LifecycleConfiguration xmlns="x">${rules}</LifecycleConfiguration>`
      )
      return await client.getLifecycle(key, BUCKET)
    }
    const status = '<Status>Enabled</Status>'
    const days = '<Expiration>\n<Days>7</Days></Expiration>'
    const known = { prefix: 'a/', days: 7 }
    // In any order, and with the older form of a prefix:
    assert.deepEqual(
      await read(
        `<Rule>${days}<ID>x</ID>${status} <Prefix>a/</Prefix></Rule>
        <Rule><Filter><Prefix>a/</Prefix></Filter>${status}${days}</Rule>`
      ),
      [known, known]
    )
    const prefix = '<Filter><Prefix>a/</Prefix></Filter>'
    for (const rule of [
      `${prefix}<Status>Disabled</Status>${days}`,
      `${prefix}${status}`,
      `${status}${days}`,
      `${prefix}${status}${days}<AbortIncompleteMultipartUpload/>`,
      `<Filter><Tag><Key>a</Key></Tag></Filter>${status}${days}`
    ]) {
      assert.deepEqual(await read(`<Rule>${rule}</Rule>`), [undefined], rule)
    }
    s3.lifecycles.set(BUCKET, '<html></html>')
    await assert.rejects(client.getLifecycle(key, BUCKET), {
      name: 'HarnessFault'
    })
  })

  it('says that a limited key may not touch the rules', async () => {
    const { s3, client } = setup()
    const limited = { accessKey: 'DOFAKEACCESS02', secretKey: 'fake-limited' }
    s3.keys.set(limited.accessKey, {
      secret: limited.secretKey,
      bucket: BUCKET
    })
    await client.createBucket(key, BUCKET)
    const refused = { status: 403, message: /lifecycle rules? answered 403$/ }
    await assert.rejects(client.getLifecycle(limited, BUCKET), refused)
    await assert.rejects(
      client.setLifecycle(limited, BUCKET, { prefix: 'a/', days: 1 }),
      refused
    )
  })

  it('refuses a list that is not whole', async () => {
    const { s3, client } = setup()
    s3.buckets.set(BUCKET, new Map())
    const token = `<NextContinuationToken>${tokenOf(
      PAGE
    )}</NextContinuationToken>`
    for (const page of [
      // No token, no end, no list, and the same token again:
      '<IsTruncated>true</IsTruncated><Key>open/1</Key>',
      '<Key>open/1</Key>',
      '<html></html>',
      `<IsTruncated>true</IsTruncated><Key>open/1</Key>${token}`
    ]) {
      s3.listing = () => page
      await assert.rejects(client.listObjects(key, BUCKET, 'open/'), {
        name: 'HarnessFault',
        message: `listing ${BUCKET}/open/ ended before the list was whole`
      })
    }
  })

  it('writes private unless asked for public-read', async () => {
    const { s3, client } = setup()
    await client.createBucket(key, BUCKET)
    await client.putObject(key, BUCKET, 'certs/x.pem', 'secret')
    await client.putObject(
      key,
      BUCKET,
      'x.tgz',
      'tar',
      'application/octet-stream',
      {
        acl: 'public-read'
      }
    )
    assert.deepEqual(
      s3.requests
        .filter(request => request.acl != null)
        .map(request => request.acl),
      ['private', 'public-read']
    )
  })

  it('answers whether an object exists with a signed HEAD', async () => {
    const { s3, client } = setup()
    await client.createBucket(key, BUCKET)
    await client.putObject(key, BUCKET, 'there', 'x')
    assert.equal(await client.objectExists(key, BUCKET, 'there'), true)
    assert.equal(await client.objectExists(key, BUCKET, 'missing'), false)
    assert.equal(s3.requests[s3.requests.length - 1].signed, true)
    const broken = spacesClient({
      endpoint: ENDPOINT,
      region: REGION,
      fetchFn: (async () =>
        new Response(null, { status: 500 })) as typeof fetch,
      retryMs: 0
    })
    // A 5xx is retried, then is a harness error naming the call:
    await assert.rejects(broken.objectExists(key, BUCKET, 'x'), {
      name: 'HarnessFault',
      message: /^Spaces HEAD .*\/x failed: answered 500$/
    })
  })

  it('reads again through a dropped connection or a 5xx, and gives up as a harness error', async () => {
    let calls = 0
    const flaky: typeof fetch = (async () => {
      ++calls
      if (calls === 1) throw new Error('fetch failed')
      if (calls === 2) return new Response('', { status: 503 })
      return new Response('', { status: 404 })
    }) as typeof fetch
    const client = spacesClient({
      endpoint: ENDPOINT,
      region: REGION,
      fetchFn: flaky,
      retryMs: 0
    })
    assert.equal(
      await client.getObject(key, BUCKET, 'certs/p01/cert.pem'),
      undefined
    )
    assert.equal(calls, 3)
    const dead: typeof fetch = (async () => {
      throw new Error('fetch failed')
    }) as typeof fetch
    const down = spacesClient({
      endpoint: ENDPOINT,
      region: REGION,
      fetchFn: dead,
      retryMs: 0
    })
    await assert.rejects(down.getObject(key, BUCKET, 'certs/p01/cert.pem'), {
      name: 'HarnessFault',
      message: `Spaces GET ${
        new URL(ENDPOINT).host
      }/${BUCKET}/certs/p01/cert.pem failed: fetch failed`
    })
    // A write is tried once, and a failed one is a harness error too:
    let writes = 0
    const busy: typeof fetch = (async () => {
      ++writes
      return new Response('', { status: 503 })
    }) as typeof fetch
    const w = spacesClient({
      endpoint: ENDPOINT,
      region: REGION,
      fetchFn: busy,
      retryMs: 0
    })
    await assert.rejects(w.putObject(key, BUCKET, 'x', 'y'), {
      name: 'HarnessFault'
    })
    assert.equal(writes, 1)
  })

  it('cuts a try off that gets no answer, or no end of one, and tries again', async () => {
    const hang = async (signal?: AbortSignal | null): Promise<never> =>
      await new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(signal.reason)
        })
      })
    for (const how of ['no answer', 'no end'] as const) {
      let calls = 0
      const client = spacesClient({
        endpoint: ENDPOINT,
        region: REGION,
        fetchFn: (async (_input, init) => {
          if (++calls > 1) return new Response('there')
          if (how === 'no answer') return await hang(init?.signal)
          const body = new ReadableStream({
            start: async controller => {
              await hang(init?.signal).catch((error: unknown) => {
                controller.error(error)
              })
            }
          })
          return new Response(body)
        }) as typeof fetch,
        retryMs: 0,
        limitMs: 20
      })
      // A timer of its own, since that of the limit keeps no process alive:
      const alive = setTimeout(() => {}, 5000)
      assert.equal(String(await client.getObject(key, BUCKET, 'x')), 'there')
      assert.equal(calls, 2, how)
      calls = 0
      await assert.rejects(client.putObject(key, BUCKET, 'x', 'y'), {
        name: 'HarnessFault'
      })
      clearTimeout(alive)
    }
  })

  it('has no limit unless it is given one', async () => {
    let signal: unknown
    const client = spacesClient({
      endpoint: ENDPOINT,
      region: REGION,
      fetchFn: (async (_input, init) => {
        signal = init?.signal
        return new Response('there')
      }) as typeof fetch
    })
    await client.getObject(key, BUCKET, 'x')
    assert.equal(signal, undefined)
  })

  it('writes and deletes again through a dropped connection or a 5xx when it is asked to', async () => {
    const { s3, client } = setup()
    await client.createBucket(key, BUCKET)
    for (const broken of ['drop', 'busy']) {
      let left = 2
      const flaky = spacesClient({
        endpoint: ENDPOINT,
        region: REGION,
        fetchFn: (async (input, init) => {
          if (left-- <= 0) return await s3.fetchFn(input, init)
          if (broken === 'drop') throw new Error('fetch failed')
          return new Response('', { status: 503 })
        }) as typeof fetch,
        retryMs: 0
      })
      const put = async (retries: boolean): Promise<void> => {
        await flaky.putObject(key, BUCKET, 'x', broken, undefined, { retries })
      }
      await put(true)
      assert.equal(String(await client.getObject(key, BUCKET, 'x')), broken)
      left = 1
      await assert.rejects(put(false), { name: 'HarnessFault' })

      // And so a delete, which finds nothing when an earlier try arrived:
      left = 1
      await assert.rejects(flaky.deleteObject(key, BUCKET, 'x'), {
        name: 'HarnessFault'
      })
      left = 2
      await flaky.deleteObject(key, BUCKET, 'x', { retries: true })
      assert.equal(await client.getObject(key, BUCKET, 'x'), undefined)
      left = 1
      await flaky.deleteObject(key, BUCKET, 'x', { retries: true })
    }
    // A refusal is no such thing:
    const wrong = { accessKey: key.accessKey, secretKey: 'not-the-secret' }
    const before = s3.requests.length
    const options = { retries: true }
    await assert.rejects(
      client.putObject(wrong, BUCKET, 'x', 'y', undefined, options),
      { message: 'writing x answered 403' }
    )
    assert.equal(s3.requests.length, before + 1)
  })

  it('throws on a 403', async () => {
    const { client } = setup()
    await client.createBucket(key, BUCKET)
    const wrong = {
      accessKey: key.accessKey,
      secretKey: 'not-the-right-secret'
    }
    await assert.rejects(client.getObject(wrong, BUCKET, 'x'), {
      message: 'reading x answered 403'
    })
    await assert.rejects(client.putObject(wrong, BUCKET, 'x', 'y'), {
      message: 'writing x answered 403'
    })
    await assert.rejects(client.deleteObject(wrong, BUCKET, 'x'), {
      message: 'deleting x answered 403'
    })
    await assert.rejects(client.listObjects(wrong, BUCKET, 'p'), {
      message: `listing ${BUCKET}/p answered 403`
    })
    await assert.rejects(client.createBucket(wrong, 'another'), {
      message: 'creating the bucket another answered 403'
    })
  })
})
