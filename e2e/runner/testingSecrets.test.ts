import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { afterEach, describe, it } from 'node:test'

import { secretsKeyOf } from './mason'
import { type Master, openMaster } from './masonClient'
import { forgetAll, hide } from './redact'
import {
  answerOf,
  type FakeFault,
  type FakeMason,
  fakeMason,
  SECRETS_PROJECT,
  spaceJson,
  TEST_FIREBASE_ADMIN,
  TEST_SECRETS,
  TEST_TESTER_KEY,
  TEST_WORK_KEY,
  WRONG_PIN
} from './test/fakeMason'
import {
  checkTestingSecrets,
  fetchTestingSecrets,
  firebaseAdminOf,
  neededSecrets,
  oneProject,
  poolKeyOf,
  poolUrlOf,
  SECRETS,
  secretsProjectOf,
  spaceKeyOf,
  testingSecrets
} from './testingSecrets'

afterEach(() => {
  forgetAll()
})

const TESTER_REFUSAL =
  /with your tester key \(MASON_SECRETS_KEY\); it needs projects\.read and secrets\.read on fixture-project$/

/** The master on the tester key, or another, with each call sent once. */
const masterOf = async (
  fake: FakeMason,
  key = TEST_TESTER_KEY
): Promise<Master> => await fake.master({ key, retryDelays: [] })

/** A master that gives these answers in order, and then the last one again. */
const answering = async (...answers: FakeFault[]): Promise<Master> => {
  const fake = fakeMason()
  fake.fault = () => (answers.length > 1 ? answers.shift() : answers[0])
  return await masterOf(fake)
}

describe('fetchTestingSecrets', () => {
  it('lists, then fetches only the named default variants by id, all with the tester key', async () => {
    const fake = fakeMason()
    fake.addSecret('IP_API', 'test-ip-limited-0001', { configs: ['ios'] })
    const values = await fetchTestingSecrets({ master: await masterOf(fake) }, [
      'IP_API',
      'DEV_SPACE'
    ])
    assert.deepEqual(values, {
      IP_API: TEST_SECRETS.IP_API,
      DEV_SPACE: TEST_SECRETS.DEV_SPACE
    })
    const paths = fake.requests.map(request => request.path)
    assert.deepEqual(paths.slice(0, 2), [
      '/api/v2/projects',
      '/api/v2/projects/fixture-project/secrets'
    ])
    assert.equal(paths.length, 4)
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
      await fetchTestingSecrets({ master: await masterOf(fake) }, []),
      {}
    )
  })

  it('reads value, text and base64 contents', async () => {
    const fake = fakeMason()
    fake.secrets['fixture-project'] = []
    fake.addSecret('A', 'test-value-0001')
    fake.addSecret('B', 'test-text-0001', { as: 'text' })
    fake.addSecret('C', 'test-contents-0001', { as: 'contents' })
    assert.deepEqual(
      await fetchTestingSecrets({ master: await masterOf(fake) }, [
        'A',
        'B',
        'C'
      ]),
      { A: 'test-value-0001', B: 'test-text-0001', C: 'test-contents-0001' }
    )
    assert.equal(hide('test-contents-0001'), '<hidden>')
  })

  it('blocks a missing name, a config-only name and a declared name the project lacks', async () => {
    const fake = fakeMason()
    fake.secrets['fixture-project'] = fake.secrets['fixture-project'].filter(
      variant => variant.name !== 'IP_API'
    )
    fake.addSecret('IP_API', 'test-ip-limited-0001', { configs: ['ios'] })
    const ctx = { master: await masterOf(fake) }
    await assert.rejects(
      fetchTestingSecrets(ctx, ['IP_API']),
      /^Blocked: secret ipApi has no default variant in Mason's fixture-project secrets \(IP_API\)$/
    )
    await assert.rejects(
      fetchTestingSecrets(ctx, ['NOPE']),
      /^Blocked: secret NOPE is not among Mason's fixture-project secrets \(NOPE\)$/
    )
    await assert.rejects(
      fetchTestingSecrets({ ...ctx, declared: ['NOPE'] }, ['NOPE']),
      /^Blocked: the spec declares the secret NOPE, which Mason's fixture-project project does not hold$/
    )
  })

  it('blocks 403 and 404 naming the tester key and both permissions, and 401 naming the key', async () => {
    const fake = fakeMason()
    // The work key, handed the project, has no scope on it:
    await assert.rejects(
      fetchTestingSecrets(
        {
          master: await masterOf(fake, TEST_WORK_KEY),
          project: SECRETS_PROJECT
        },
        ['IP_API']
      ),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(
          error.message,
          /^Mason answered 403 for the list of the fixture-project project's secrets on /
        )
        assert.match(error.message, TESTER_REFUSAL)
        return true
      }
    )
    await assert.rejects(
      fetchTestingSecrets(
        {
          master: await answering(answerOf(404, '{}')),
          project: SECRETS_PROJECT
        },
        ['IP_API']
      ),
      TESTER_REFUSAL
    )
    await assert.rejects(
      fetchTestingSecrets({ master: await masterOf(fake, 'nobody') }, [
        'IP_API'
      ]),
      /^Blocked: Mason refused your tester key \(MASON_SECRETS_KEY\) \(401\)$/
    )
    // A variant fetch refused after the list:
    await assert.rejects(
      fetchTestingSecrets(
        {
          master: await answering(
            answerOf(200, '[{"id":7,"name":"IP_API","configs":[]}]'),
            answerOf(403, '{}')
          ),
          project: SECRETS_PROJECT
        },
        ['IP_API']
      ),
      /^Blocked: Mason answered 403 for IP_API of the fixture-project project's secrets/
    )
  })

  it('answers 500, a network failure, a non-JSON or non-list answer as a harness fault', async () => {
    const faults: Array<[FakeFault, RegExp]> = [
      [answerOf(500, '{}'), /Mason answered 500 for the list/],
      [
        'drop',
        /the list of the fixture-project project's secrets on .* failed: .*(socket hang up|ECONNRESET)/
      ],
      [
        answerOf(200, 'not json'),
        /the list of the fixture-project project's secrets on .* failed: .*the answer is not JSON/
      ],
      [
        answerOf(200, '{"secrets":{}}'),
        /^Mason's list of the fixture-project project's secrets is malformed: Expected an array/
      ],
      [
        answerOf(200, '[{"id":7,"name":"IP_API","configs":[]},null]'),
        /project's secrets is malformed: /
      ],
      [
        answerOf(200, '[{"id":"x","name":"IP_API","configs":[]}]'),
        /project's secrets is malformed: /
      ],
      [
        // Empty configs are the default variant's, so none is not read as that:
        answerOf(200, '[{"id":7,"name":"IP_API"}]'),
        /project's secrets is malformed: /
      ]
    ]
    for (const [fault, message] of faults) {
      const master = await answering(fault)
      await assert.rejects(
        fetchTestingSecrets({ master, project: SECRETS_PROJECT }, ['IP_API']),
        (error: Error) => {
          assert.equal(error.name, 'HarnessFault')
          assert.match(error.message, message)
          return true
        }
      )
    }
    // A variant answer with no value, of which nothing is quoted:
    for (const body of [
      '{}',
      'null',
      '"test-odd-secret"',
      '{"value":["test-odd-secret"]}'
    ]) {
      const noValue = await answering(
        answerOf(200, '[{"id":7,"name":"IP_API","configs":[]}]'),
        answerOf(200, body)
      )
      await assert.rejects(
        fetchTestingSecrets({ master: noValue, project: SECRETS_PROJECT }, [
          'IP_API'
        ]),
        (error: Error) => {
          assert.equal(error.name, 'HarnessFault')
          assert.match(error.message, /holds no value$/)
          assert.ok(!error.message.includes('test-odd-secret'))
          return true
        }
      )
    }
  })

  it('blocks a tester key no header can carry, naming that key', async () => {
    const fake = fakeMason()
    const master = openMaster({
      target: await fake.target(),
      key: `${TEST_TESTER_KEY}\n`
    })
    await assert.rejects(secretsProjectOf(master), {
      name: 'Blocked',
      message: /^your tester key \(MASON_SECRETS_KEY\): it holds a character/
    })
    assert.deepEqual(fake.requests, [])
  })

  it('quotes nothing of an answer it cannot read, which can be a secret', async () => {
    const master = await answering(
      answerOf(200, '[{"id":7,"name":"IP_API","configs":[]}]'),
      answerOf(200, 'a-secret-not-in-json-0001')
    )
    await assert.rejects(
      fetchTestingSecrets({ master, project: SECRETS_PROJECT }, ['IP_API']),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.ok(!error.message.includes('a-secret-not-in-json-0001'))
        return true
      }
    )
  })

  it('blocks a pin mismatch', async () => {
    const fake = fakeMason()
    const master = await fake.master({
      key: TEST_TESTER_KEY,
      target: { pin: WRONG_PIN }
    })
    await assert.rejects(fetchTestingSecrets({ master }, ['IP_API']), {
      name: 'Blocked',
      message: /does not match the pin/
    })
    assert.deepEqual(fake.requests, [])
  })
})

describe('secretsProjectOf', () => {
  it("takes the one project the tester key's scopes show", async () => {
    const fake = fakeMason()
    assert.equal(await secretsProjectOf(await masterOf(fake)), SECRETS_PROJECT)
    assert.deepEqual(
      fake.requests.map(request => [request.path, request.authorization]),
      [['/api/v2/projects', `Bearer ${TEST_TESTER_KEY}`]]
    )
  })

  it('blocks a tester key that sees no project, or two, naming how many', async () => {
    const fake = fakeMason()
    const tester = fake.principals.get(TEST_TESTER_KEY)!
    tester.projects = []
    await assert.rejects(
      secretsProjectOf(await masterOf(fake)),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.equal(error.message, oneProject(0))
        return true
      }
    )
    tester.projects = [SECRETS_PROJECT, 'edge-react-gui']
    await assert.rejects(
      secretsProjectOf(await masterOf(fake)),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.equal(error.message, oneProject(2))
        return true
      }
    )
    assert.equal(
      oneProject(2),
      'the tester key (MASON_SECRETS_KEY) must be scoped to exactly the one Mason project that holds the testing secrets; it sees 2'
    )
    // The command that fetches stops there, before any list:
    const before = fake.requests.length
    await assert.rejects(
      fetchTestingSecrets({ master: await masterOf(fake) }, ['IP_API']),
      /it sees 2$/
    )
    assert.deepEqual(
      fake.requests.slice(before).map(request => request.path),
      ['/api/v2/projects']
    )
  })

  it('blocks 401 and 403, and answers any other failure as a harness fault', async () => {
    await assert.rejects(
      secretsProjectOf(await masterOf(fakeMason(), 'nobody')),
      /^Blocked: Mason refused your tester key \(MASON_SECRETS_KEY\) \(401\)$/
    )
    const noRead = fakeMason()
    noRead.principals.get(TEST_TESTER_KEY)!.permissions = ['secrets.read']
    await assert.rejects(
      secretsProjectOf(await masterOf(noRead)),
      /^Blocked: Mason answered 403 for the projects your tester key \(MASON_SECRETS_KEY\) sees on .*; it needs projects\.read$/
    )
    const faults: Array<[FakeFault, RegExp]> = [
      [answerOf(500, '{}'), /^Mason answered 500 for the projects /],
      [
        answerOf(200, '{"projects":{}}'),
        /^Mason's list of the projects .* sees is malformed: Expected an array/
      ],
      [answerOf(200, '[{"slug":"a"},null]'), /sees is malformed: /],
      [
        'drop',
        /^listing the projects .* on .* failed: .*(socket hang up|ECONNRESET)/
      ]
    ]
    for (const [fault, message] of faults) {
      const master = await answering(fault)
      await assert.rejects(secretsProjectOf(master), (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(error.message, message)
        return true
      })
    }
  })
})

describe('spaceKeyOf', () => {
  it('parses Space JSON onto a key, bucket, region and endpoint', () => {
    const space = spaceKeyOf(
      'TESTING_SPACE',
      spaceJson('TESTACCESS', 'test-space-secret-0001'),
      SECRETS_PROJECT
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
      /^Blocked: secret DEV_SPACE in Mason's fixture-project project is not Space JSON \(\{ accessKeyId, secretAccessKey, bucket, region \}\)$/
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
      assert.throws(
        () => spaceKeyOf('DEV_SPACE', value, SECRETS_PROJECT),
        notJson,
        value
      )
    const badBucket = 'Bad_Bucket'
    assert.throws(
      () =>
        spaceKeyOf(
          'DEV_SPACE',
          JSON.stringify({ ...full, bucket: badBucket }),
          SECRETS_PROJECT
        ),
      /names a bucket outside/
    )
    assert.throws(
      () =>
        spaceKeyOf(
          'DEV_SPACE',
          JSON.stringify({ ...full, region: 'x.y' }),
          SECRETS_PROJECT
        ),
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

describe('neededSecrets for a delivering stack', () => {
  it('names PUSH_FIREBASE_ADMIN only when the run or stack up makes a delivering stack', () => {
    assert.deepEqual(neededSecrets({ command: 'stack up', push: 'deliver' }), [
      'IP_API',
      'TESTING_SPACE',
      'PUSH_FIREBASE_ADMIN'
    ])
    assert.deepEqual(
      neededSecrets({ command: 'run', stack: 'up', push: 'deliver' }),
      ['TESTING_SPACE', 'IP_API', 'PUSH_FIREBASE_ADMIN']
    )
    // Capture-only, the default, and a stack the run only takes, fetch none:
    for (const options of [
      { command: 'stack up', push: 'capture' },
      { command: 'stack up' },
      { command: 'run', stack: 'up', push: 'capture' },
      { command: 'run', stack: 'up' },
      { command: 'run', stack: 'reuse', push: 'deliver' },
      { command: 'goldens', push: 'deliver' }
    ] as const)
      assert.ok(
        !neededSecrets(options).includes('PUSH_FIREBASE_ADMIN'),
        JSON.stringify(options)
      )
  })
})

describe('neededSecrets for funds', () => {
  const all = ['E2E_POOL_URL', 'E2E_POOL_KEY', 'E2E_ESCROW_SPACE']

  it('names the three for a funded run, and none of them for any other', () => {
    assert.deepEqual(neededSecrets({ command: 'run', funds: true }), [
      'TESTING_SPACE',
      ...all
    ])
    for (const options of [
      { command: 'run', funds: false },
      { command: 'run', stack: 'up', packs: true },
      { command: 'build', packs: true, funds: true },
      { command: 'goldens' },
      { command: 'stack up', funds: true }
    ] as const)
      assert.ok(
        !neededSecrets(options).some(name => all.includes(name)),
        JSON.stringify(options)
      )
  })

  it('names the three, and nothing else, for what opens the pool and the escrow', () => {
    assert.deepEqual(neededSecrets({ command: 'open funds' }), all)
  })
})

describe("the fund pool's secrets", () => {
  const PIN = `sha256//${Buffer.alloc(32, 9).toString('base64')}`
  const text = (over: object = {}): string =>
    JSON.stringify({
      url: 'https://pool.example.test:8443',
      pin: PIN,
      ...over
    })

  it('are parsed, and hidden with the host by itself', () => {
    for (const url of [
      'https://pool.example.test:8443',
      'https://pool.example.test:8443/'
    ])
      assert.deepEqual(poolUrlOf(text({ url })), {
        url: 'https://pool.example.test:8443',
        pin: PIN
      })
    for (const secret of [
      'https://pool.example.test:8443',
      'pool.example.test:8443',
      'pool.example.test',
      PIN,
      PIN.slice('sha256//'.length)
    ])
      assert.equal(hide(secret), '<hidden>')
    assert.equal(poolKeyOf('test-pool-key-0002'), 'test-pool-key-0002')
    assert.equal(hide('test-pool-key-0002'), '<hidden>')
  })

  it('are refused by the name and the field, with no value', () => {
    const refused = (value: string, why: string): void => {
      assert.throws(() => poolUrlOf(value), {
        name: 'Blocked',
        message: `secret E2E_POOL_URL is not the fund pool's { url, pin }: ${why}`
      })
    }
    for (const value of ['https://pool.example.test', 'null', '"text"'])
      refused(value, 'it is no JSON object')
    for (const value of ['[]', text({ url: undefined }), text({ url: [] })])
      refused(value, 'its url is no URL')
    refused(text({ url: 'pool.example.test' }), 'its url is no URL')
    for (const url of [
      'http://pool.example.test',
      'https://pool.example.test/fund',
      'https://pool.example.test/?a=1',
      'https://pool.example.test/#a',
      'https://somebody:word@pool.example.test',
      'file:///pool'
    ])
      refused(text({ url }), 'its url is not an https origin with no path')
    for (const pin of [
      undefined,
      7,
      // No text, though it reads as one:
      [PIN],
      PIN.slice('sha256//'.length),
      'sha256//',
      `sha256//${Buffer.alloc(31).toString('base64')}`,
      `${PIN}\n`,
      PIN.replace('sha256', 'sha1'),
      // The same bytes, not written as base64 writes them:
      PIN.replace(/.=$/, 'l=')
    ])
      refused(text({ pin }), 'its pin is not sha256// and 32 bytes of base64')
    // Also a value that is refused is hidden:
    refused(
      text({ url: 'http://other.example.test' }),
      'its url is not an https origin with no path'
    )
    assert.equal(hide('other.example.test'), '<hidden>')

    for (const key of ['', 'a key', 'a-key\n', 'cl\u00e9'])
      assert.throws(
        () => poolKeyOf(key),
        (error: Error) =>
          error.name === 'Blocked' &&
          error.message.startsWith('secret E2E_POOL_KEY is not a client key') &&
          (key === '' || !error.message.includes(key))
      )
  })

  it("hide the escrow's bucket, and no other Space's", async () => {
    const master = await masterOf(fakeMason())
    const secrets = testingSecrets({ master: () => master })
    const { bucket } = await secrets.space('E2E_ESCROW_SPACE')
    assert.equal(bucket, 'fixture-escrow')
    assert.equal(hide(bucket), '<hidden>')
    const testing = await secrets.space('TESTING_SPACE')
    assert.equal(hide(testing.bucket), testing.bucket)
    // Also when the bucket is refused:
    const refused = 'Fixture_Escrow'
    assert.throws(
      () =>
        spaceKeyOf(
          'E2E_ESCROW_SPACE',
          spaceJson('ESCROWACCESS', 'test-escrow-secret-0001', refused),
          SECRETS_PROJECT
        ),
      (error: Error) =>
        error.name === 'Blocked' && !error.message.includes(refused)
    )
    assert.equal(hide(refused), '<hidden>')
  })
})

describe('firebaseAdminOf', () => {
  it('parses the service account and hides its value and its secret fields', () => {
    const admin = firebaseAdminOf(TEST_SECRETS.PUSH_FIREBASE_ADMIN) as Record<
      string,
      string
    >
    assert.equal(admin.project_id, 'fixture-firebase')
    assert.equal(hide(TEST_SECRETS.PUSH_FIREBASE_ADMIN), '<hidden>')
    assert.equal(hide(`key ${admin.private_key}`), 'key <hidden>')
    // As a JSON string, the way a deploy script or a document would carry it:
    assert.equal(
      hide(`"private_key":${JSON.stringify(admin.private_key)}`),
      '"private_key":"<hidden>"'
    )
    assert.equal(hide(admin.private_key_id), '<hidden>')
    assert.equal(hide(admin.client_email), '<hidden>')
    assert.equal(hide(admin.client_id), '<hidden>')
    // The cert URL ends in the email, URL-encoded:
    assert.equal(
      hide(admin.client_x509_cert_url),
      'https://www.googleapis.com/robot/v1/metadata/x509/<hidden>'
    )
  })

  it('leaves its public fields visible, so a Firebase error can be read', () => {
    const admin = firebaseAdminOf(TEST_SECRETS.PUSH_FIREBASE_ADMIN) as Record<
      string,
      string
    >
    for (const name of [
      'type',
      'project_id',
      'auth_uri',
      'token_uri',
      'auth_provider_x509_cert_url',
      'universe_domain'
    ])
      assert.equal(hide(admin[name]), admin[name], name)
    const error = `POST https://fcm.googleapis.com/v1/projects/${admin.project_id}/messages:send: 403`
    assert.equal(hide(error), error)
  })

  it('refuses a value that is not a service account key, naming the field and no value', () => {
    const blocked = (value: string, why: string): void => {
      assert.throws(
        () => firebaseAdminOf(value),
        (error: Error) =>
          error.name === 'Blocked' &&
          error.message ===
            `secret PUSH_FIREBASE_ADMIN is not a Firebase service account's JSON key: ${why}`
      )
    }
    const fields = (changes: object): string =>
      JSON.stringify({ ...TEST_FIREBASE_ADMIN, ...changes })
    blocked('not json', 'it is not JSON')
    blocked('null', 'it is not a JSON object')
    blocked('"a string"', 'it is not a JSON object')
    blocked('[]', 'it is not a JSON object')
    blocked(fields({ private_key: undefined }), 'it has no private_key')
    blocked(fields({ client_email: '' }), 'it has no client_email')
    blocked(fields({ project_id: 7 }), 'it has no project_id')
    blocked(
      fields({ private_key: 'not-a-pem-0001' }),
      'its private_key is not a PEM private key (ERR_OSSL_UNSUPPORTED)'
    )
    const ec = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    }).privateKey
    blocked(
      fields({ private_key: ec }),
      'its private_key is not an RSA key (ec)'
    )
  })

  it('refuses a private key whose newlines were escaped once more, as a paste does', () => {
    const escaped = TEST_FIREBASE_ADMIN.private_key.replace(/\n/g, '\\n')
    assert.throws(
      () =>
        firebaseAdminOf(
          JSON.stringify({ ...TEST_FIREBASE_ADMIN, private_key: escaped })
        ),
      (error: Error) =>
        error.name === 'Blocked' &&
        error.message.startsWith(
          "secret PUSH_FIREBASE_ADMIN is not a Firebase service account's JSON key: its private_key is not a PEM private key"
        ) &&
        error.message.endsWith('; its newlines are escaped as \\n') &&
        !error.message.includes(escaped.split('\\n')[1])
    )
    // Unescaped, it is the RSA key the push server reads:
    assert.doesNotThrow(() =>
      firebaseAdminOf(JSON.stringify(TEST_FIREBASE_ADMIN))
    )
  })
})

describe('checkTestingSecrets', () => {
  it('answers present, missing and no default variant, names only', async () => {
    const fake = fakeMason()
    fake.secrets['fixture-project'] = fake.secrets['fixture-project'].filter(
      variant => variant.name !== 'IP_API' && variant.name !== 'DEV_SPACE'
    )
    fake.addSecret('IP_API', 'test-ip-limited-0001', { configs: ['ios'] })
    assert.deepEqual(
      await checkTestingSecrets(await masterOf(fake), SECRETS_PROJECT),
      [
        { name: 'TESTING_SPACE', state: 'present' },
        { name: 'DEV_SPACE', state: 'missing' },
        { name: 'IP_API', state: 'no default variant' },
        { name: 'PUSH_FIREBASE_ADMIN', state: 'present' },
        { name: 'E2E_POOL_URL', state: 'present' },
        { name: 'E2E_POOL_KEY', state: 'present' },
        { name: 'E2E_ESCROW_SPACE', state: 'present' }
      ]
    )
    // Only the list was read:
    assert.deepEqual(
      fake.requests.map(request => request.path),
      ['/api/v2/projects/fixture-project/secrets']
    )
    await assert.rejects(
      checkTestingSecrets(
        await answering(answerOf(403, '{}')),
        SECRETS_PROJECT
      ),
      TESTER_REFUSAL
    )
  })
})

describe('testingSecrets', () => {
  it('fetches each name once, resolving the tester key only when one is needed', async () => {
    const fake = fakeMason()
    const master = await masterOf(fake)
    let opened = 0
    const secrets = testingSecrets({
      master: () => {
        opened += 1
        return master
      }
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
    // The project once, two lists, two fetches: TESTING_SPACE was not
    // fetched again.
    assert.equal(fake.requests.length, 5)
    assert.equal(
      fake.requests.filter(request => request.path === '/api/v2/projects')
        .length,
      1
    )
    assert.equal(opened, 2)

    // With no tester key, only a name asks for one:
    const keyless = testingSecrets({
      master: () => {
        secretsKeyOf({})
        return master
      }
    })
    await assert.rejects(
      keyless.value('IP_API'),
      /^Blocked: no tester key: set MASON_SECRETS_KEY/
    )
    assert.deepEqual(await keyless.get([]), {})
  })
})
