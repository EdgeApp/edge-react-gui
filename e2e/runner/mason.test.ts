import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { httpsTransport } from './compositions/build/mason'
import {
  masonConfigPath,
  masonJson,
  NO_TARGET,
  NO_TESTER_KEY,
  originOf,
  pinMismatchOf,
  secretsKeyOf,
  workKeyOf,
  workTarget
} from './mason'
import { forgetAll, hide } from './redact'
import {
  fakeMason,
  TEST_MASON_URL,
  TEST_TESTER_KEY,
  TEST_WORK_KEY,
  testTarget
} from './test/fakeMason'

afterEach(() => {
  forgetAll()
})

const CONFIG = '/fixture-home/.mason/config.json'

/** A client config file, as `mason login` writes it. */
const clientConfig =
  (config: unknown) =>
  (path: string): string => {
    if (path !== CONFIG) throw new Error(`ENOENT: ${path}`)
    return typeof config === 'string' ? config : JSON.stringify(config)
  }

const LOGIN = {
  version: 1,
  defaults: { builds: 'builds', test: 'test' },
  targets: {
    builds: {
      url: 'https://builds.example.test',
      key: 'test-login-builds-0001'
    },
    test: {
      url: 'https://test.example.test:9000',
      key: 'test-login-test-0001',
      pin: 'sha256//fixture'
    },
    other: { url: 'https://other.example.test', key: 'test-login-other-0001' },
    keyless: { url: 'https://other.example.test' }
  }
}

const HOME = { HOME: '/fixture-home' }

describe('the work target', () => {
  it('takes MASON_API_KEY with MASON_URL and MASON_PIN over a config file', () => {
    const target = workTarget(
      {
        ...HOME,
        MASON_API_KEY: TEST_WORK_KEY,
        MASON_URL: `${TEST_MASON_URL}/some/path`,
        MASON_PIN: 'sha256//env'
      },
      clientConfig(LOGIN)
    )
    assert.deepEqual(target, {
      origin: TEST_MASON_URL,
      key: TEST_WORK_KEY,
      pin: 'sha256//env',
      source: 'MASON_API_KEY'
    })
    assert.equal(hide(`key ${TEST_WORK_KEY}`), 'key <hidden>')
    // No pin, for a master with a public certificate:
    assert.equal(
      workTarget(
        { MASON_API_KEY: TEST_WORK_KEY, MASON_URL: TEST_MASON_URL },
        clientConfig(LOGIN)
      ).pin,
      undefined
    )
  })

  it('blocks MASON_API_KEY without MASON_URL, and a URL that is not one', () => {
    assert.throws(
      () =>
        workTarget(
          { ...HOME, MASON_API_KEY: TEST_WORK_KEY },
          clientConfig(LOGIN)
        ),
      /^Blocked: MASON_API_KEY is set without MASON_URL/
    )
    assert.equal(hide(TEST_WORK_KEY), '<hidden>')
    assert.throws(
      () =>
        workTarget(
          { MASON_API_KEY: TEST_WORK_KEY, MASON_URL: 'nope' },
          clientConfig(LOGIN)
        ),
      /MASON_URL names nope, which is not a URL/
    )
    assert.throws(
      () => originOf('ftp://x.example.test', 'MASON_URL'),
      /not an http\(s\) URL/
    )
  })

  it('reads the config at MASON_TARGET, else defaults.test, else defaults.builds', () => {
    const read = clientConfig(LOGIN)
    assert.deepEqual(workTarget({ ...HOME, MASON_TARGET: 'other' }, read), {
      origin: 'https://other.example.test',
      key: 'test-login-other-0001',
      source: `${CONFIG}#other`
    })
    assert.deepEqual(workTarget(HOME, read), {
      origin: 'https://test.example.test:9000',
      key: 'test-login-test-0001',
      pin: 'sha256//fixture',
      source: `${CONFIG}#test`
    })
    const buildsOnly = clientConfig({
      ...LOGIN,
      defaults: { builds: 'builds' }
    })
    assert.equal(workTarget(HOME, buildsOnly).source, `${CONFIG}#builds`)
    assert.equal(hide('test-login-other-0001'), '<hidden>')
    // MASON_CONFIG names the file:
    assert.equal(
      workTarget({ MASON_CONFIG: CONFIG }, read).source,
      `${CONFIG}#test`
    )
    assert.equal(masonConfigPath({ MASON_CONFIG: '/x.json' }), '/x.json')
    assert.equal(masonConfigPath(HOME), CONFIG)
  })

  it('counts a node data directory config.json, or none, as no target', () => {
    for (const config of [
      { version: 2, targets: {} },
      { name: 'node', role: 'master' },
      'not json',
      null
    ])
      assert.throws(
        () => workTarget(HOME, clientConfig(config)),
        (error: Error) => error.message === NO_TARGET
      )
    assert.throws(
      () => workTarget({ HOME: '/elsewhere' }, clientConfig(LOGIN)),
      (error: Error) => error.message === NO_TARGET
    )
    // A config with no default and no MASON_TARGET:
    assert.throws(
      () => workTarget(HOME, clientConfig({ ...LOGIN, defaults: {} })),
      (error: Error) => error.message === NO_TARGET
    )
  })

  it('blocks a target that is missing or has no key or URL, naming the file and target', () => {
    assert.throws(
      () => workTarget({ ...HOME, MASON_TARGET: 'gone' }, clientConfig(LOGIN)),
      new RegExp(`${CONFIG} has no target gone$`)
    )
    assert.throws(
      () =>
        workTarget({ ...HOME, MASON_TARGET: 'keyless' }, clientConfig(LOGIN)),
      new RegExp(
        `${CONFIG}#keyless has no url or no key: run mason login again$`
      )
    )
  })
})

describe('the tester key', () => {
  it('answers MASON_SECRETS_KEY, redacted, and blocks without it', () => {
    assert.deepEqual(secretsKeyOf({ MASON_SECRETS_KEY: TEST_TESTER_KEY }), {
      key: TEST_TESTER_KEY,
      source: 'MASON_SECRETS_KEY'
    })
    assert.equal(hide(`a ${TEST_TESTER_KEY} b`), 'a <hidden> b')
    for (const env of [{}, { MASON_SECRETS_KEY: ' ' }])
      assert.throws(
        () => secretsKeyOf(env),
        (error: Error) => error.message === NO_TESTER_KEY
      )
  })

  it('never takes a mason login target as the tester key', () => {
    assert.throws(
      () => secretsKeyOf({ ...HOME, MASON_TARGET: 'test' }),
      (error: Error) => error.message === NO_TESTER_KEY
    )
  })
})

describe('masonJson', () => {
  it('sends the key and the pin to the transport, and parses the answer', async () => {
    const seen: any[] = []
    const target = testTarget({ pin: 'sha256//fixture' })
    const answer = await masonJson(
      target,
      TEST_TESTER_KEY,
      'GET',
      '/x',
      async request => {
        seen.push(request)
        return { status: 200, headers: {}, body: Buffer.from('{"a":1}') }
      }
    )
    assert.deepEqual(answer.json, { a: 1 })
    assert.equal(seen[0].pin, 'sha256//fixture')
    assert.equal(seen[0].pinMismatch, pinMismatchOf(target))
    assert.equal(seen[0].headers.authorization, `Bearer ${TEST_TESTER_KEY}`)
    assert.equal(String(seen[0].url), `${TEST_MASON_URL}/x`)
    for (const body of ['', 'not json']) {
      const empty = await masonJson(target, 'k', 'GET', '/x', async () => ({
        status: 204,
        headers: {},
        body: Buffer.from(body)
      }))
      assert.equal(empty.json, undefined)
    }
  })

  it('blocks a pin mismatch over real TLS, naming the key source', async () => {
    const fake = fakeMason()
    const server = await fake.serve()
    try {
      const good = testTarget({ origin: server.url, pin: server.pin })
      const ok = await masonJson(
        good,
        TEST_WORK_KEY,
        'GET',
        '/api/v2/test-machines',
        httpsTransport
      )
      assert.equal(ok.status, 200)
      const bad = testTarget({
        origin: server.url,
        pin: 'sha256//AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        source: `${CONFIG}#test`
      })
      await assert.rejects(
        masonJson(
          bad,
          TEST_WORK_KEY,
          'GET',
          '/api/v2/test-machines',
          httpsTransport
        ),
        (error: Error) => {
          assert.equal(error.name, 'Blocked')
          assert.equal(
            error.message,
            `Mason's certificate at ${server.url} does not match the pin of your work key (${CONFIG}#test)`
          )
          return true
        }
      )
    } finally {
      await server.close()
    }
  })

  it('names the work key by its source', () => {
    assert.equal(workKeyOf(testTarget()), 'your work key (MASON_API_KEY)')
  })
})
