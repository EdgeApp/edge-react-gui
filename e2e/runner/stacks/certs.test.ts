import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import acme from 'acme-client'

import { HarnessFault } from '../errors'
import { fakeMason, TEST_WORK_KEY } from '../test/fakeMason'
import { fakeAcme, fakeRelay, fakeSpaces, selfSignedPem } from '../test/fakes'
import {
  ACCOUNT_PATH,
  type CertContext,
  certPaths,
  covers,
  ensureCertificate,
  hostsOf,
  namesEveryHost,
  needsRenewal,
  storedCertificate
} from './certs'

const DAY = 24 * 3600 * 1000
const now = new Date('2026-12-01T10:00:00Z')
const NINE = [
  'login.p07.edgetest.co',
  'sync.p07.edgetest.co',
  'info.p07.edgetest.co',
  'change.p07.edgetest.co',
  'rates.p07.edgetest.co',
  'push.p07.edgetest.co',
  'referral.p07.edgetest.co',
  'logs.p07.edgetest.co',
  'control.p07.edgetest.co'
]
/** The hosts each pool name's certificate named before the logs server. */
const EIGHT = NINE.filter(host => !host.startsWith('logs.'))
/** The hosts each pool name's certificate named before the rates, push and referral servers. */
const FIVE = [
  'login.p07.edgetest.co',
  'sync.p07.edgetest.co',
  'info.p07.edgetest.co',
  'change.p07.edgetest.co',
  'control.p07.edgetest.co'
]

function setup(overrides: Partial<CertContext> = {}): {
  ctx: CertContext
  acme: ReturnType<typeof fakeAcme>
  s3: ReturnType<typeof fakeSpaces>
  relay: ReturnType<typeof fakeRelay>
  machine: string
  fetched: string[]
} {
  const mason = fakeMason()
  const machine = mason.addMachine(TEST_WORK_KEY).id
  const relay = fakeRelay(mason)
  const fake = fakeAcme(() => now)
  const s3 = fakeSpaces()
  const fetched: string[] = []
  const served = relay.fetchFn(
    async () => new Response('not here', { status: 404 })
  )
  const ctx: CertContext = {
    s3,
    spaceKey: { accessKey: 'TESTACCESS', secretKey: 'test-space-secret-0001' },
    bucket: 'fixture-bucket',
    now: () => now,
    say: () => undefined,
    remote: relay.relayFor(TEST_WORK_KEY)(machine),
    fetchFn: (async (input: any, init?: any) => {
      fetched.push(String(input))
      return await served(input, init)
    }) as typeof fetch,
    acmeFor: fake.acmeFor,
    pause: async () => undefined,
    challengeTries: 3,
    ...overrides
  }
  return { ctx, acme: fake, s3, relay, machine, fetched }
}

const store = (
  s3: ReturnType<typeof fakeSpaces>,
  name: string,
  cert: string
): void => {
  s3.objects.set(`fixture-bucket/${certPaths(name).cert}`, Buffer.from(cert))
  s3.objects.set(
    `fixture-bucket/${certPaths(name).key}`,
    Buffer.from('old key')
  )
}

describe('certificates', () => {
  it('renews under 30 days', () => {
    assert.equal(needsRenewal(new Date(now.getTime() + 31 * DAY), now), false)
    assert.equal(needsRenewal(new Date(now.getTime() + 29 * DAY), now), true)
  })

  it('names the nine hosts, and matches a one-label wildcard', () => {
    assert.deepEqual(hostsOf('p07'), NINE)
    assert.ok(covers('*.p07.edgetest.co', 'login.p07.edgetest.co'))
    assert.ok(covers('LOGIN.p07.edgetest.co', 'login.p07.edgetest.co'))
    assert.equal(covers('*.p07.edgetest.co', 'a.b.p07.edgetest.co'), false)
    assert.equal(covers('*.p08.edgetest.co', 'login.p07.edgetest.co'), false)
    assert.equal(covers('*.p07.edgetest.co', 'p07.edgetest.co'), false)
    assert.ok(namesEveryHost({ commonName: '*.p07.edgetest.co' }, 'p07'))
    assert.ok(namesEveryHost({ altNames: NINE }, 'p07'))
    assert.equal(namesEveryHost({ altNames: NINE.slice(0, 8) }, 'p07'), false)
    // A certificate from before the logs server names every host but logs:
    assert.equal(namesEveryHost({ altNames: EIGHT }, 'p07'), false)
    assert.equal(namesEveryHost({ altNames: FIVE }, 'p07'), false)
  })

  it('issues through HTTP-01 on the machine, naming exactly the nine hosts, into the bucket', async () => {
    const { ctx, acme: fake, s3, relay, machine, fetched } = setup()
    const cert = await ensureCertificate(ctx, 'p07')
    assert.equal(fake.issued, 1)
    assert.deepEqual(fake.priorities, [['http-01']])
    // The request, and the certificate, name exactly the nine hosts:
    assert.deepEqual([...fake.requested[0]].sort(), [...NINE].sort())
    const info = acme.crypto.readCertificateInfo(cert.cert)
    assert.deepEqual([...info.domains.altNames].sort(), [...NINE].sort())
    assert.ok(s3.objects.has(`fixture-bucket/${certPaths('p07').cert}`))
    assert.ok(s3.objects.has(`fixture-bucket/${certPaths('p07').key}`))
    assert.ok(s3.objects.has(`fixture-bucket/${ACCOUNT_PATH}`))
    assert.ok(cert.notAfter.getTime() > now.getTime() + 80 * DAY)
    // Caddy first served :80 alone, from the challenge directory:
    const caddyfile = relay.files.get(machine)?.get('/etc/caddy/Caddyfile')
    assert.match(
      caddyfile ?? '',
      /^:80 \{\n\troot \* \/var\/lib\/edge-e2e\/acme\n\tfile_server\n\}/m
    )
    assert.doesNotMatch(caddyfile ?? '', /443|tls /)
    // Each token was written, checked from here, and removed:
    const commands = relay.calls
      .filter(call => call.command != null)
      .map(call => call.command!)
    const writes = commands.filter(command =>
      command.startsWith('umask 022 && cat > ')
    )
    const removes = commands.filter(command => command.startsWith('rm -f'))
    assert.equal(writes.length, 9)
    assert.equal(removes.length, 9)
    assert.deepEqual(
      fetched.map(url => new URL(url).host).sort(),
      [...NINE].sort()
    )
    assert.ok(fetched.every(url => url.startsWith('http://')))
    assert.deepEqual(
      [...(relay.files.get(machine)?.keys() ?? [])].filter(path =>
        path.includes('acme-challenge')
      ),
      []
    )
    // No DNS call: nothing but the machine and the challenge URLs was reached.
    assert.ok(
      relay.calls.every(
        call =>
          call.file === '/fake/mason-cli/bin/mason' && call.machine === machine
      )
    )
  })

  it('reuses a stored certificate with time left naming every host, wildcard ones too, and the account key', async () => {
    const { ctx, acme: fake, s3, relay } = setup()
    await ensureCertificate(ctx, 'p07')
    await ensureCertificate(ctx, 'p07')
    assert.equal(fake.issued, 1)
    store(
      s3,
      'p01',
      selfSignedPem('*.p01.edgetest.co', new Date(now.getTime() + 60 * DAY))
    )
    relay.calls.length = 0
    const wildcard = await ensureCertificate(ctx, 'p01')
    assert.equal(fake.issued, 1)
    assert.equal(wildcard.key, 'old key')
    assert.equal(relay.calls.length, 0)
    await ensureCertificate(ctx, 'p08')
    assert.equal(fake.accountKeys[0], fake.accountKeys[1])
    const stored = await storedCertificate(ctx, 'p08')
    assert.equal(stored?.coversHosts, true)
  })

  it('renews a stored certificate near its end, and replaces one that misses a host', async () => {
    const { ctx, acme: fake, s3 } = setup()
    store(
      s3,
      'p07',
      selfSignedPem('*.p07.edgetest.co', new Date(now.getTime() + 10 * DAY))
    )
    await ensureCertificate(ctx, 'p07')
    assert.equal(fake.issued, 1)
    store(
      s3,
      'p08',
      selfSignedPem(
        'login.p08.edgetest.co',
        new Date(now.getTime() + 60 * DAY),
        ['login.p08.edgetest.co', 'sync.p08.edgetest.co']
      )
    )
    const lines: string[] = []
    await ensureCertificate({ ...ctx, say: line => lines.push(line) }, 'p08')
    assert.equal(fake.issued, 2)
    assert.ok(lines.some(line => line.includes('does not name them all')))
  })

  it('re-issues a stored five-host certificate, from before the rates, push and referral hosts', async () => {
    const { ctx, acme: fake, s3 } = setup()
    store(
      s3,
      'p07',
      selfSignedPem(
        'login.p07.edgetest.co',
        new Date(now.getTime() + 60 * DAY),
        FIVE
      )
    )
    const stored = await storedCertificate(ctx, 'p07')
    assert.equal(stored?.coversHosts, false)
    const cert = await ensureCertificate(ctx, 'p07')
    assert.equal(fake.issued, 1)
    assert.deepEqual([...fake.requested[0]].sort(), [...NINE].sort())
    assert.notEqual(cert.key, 'old key')
  })

  it('refuses a name outside the pool', async () => {
    const { ctx } = setup()
    await assert.rejects(ensureCertificate(ctx, 'p99'), /not a pool name/)
  })

  it('fails as a harness error when a challenge never answers from here, and refuses a strange token', async () => {
    const { ctx } = setup({
      fetchFn: (async () => {
        throw new Error('ECONNREFUSED')
      }) as typeof fetch
    })
    await assert.rejects(ensureCertificate(ctx, 'p07'), (error: Error) => {
      assert.ok(error instanceof HarnessFault)
      assert.match(error.message, /never answered its challenge from here/)
      return true
    })
    const odd = setup({
      acmeFor: () => ({
        auto: async options => {
          await options.challengeCreateFn(
            { identifier: { value: 'login.p07.edgetest.co' } },
            { token: '../../etc/passwd' },
            'x'
          )
          return ''
        }
      })
    })
    await assert.rejects(
      ensureCertificate(odd.ctx, 'p07'),
      /token we cannot use/
    )
  })

  it('stops when Caddy cannot be started for the challenge', async () => {
    const { ctx, relay } = setup()
    relay.sshAnswers.push({
      match: 'systemctl restart caddy',
      result: { code: 1, stderr: 'caddy failed' }
    })
    await assert.rejects(
      ensureCertificate(ctx, 'p07'),
      /starting the challenge site failed/
    )
  })
})
