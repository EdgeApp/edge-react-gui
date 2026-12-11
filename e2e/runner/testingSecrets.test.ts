import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import type { MasonTransport } from './compositions/build/mason'
import { forgetAll, hide } from './redact'
import {
  fakeMason,
  spaceJson,
  TEST_SECRETS,
  TEST_TESTER_KEY,
  TEST_WORK_KEY,
  testTarget
} from './test/fakeMason'
import {
  checkTestingSecrets,
  fetchTestingSecrets,
  neededSecrets,
  SECRETS,
  spaceKeyOf,
  testingSecrets
} from './testingSecrets'

afterEach(() => {
  forgetAll()
})

const SECRETS_KEY = {
  key: TEST_TESTER_KEY,
  source: 'MASON_SECRETS_KEY'
} as const

const TESTER_REFUSAL =
  /with your tester key \(MASON_SECRETS_KEY\); it needs projects\.read and secrets\.read on edge-tester$/

/** A transport answering every request with one status and body. */
const answering =
  (status: number, body: string): MasonTransport =>
  async () => ({ status, headers: {}, body: Buffer.from(body) })

describe('fetchTestingSecrets', () => {
  it('lists, then fetches only the named default variants by id, all with the tester key', async () => {
    const fake = fakeMason()
    fake.addSecret('IP_API', 'test-ip-limited-0001', { configs: ['ios'] })
    const values = await fetchTestingSecrets(
      {
        target: testTarget(),
        secretsKey: SECRETS_KEY,
        transport: fake.transport
      },
      ['IP_API', 'DEV_SPACE']
    )
    assert.deepEqual(values, {
      IP_API: TEST_SECRETS.IP_API,
      DEV_SPACE: TEST_SECRETS.DEV_SPACE
    })
    const paths = fake.requests.map(request => request.path)
    assert.equal(paths[0], '/api/v2/projects/edge-tester/secrets')
    assert.equal(paths.length, 3)
    for (const request of fake.requests)
      assert.equal(request.authorization, `Bearer ${TEST_TESTER_KEY}`)
    assert.ok(
      !fake.requests.some(
        request => request.authorization?.includes(TEST_WORK_KEY) === true
      )
    )
    // Each value is redacted at once:
    assert.equal(hide(TEST_SECRETS.IP_API), '<hidden>')
    // No name, no request:
    assert.deepEqual(
      await fetchTestingSecrets(
        { target: testTarget(), secretsKey: SECRETS_KEY },
        []
      ),
      {}
    )
  })

  it('reads value, text and base64 contents', async () => {
    const fake = fakeMason()
    fake.secrets['edge-tester'] = []
    fake.addSecret('A', 'test-value-0001')
    fake.addSecret('B', 'test-text-0001', { as: 'text' })
    fake.addSecret('C', 'test-contents-0001', { as: 'contents' })
    assert.deepEqual(
      await fetchTestingSecrets(
        {
          target: testTarget(),
          secretsKey: SECRETS_KEY,
          transport: fake.transport
        },
        ['A', 'B', 'C']
      ),
      { A: 'test-value-0001', B: 'test-text-0001', C: 'test-contents-0001' }
    )
    assert.equal(hide('test-contents-0001'), '<hidden>')
  })

  it('blocks a missing name, a config-only name and a declared name the project lacks', async () => {
    const fake = fakeMason()
    fake.secrets['edge-tester'] = fake.secrets['edge-tester'].filter(
      variant => variant.name !== 'IP_API'
    )
    fake.addSecret('IP_API', 'test-ip-limited-0001', { configs: ['ios'] })
    const ctx = {
      target: testTarget(),
      secretsKey: SECRETS_KEY,
      transport: fake.transport
    }
    await assert.rejects(
      fetchTestingSecrets(ctx, ['IP_API']),
      /^Blocked: secret ipApi has no default variant in Mason's edge-tester secrets \(IP_API\)$/
    )
    await assert.rejects(
      fetchTestingSecrets(ctx, ['NOPE']),
      /^Blocked: secret NOPE is not among Mason's edge-tester secrets \(NOPE\)$/
    )
    await assert.rejects(
      fetchTestingSecrets({ ...ctx, declared: ['NOPE'] }, ['NOPE']),
      /^Blocked: the spec declares the secret NOPE, which Mason's edge-tester project does not hold$/
    )
  })

  it('blocks 403 and 404 naming the tester key and both permissions, and 401 naming the key', async () => {
    const fake = fakeMason()
    // The work key has no edge-tester scope:
    await assert.rejects(
      fetchTestingSecrets(
        {
          target: testTarget(),
          secretsKey: { key: TEST_WORK_KEY, source: 'MASON_SECRETS_KEY' },
          transport: fake.transport
        },
        ['IP_API']
      ),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(
          error.message,
          /^Mason answered 403 for the list of the edge-tester project's secrets on /
        )
        assert.match(error.message, TESTER_REFUSAL)
        return true
      }
    )
    await assert.rejects(
      fetchTestingSecrets(
        {
          target: testTarget(),
          secretsKey: SECRETS_KEY,
          transport: answering(404, '{}')
        },
        ['IP_API']
      ),
      TESTER_REFUSAL
    )
    await assert.rejects(
      fetchTestingSecrets(
        {
          target: testTarget(),
          secretsKey: { key: 'nobody', source: 'MASON_SECRETS_KEY' },
          transport: fake.transport
        },
        ['IP_API']
      ),
      /^Blocked: Mason refused your tester key \(MASON_SECRETS_KEY\) \(401\)$/
    )
    // A variant fetch refused after the list:
    let calls = 0
    const listThenRefuse: MasonTransport = async () => {
      calls += 1
      return calls === 1
        ? {
            status: 200,
            headers: {},
            body: Buffer.from(
              JSON.stringify([{ id: 'x', name: 'IP_API', configs: [] }])
            )
          }
        : { status: 403, headers: {}, body: Buffer.from('{}') }
    }
    await assert.rejects(
      fetchTestingSecrets(
        {
          target: testTarget(),
          secretsKey: SECRETS_KEY,
          transport: listThenRefuse
        },
        ['IP_API']
      ),
      /^Blocked: Mason answered 403 for IP_API of the edge-tester project's secrets/
    )
  })

  it('answers 500, a network failure, a non-JSON or non-list answer as a harness fault', async () => {
    const ctx = (transport: MasonTransport): any => ({
      target: testTarget(),
      secretsKey: SECRETS_KEY,
      transport
    })
    const faults: Array<[MasonTransport, RegExp]> = [
      [answering(500, '{}'), /Mason answered 500 for the list/],
      [
        async () => {
          throw new Error('connect ECONNREFUSED')
        },
        /the list of the edge-tester project's secrets on .* failed: connect ECONNREFUSED/
      ],
      [answering(200, 'not json'), /is not a list/],
      [answering(200, '{"secrets":{}}'), /is not a list/]
    ]
    for (const [transport, message] of faults)
      await assert.rejects(
        fetchTestingSecrets(ctx(transport), ['IP_API']),
        (error: Error) => {
          assert.equal(error.name, 'HarnessFault')
          assert.match(error.message, message)
          return true
        }
      )
    // A variant answer with no value:
    let calls = 0
    const noValue: MasonTransport = async () => {
      calls += 1
      return {
        status: 200,
        headers: {},
        body: Buffer.from(
          calls === 1
            ? JSON.stringify({ secrets: [{ id: 'x', name: 'IP_API' }, null] })
            : '{}'
        )
      }
    }
    await assert.rejects(
      fetchTestingSecrets(ctx(noValue), ['IP_API']),
      /holds no value/
    )
    // A pin mismatch stays blocked:
    await assert.rejects(
      fetchTestingSecrets(
        ctx(async () => {
          const error = new Error('pin')
          error.name = 'Blocked'
          throw error
        }),
        ['IP_API']
      ),
      (error: Error) => error.name === 'Blocked'
    )
  })
})

describe('spaceKeyOf', () => {
  it('parses Space JSON onto a key, bucket, region and endpoint', () => {
    const space = spaceKeyOf(
      'TESTING_SPACE',
      spaceJson('TESTACCESS', 'test-space-secret-0001')
    )
    assert.deepEqual(space, {
      key: { accessKey: 'TESTACCESS', secretKey: 'test-space-secret-0001' },
      bucket: 'fixture-bucket',
      region: 'fixture-1',
      endpoint: 'https://fixture-1.digitaloceanspaces.com'
    })
    assert.equal(hide('test-space-secret-0001'), '<hidden>')
  })

  it('blocks a value that is not Space JSON, or a bad bucket or region', () => {
    const notJson =
      /^Blocked: secret DEV_SPACE in Mason's edge-tester project is not Space JSON \(\{ accessKeyId, secretAccessKey, bucket, region \}\)$/
    const full = {
      accessKeyId: 'A',
      secretAccessKey: 'test-s-0001',
      bucket: 'fixture-bucket',
      region: 'fixture-1'
    }
    for (const value of [
      'DEVACCESS:test-dev-secret-0001',
      'null',
      '"x"',
      JSON.stringify({ ...full, accessKeyId: undefined }),
      JSON.stringify({ ...full, secretAccessKey: '' }),
      JSON.stringify({ ...full, bucket: 1 }),
      JSON.stringify({ ...full, region: undefined })
    ])
      assert.throws(() => spaceKeyOf('DEV_SPACE', value), notJson, value)
    const badBucket = 'Bad_Bucket'
    assert.throws(
      () =>
        spaceKeyOf('DEV_SPACE', JSON.stringify({ ...full, bucket: badBucket })),
      /names a bucket outside/
    )
    assert.throws(
      () => spaceKeyOf('DEV_SPACE', JSON.stringify({ ...full, region: 'x.y' })),
      /names a region outside/
    )
  })
})

describe('neededSecrets', () => {
  it('answers each command its names', () => {
    assert.deepEqual(neededSecrets({ command: 'run' }), ['TESTING_SPACE'])
    assert.deepEqual(neededSecrets({ command: 'run', stack: 'reuse' }), [
      'TESTING_SPACE'
    ])
    assert.deepEqual(
      neededSecrets({
        command: 'run',
        stack: 'up',
        packs: true,
        specSecrets: ['X', 'IP_API']
      }),
      ['TESTING_SPACE', 'IP_API', 'DEV_SPACE', 'X']
    )
    assert.ok(
      !neededSecrets({ command: 'run', stack: 'up' }).includes('DEV_SPACE')
    )
    assert.deepEqual(neededSecrets({ command: 'build' }), [])
    assert.deepEqual(neededSecrets({ command: 'build', packs: true }), [
      'TESTING_SPACE',
      'DEV_SPACE'
    ])
    assert.deepEqual(neededSecrets({ command: 'goldens' }), ['TESTING_SPACE'])
    assert.deepEqual(neededSecrets({ command: 'stack up' }), [
      'IP_API',
      'TESTING_SPACE'
    ])
    // A stack is a Mason machine on the work key: the other stack commands
    // need no testing secret, and nothing asks for DIGITALOCEAN.
    for (const command of [
      'stack down',
      'stack status',
      'stack reap',
      'stack handle',
      'stack ssh',
      'stack image'
    ] as const)
      assert.deepEqual(neededSecrets({ command }), [])
    for (const command of [
      'run',
      'build',
      'goldens',
      'stack up',
      'stack down'
    ] as const)
      assert.ok(
        !neededSecrets({
          command,
          stack: 'up',
          packs: true
        }).includes('DIGITALOCEAN')
      )
    assert.ok(!Object.values(SECRETS).includes('DIGITALOCEAN' as any))
  })
})

describe('checkTestingSecrets', () => {
  it('answers present, missing and no default variant, names only', async () => {
    const fake = fakeMason()
    fake.secrets['edge-tester'] = fake.secrets['edge-tester'].filter(
      variant => variant.name !== 'IP_API' && variant.name !== 'DEV_SPACE'
    )
    fake.addSecret('IP_API', 'test-ip-limited-0001', { configs: ['ios'] })
    assert.deepEqual(
      await checkTestingSecrets(testTarget(), SECRETS_KEY, fake.transport),
      [
        { name: 'TESTING_SPACE', state: 'present' },
        { name: 'DEV_SPACE', state: 'missing' },
        { name: 'IP_API', state: 'no default variant' }
      ]
    )
    // Only the list was read:
    assert.deepEqual(
      fake.requests.map(request => request.path),
      ['/api/v2/projects/edge-tester/secrets']
    )
    await assert.rejects(
      checkTestingSecrets(testTarget(), SECRETS_KEY, answering(403, '{}')),
      TESTER_REFUSAL
    )
  })
})

describe('testingSecrets', () => {
  it('fetches each name once, resolving the tester key only when one is needed', async () => {
    const fake = fakeMason()
    let targets = 0
    const secrets = testingSecrets({
      target: () => {
        targets += 1
        return testTarget()
      },
      env: { MASON_SECRETS_KEY: TEST_TESTER_KEY },
      transport: fake.transport
    })
    const space = await secrets.space('TESTING_SPACE')
    assert.equal(space.bucket, 'fixture-bucket')
    assert.equal(
      await secrets.value('TESTING_SPACE'),
      TEST_SECRETS.TESTING_SPACE
    )
    assert.deepEqual(await secrets.get(['IP_API', 'TESTING_SPACE']), {
      IP_API: TEST_SECRETS.IP_API,
      TESTING_SPACE: TEST_SECRETS.TESTING_SPACE
    })
    // Two lists, two fetches: TESTING_SPACE was not fetched again.
    assert.equal(fake.requests.length, 4)
    assert.equal(targets, 2)

    const keyless = testingSecrets({
      target: testTarget,
      env: {},
      transport: fake.transport
    })
    await assert.rejects(
      keyless.value('IP_API'),
      /^Blocked: no tester key: set MASON_SECRETS_KEY/
    )
    assert.deepEqual(await keyless.get([]), {})
  })
})
