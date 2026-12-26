import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, before, describe, it } from 'node:test'

import { Blocked } from '../errors'
import { machinesClient } from '../machines'
import { forgetAll, hide } from '../redact'
import {
  type FakeMachine,
  type FakeMason,
  fakeMason,
  TEST_FIREBASE_ADMIN,
  TEST_FIREBASE_KEY_LINE,
  TEST_WORK_KEY,
  testTarget,
  WORK_PERMISSIONS
} from '../test/fakeMason'
import {
  addPool,
  fakeAcme,
  type FakeRelay,
  fakeRelay,
  fakeSpaces,
  type FakeStack,
  fakeStack,
  guiCheckout,
  lookupIn,
  type ServerRepo,
  serverRepo,
  testConfig
} from '../test/fakes'
import { checkoutCaptchaPath } from './captcha'
import { certPaths } from './certs'
import { imageNameOf, imageScriptOf } from './image'
import { IMAGE_LABEL, nameLabelOf, STACK_LABEL } from './names'
import {
  checkCheckout,
  down,
  guardMachines,
  handleOf,
  handlePath,
  LEFTOVER_MS,
  leftoverMsOf,
  noStackKeys,
  readApiKeys,
  readHandle,
  reap,
  stackApiKeysOf,
  type StackContext,
  stackImage,
  stackMachine,
  type StackRecord,
  status,
  up,
  type UpOptions
} from './pool'
import { HANDLE_FILE } from './settings/layout'

const KEY_A = TEST_WORK_KEY
const KEY_B = 'test-work-key-b-0002'
const NOW = new Date('2026-12-01T10:00:00Z')
const HOUR = 3600 * 1000

let repo: ServerRepo
before(() => {
  repo = serverRepo()
})
afterEach(() => {
  forgetAll()
})

interface World {
  mason: FakeMason
  relay: FakeRelay
  stack: FakeStack
  s3: ReturnType<typeof fakeSpaces>
  /** A client of `key`'s, with its own empty cache. */
  ctxFor: (key: string, overrides?: Partial<StackContext>) => StackContext
  ctx: StackContext
  options: UpOptions
  lines: string[]
  image: string
}

function world(overrides: Partial<StackContext> = {}): World {
  const mason = fakeMason()
  addPool(mason)
  mason.principals.set(KEY_B, {
    permissions: WORK_PERMISSIONS,
    projects: ['edge-react-gui']
  })
  const relay = fakeRelay(mason)
  const stack = fakeStack()
  const s3 = fakeSpaces()
  const lines: string[] = []
  const acme = fakeAcme(() => NOW)
  const gui = guiCheckout()
  // The image is available, unless a test takes it away:
  const image = imageNameOf(
    repo.serversJsonText,
    imageScriptOf(repo.servers),
    'fixture-1-fixture-account'
  )
  mason.snapshots.push({
    id: 'snap-image',
    name: image,
    machine: 'tm-aaaaaaaaaa',
    region: 'fixture-1',
    regions: ['fixture-1'],
    state: 'available',
    mode: 'stop',
    steps: []
  })
  const ctxFor = (
    key: string,
    more: Partial<StackContext> = {}
  ): StackContext => {
    const config = testConfig()
    const home = mkdtempSync(join(tmpdir(), 'edge-e2e-pool-'))
    return {
      machines: machinesClient({
        master: mason.open({ target: testTarget({ key }) }),
        sleep: async () => undefined,
        pollMs: 0
      }),
      relayFor: relay.relayFor(key),
      source: 'MASON_API_KEY',
      s3,
      spaceKey: {
        accessKey: 'TESTACCESS',
        secretKey: 'test-space-secret-0001'
      },
      bucket: 'fixture-bucket',
      config,
      exec: relay.exec,
      cache: repo.cache(config.cacheDir),
      servers: repo.servers,
      serversJsonText: repo.serversJsonText,
      say: line => lines.push(hide(line)),
      now: () => NOW,
      suffix: () => 'a1b2',
      pause: async () => undefined,
      pollTries: 5,
      confirmTries: 3,
      host: 'bench',
      fetchFn: relay.fetchFn(stack.fetchFn),
      lookup: lookupIn(mason),
      acmeFor: acme.acmeFor,
      stacksDir: join(home, 'stacks'),
      logsDir: join(home, 'stack-logs'),
      scratchDir: () => mkdtempSync(join(tmpdir(), 'edge-e2e-pack-')),
      leftoverMs: LEFTOVER_MS,
      ...overrides,
      ...more
    }
  }
  const options: UpOptions = {
    identifier: 'jon_fixLogin',
    checkout: gui.path,
    ipApiKey: 'test-ip-api-key-0001',
    apiKeys: readApiKeys(gui.apiKeysPath)
  }
  return {
    mason,
    relay,
    stack,
    s3,
    ctxFor,
    ctx: ctxFor(KEY_A),
    options,
    lines,
    image
  }
}

const NOT_AMONG = (id: string): RegExp =>
  new RegExp(
    `^no stack ${id} among the machines of your work key \\(MASON_API_KEY\\): a stack is reached only with the key that brought it up\\. One you lost ends at its TTL; an admin can destroy it sooner \\(mason machine destroy <tm-id>\\)$`
  )

const blockedWith = (pattern: RegExp) => (error: Error) => {
  assert.ok(error instanceof Blocked, String(error))
  assert.match(error.message, pattern)
  return true
}

/** The ssh commands the relay ran, in order. */
const commands = (w: World): string[] =>
  w.relay.calls.filter(call => call.command != null).map(call => call.command!)

/** A machine of `owner`'s, as the fake holds it. */
const machineOf = (
  w: World,
  owner: string,
  fields: Partial<FakeMachine>
): FakeMachine => w.mason.addMachine(owner, fields)

describe('stack up', () => {
  it('brings a stack up on the lowest free pair, writes the handle last, and down again', async () => {
    const w = world()
    const record = await up(w.ctx, w.options)

    assert.equal(record.id, 'e2e-jon_fixLogin-20261201-100000-a1b2')
    assert.equal(record.name, 'p01')
    assert.equal(record.version, 3)
    // The stack's own pairs, made for this stack alone:
    for (const role of ['harness', 'cli'] as const) {
      assert.match(record.apiKeys[role].apiKey, /^[0-9a-f]{64}$/)
      assert.match(record.apiKeys[role].apiSecret, /^[0-9a-f]{64}$/)
      assert.notEqual(record.apiKeys[role].apiKey, w.options.apiKeys.app.apiKey)
    }
    assert.notEqual(record.apiKeys.harness.apiKey, record.apiKeys.cli.apiKey)
    assert.deepEqual(record.hosts, {
      login: 'https://login.p01.edgetest.co',
      sync: 'https://sync.p01.edgetest.co',
      info: 'https://info.p01.edgetest.co',
      change: 'https://change.p01.edgetest.co',
      rates: 'https://rates.p01.edgetest.co',
      push: 'https://push.p01.edgetest.co',
      referral: 'https://referral.p01.edgetest.co',
      logs: 'https://logs.p01.edgetest.co',
      control: 'https://control.p01.edgetest.co'
    })
    assert.equal(Object.keys(record.hosts).length, 9)
    assert.equal(record.control.url, 'https://control.p01.edgetest.co')
    assert.deepEqual(
      { port: record.couch.port, user: record.couch.user },
      { port: 5984, user: 'admin' }
    )
    assert.equal(record.commits.control, 'c0de'.repeat(10))

    // The machine: the work key's, from the image, on p01's pair, labelled,
    // with the TTL, the minimums, the purpose and the init script:
    const [machine] = w.mason.machines
    assert.equal(record.machine, machine.id)
    assert.equal(machine.owner, KEY_A)
    assert.deepEqual(machine.request, {
      fromSnapshot: w.image,
      addressPairName: '*.p01.edgetest.co',
      labels: [STACK_LABEL, record.id, nameLabelOf('p01')],
      ttlMinutes: 1440,
      minCores: 4,
      minMemoryGb: 8,
      purpose: `edge-e2e stack ${record.id} on p01, from bench`,
      initScript: machine.request.initScript
    })
    assert.match(machine.request.initScript, /^#!\/bin\/bash\n/)
    assert.match(
      machine.request.initScript,
      /ufw allow proto tcp from "\$\{SSH_CLIENT%% \*\}" to any port 22/
    )
    assert.doesNotMatch(machine.request.initScript, /6984/)
    assert.equal(
      w.mason.pairs.find(pair => pair.name === '*.p01.edgetest.co')?.machine,
      machine.id
    )

    // The certificate is in the bucket, naming the nine hosts:
    assert.ok(w.s3.objects.has(`fixture-bucket/${certPaths('p01').cert}`))

    // The deploy came on stdin and carried the stack's own settings; the
    // info defaults were read on the machine, not from the module cache:
    const deploy =
      w.relay.calls.find(
        call => call.command?.includes('e2e-deploy.sh') === true
      )?.input ?? ''
    assert.match(deploy, /"publicUri": "https:\/\/login\.p01\.edgetest\.co"/)
    assert.match(deploy, /"ipApiKey": "test-ip-api-key-0001"/)
    assert.match(deploy, /"https:\/\/sync\.p01\.edgetest\.co": true/)
    assert.doesNotMatch(deploy, /sync\.example\.com/)
    assert.doesNotMatch(deploy, /rates\.example\.com/)
    assert.match(deploy, /"https:\/\/rates\.p01\.edgetest\.co": \{/)
    // The checkout's own fixed rates (none: the built-in default):
    assert.ok(w.lines.includes('Fixed rates: the built-in default.'))
    assert.match(
      deploy,
      /"fixedRates": \{\n {4}"default": 10000,\n {4}"overrides": \[\]\n {2}\}/
    )
    assert.match(deploy, /"defaultFixedRates": \{\n {6}"default": 10000,/)
    // The CAPTCHA modes: the login server's first settings are `off`'s, and
    // the control server holds all six:
    assert.match(
      deploy,
      /"ipValidationBypass": \[\],\n {2}"challengeCreationsPerSecond": \{\n {4}"altcha": 1000000000\n/
    )
    assert.match(deploy, /"captcha": \{\n {4}"off": \{/)
    assert.match(deploy, /\n {4}"procaptcha-fail": \{/)
    assert.match(deploy, /"captureOnly": true/)
    assert.match(deploy, /reverse_proxy 127\.0\.0\.1:8040/)
    assert.doesNotMatch(deploy, /couch\.p01|6984/)
    assert.ok(
      commands(w).includes(
        'cat /srv/edge-e2e/info/src/defaultJson/dbInfo/edgeServersInternal.json'
      )
    )
    assert.ok(!existsSync(join(w.ctx.config.cacheDir, 'edge-info-server.git')))

    // The control server and worlds went up by rsync, to <id>@<id>:
    const rsyncs = w.relay.calls
      .filter(call => call.file === 'rsync')
      .map(call => call.args[call.args.length - 1])
    assert.deepEqual(rsyncs, [
      `${machine.id}@${machine.id}:/srv/edge-e2e/control/e2e/stack/`,
      `${machine.id}@${machine.id}:/srv/edge-e2e/worlds/`
    ])

    // Keys registered after health, then health, then the baseline:
    const paths = w.stack.requests.map(
      item =>
        `${item.method} ${new URL(item.url).host.split('.')[0]}${
          new URL(item.url).pathname
        }`
    )
    const answering = [
      'GET login/',
      'GET sync/',
      'GET info/',
      'GET change/',
      'GET rates/',
      'GET push/',
      'GET referral/',
      'GET logs/'
    ]
    assert.deepEqual(paths, [
      'GET control/health',
      ...answering,
      'POST control/login/api-keys',
      'POST control/login/api-keys',
      'POST control/login/api-keys',
      'GET control/health',
      ...answering,
      'POST login/api/v2/login/create',
      'POST login/api/v2/login/delete'
    ])

    // The keys registered are the fixture's app pair and the stack's own
    // two, and the baseline check signs with the harness one:
    assert.deepEqual(
      w.stack.requests
        .filter(item => item.url.endsWith('/login/api-keys'))
        .map(({ body }) => ({
          apiKey: body.apiKey,
          apiSecret: body.apiSecret
        })),
      [w.options.apiKeys.app, record.apiKeys.harness, record.apiKeys.cli]
    )
    const baseline = w.stack.requests.filter(item =>
      item.url.includes('/api/v2/login/')
    )
    assert.equal(baseline.length, 2)
    for (const { authorization } of baseline)
      assert.equal(
        authorization?.split(' ').slice(0, 2).join(' '),
        `HMAC ${record.apiKeys.harness.apiKey}`
      )

    // The handle is written on the machine last, 0600, then copied here 0600:
    const all = commands(w)
    const handleWrite = all.findIndex(command =>
      command.includes(`cat > ${HANDLE_FILE}.new`)
    )
    assert.equal(handleWrite, all.length - 1)
    assert.match(all[handleWrite], /umask 077 .*chmod 600/)
    const onMachine: StackRecord = JSON.parse(
      w.relay.files.get(machine.id)?.get(HANDLE_FILE) ?? '{}'
    )
    assert.deepEqual(onMachine, record)
    const local = handlePath(w.ctx, record.id)
    assert.equal(statSync(local).mode & 0o777, 0o600)
    assert.deepEqual(JSON.parse(readFileSync(local, 'utf8')), record)
    assert.ok(
      w.lines.includes(`${record.id} is up on p01. Handle: ${local}`),
      w.lines.join('\n')
    )

    // Nothing printed, and no argument, holds a secret:
    for (const secret of [
      record.couch.password,
      record.control.token,
      record.apiKeys.harness.apiSecret,
      record.apiKeys.cli.apiSecret,
      'test-ip-api-key-0001'
    ]) {
      for (const line of w.lines)
        assert.ok(!line.includes(secret), `a line leaked a secret: ${line}`)
      for (const call of w.relay.calls)
        assert.ok(
          !call.args.join(' ').includes(secret),
          'a secret reached argv'
        )
    }

    // Down: the logs, the machine (its pair freed), confirmed, the copy gone:
    await down(w.ctx, record.id)
    assert.equal(machine.state, 'destroyed')
    assert.equal(
      w.mason.pairs.find(pair => pair.name === '*.p01.edgetest.co')?.state,
      'free'
    )
    for (const log of [
      'login',
      'sync',
      'info',
      'change',
      'rates',
      'push',
      'referral',
      'logs',
      'push-publish',
      'push-price-level',
      'push-price-change',
      'control'
    ])
      assert.ok(existsSync(join(w.ctx.logsDir, record.id, `${log}.log`)), log)
    assert.ok(
      w.lines.some(line => line.startsWith("Copied 13 of the stack's 13 logs")),
      w.lines.join('\n')
    )
    assert.ok(!existsSync(local))
    assert.ok(
      w.lines.includes(
        `${record.id} is down: ${machine.id} destroyed; p01 is free.`
      )
    )
    // No snapshot is deleted, and nothing asks for ?all:
    assert.ok(
      !w.mason.requests.some(
        request =>
          request.path.includes('all=') ||
          (request.method === 'DELETE' && request.path.includes('snapshot'))
      )
    )
  })

  /** The machines asked for, by the requests Mason met. */
  const asked = (w: World): number =>
    w.mason.requests.filter(
      request =>
        request.method === 'POST' && request.path === '/api/v2/test-machines'
    ).length

  it('tells its id before it makes a machine', async () => {
    const w = world()
    const ids: Array<[string, number]> = []
    const record = await up(w.ctx, {
      ...w.options,
      onId: id => {
        ids.push([id, asked(w)])
      }
    })
    assert.deepEqual(ids, [[record.id, 0]])
  })

  it('makes no machine once its signal is aborted', async () => {
    const w = world()
    const stop = new AbortController()
    await assert.rejects(
      up(w.ctx, {
        ...w.options,
        onId: () => {
          stop.abort(new Error('stopped'))
        },
        signal: stop.signal
      }),
      /^Error: stopped$/
    )
    assert.equal(asked(w), 0)
  })

  it('takes down a machine whose creation was in flight when its signal is aborted', async () => {
    const w = world()
    const stop = new AbortController()
    const original = w.mason.answer
    w.mason.answer = async request => {
      const answer = await original(request)
      if (
        request.method === 'POST' &&
        request.url.pathname === '/api/v2/test-machines'
      ) {
        // The machine is made; its answer has yet to arrive:
        stop.abort(new Error('stopped'))
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      return answer
    }
    await assert.rejects(
      up(w.ctx, { ...w.options, signal: stop.signal }),
      /^Error: stopped$/
    )
    assert.equal(asked(w), 1)
    assert.deepEqual(
      w.mason.machines.map(machine => machine.state),
      ['destroyed']
    )
    assert.equal(
      w.mason.pairs.find(pair => pair.name === '*.p01.edgetest.co')?.state,
      'free'
    )
  })

  it('ends a bring-up that is waiting when its signal is aborted, and takes its machine down', async () => {
    const stop = new AbortController()
    const w = world({
      lookup: async () => {
        stop.abort(new Error('stopped'))
        await new Promise<void>(() => {})
        return undefined
      }
    })
    await assert.rejects(
      up(w.ctx, { ...w.options, signal: stop.signal }),
      /^Error: stopped$/
    )
    assert.deepEqual(
      w.mason.machines.map(machine => machine.state),
      ['destroyed']
    )
    assert.ok(!commands(w).some(command => command.includes(HANDLE_FILE)))
  })

  it('reaps first, among the caller own machines only', async () => {
    const w = world()
    const leftover = machineOf(w, KEY_A, {
      labels: [STACK_LABEL, 'e2e-old-20261201-070000'],
      createdAt: NOW.getTime() - 3 * HOUR
    })
    const others = machineOf(w, KEY_B, {
      labels: [STACK_LABEL, 'e2e-theirs-20261201-070000'],
      createdAt: NOW.getTime() - 3 * HOUR
    })
    await up(w.ctx, w.options)
    assert.equal(leftover.state, 'destroying')
    assert.equal(others.state, 'ready')
    const reapIndex = w.mason.requests.findIndex(
      request => request.method === 'DELETE'
    )
    const createIndex = w.mason.requests.findIndex(
      request =>
        request.method === 'POST' && request.path === '/api/v2/test-machines'
    )
    assert.ok(reapIndex >= 0 && reapIndex < createIndex)
  })

  it('takes --name, and --ttl', async () => {
    const w = world()
    const record = await up(w.ctx, {
      ...w.options,
      name: 'p05',
      ttlMinutes: 15
    })
    assert.equal(record.name, 'p05')
    assert.equal(w.mason.machines[0].request.ttlMinutes, 15)
    assert.equal(
      w.mason.machines[0].request.addressPairName,
      '*.p05.edgetest.co'
    )
  })

  it('moves to the next name on a 422 for a pair another caller took first', async () => {
    const w = world()
    const original = w.mason.answer
    let raced = false
    w.mason.answer = async request => {
      if (
        !raced &&
        request.method === 'POST' &&
        request.url.pathname === '/api/v2/test-machines'
      ) {
        raced = true
        const pair = w.mason.pairs[0]
        const theirs = w.mason.addMachine(KEY_B, {
          labels: [STACK_LABEL, 'e2e-b-20261201-095959']
        })
        pair.state = 'assigned'
        pair.machine = theirs.id
      }
      return await original(request)
    }
    const record = await up(w.ctx, w.options)
    assert.equal(record.name, 'p02')
    assert.ok(
      w.lines.includes('Another caller took p01 first; trying the next name.')
    )
  })

  it('blocks a held --name, naming the holder as yours (with its stack id) or not (machine id only)', async () => {
    const w = world()
    const mine = await up(w.ctx, { ...w.options, name: 'p01' })
    const before = w.mason.machines.length
    await assert.rejects(
      up(w.ctx, { ...w.options, name: 'p01' }),
      blockedWith(new RegExp(`^p01 is held by your stack ${mine.id}$`))
    )
    await assert.rejects(
      up(w.ctxFor(KEY_B), { ...w.options, name: 'p01' }),
      blockedWith(
        new RegExp(`^p01 is held by machine ${mine.machine}, not yours$`)
      )
    )
    assert.equal(w.mason.machines.length, before)
    // A --name another caller takes between the check and the create:
    const original = w.mason.answer
    w.mason.answer = async request => {
      if (
        request.method === 'POST' &&
        request.url.pathname === '/api/v2/test-machines'
      ) {
        const pair = w.mason.pairs[2]
        const theirs = w.mason.addMachine(KEY_B, { labels: [STACK_LABEL] })
        pair.state = 'assigned'
        pair.machine = theirs.id
      }
      return await original(request)
    }
    await assert.rejects(
      up(w.ctx, { ...w.options, name: 'p03' }),
      blockedWith(/^p03 is held by machine tm-[a-z2-7]{10}, not yours$/)
    )
  })

  it('blocks a --name Mason has not imported, and a pending one', async () => {
    const w = world()
    w.mason.pairs.splice(3, 1)
    await assert.rejects(
      up(w.ctx, { ...w.options, name: 'p04' }),
      blockedWith(
        /^p04 is not imported into Mason's address pairs \(\*\.p04\.edgetest\.co\)/
      )
    )
    w.mason.pairs[4].state = 'invalid'
    w.mason.pairs[4].reason = 'the A record moved'
    await assert.rejects(
      up(w.ctx, { ...w.options, name: 'p06' }),
      blockedWith(/^p06 is invalid: the A record moved$/)
    )
    await assert.rejects(
      up(w.ctx, { ...w.options, name: 'p99' }),
      blockedWith(/not a pool name \(p01 … p32\)/)
    )
  })

  it('blocks when no pair is free, naming each holder', async () => {
    const w = world()
    const mine = machineOf(w, KEY_A, {
      labels: [STACK_LABEL, 'e2e-mine-20261201-095000'],
      createdAt: NOW.getTime()
    })
    for (const [i, pair] of w.mason.pairs.entries()) {
      pair.state = 'assigned'
      pair.machine =
        i === 0
          ? mine.id
          : `tm-${'b'.repeat(9)}${'abcdefghijklmnopqrstuvwxyz234567'[i]}`
    }
    w.mason.pairs.splice(31, 1)
    await assert.rejects(
      up(w.ctx, w.options),
      blockedWith(
        new RegExp(
          `^no free pool name: p01 your stack e2e-mine-20261201-095000 \\(machine ${mine.id}\\), p02 machine tm-b{9}b, .*p31 machine tm-b{9}6, p32 not imported$`
        )
      )
    )
  })

  it('runs down on any failure: a failed deploy destroys the machine and frees the pair', async () => {
    const w = world()
    w.relay.sshAnswers.push({
      match: 'e2e-deploy.sh',
      result: { code: 1, stdout: 'unit edge-e2e-login is not active\n' }
    })
    await assert.rejects(up(w.ctx, w.options), /the deploy failed \(exit 1\)/)
    assert.equal(w.mason.machines[0].state, 'destroyed')
    assert.equal(w.mason.pairs[0].state, 'free')
    assert.ok(w.lines.some(line => line.startsWith('up failed')))
    assert.ok(!commands(w).some(command => command.includes(HANDLE_FILE)))
  })

  it('fails, and comes down, when the stack never becomes healthy, the baseline fails or the name never resolves', async () => {
    const sick = world()
    sick.stack.unitState = 'failed'
    await assert.rejects(up(sick.ctx, sick.options), /never became healthy/)
    assert.equal(sick.mason.machines[0].state, 'destroyed')
    const baseline = world()
    baseline.stack.loginStatus = 6
    await assert.rejects(
      up(baseline.ctx, baseline.options),
      /\/api\/v2\/login\/create answered status 6/
    )
    assert.equal(baseline.mason.machines[0].state, 'destroyed')
    const lost = world({ lookup: async () => undefined })
    await assert.rejects(
      up(lost.ctx, lost.options),
      /control\.p01\.edgetest\.co never resolved to 192\.0\.2\.1/
    )
    assert.equal(lost.mason.machines[0].state, 'destroyed')
  })

  it('comes down after a machine that fails its init script', async () => {
    const w = world()
    w.mason.machineSteps = ['initializing', 'init-failed']
    await assert.rejects(up(w.ctx, w.options), /init-failed/)
    // make() destroys a machine that failed its init; the pair is free:
    assert.equal(w.mason.machines[0].state, 'destroying')
    assert.equal(w.mason.pairs[0].state, 'free')
  })

  it('waits for the relay, and marks the control commit dirty', async () => {
    const w = world()
    w.relay.sshFailures = 2
    w.relay.dirtyCheckout = true
    const record = await up(w.ctx, w.options)
    assert.equal(record.commits.control, `${'c0de'.repeat(10)}-dirty`)
    assert.equal(commands(w).filter(command => command === 'true').length, 3)
  })

  it('rebuilds a server at another ref, reads its info defaults from the upload, and records its commit', async () => {
    const w = world()
    w.stack.commits = { info: repo.branchCommit }
    const record = await up(w.ctx, {
      ...w.options,
      refs: { info: 'jon/infoChange' }
    })
    assert.equal(record.commits.info, repo.branchCommit)
    const deploy =
      w.relay.calls.find(
        call => call.command?.includes('e2e-deploy.sh') === true
      )?.input ?? ''
    assert.match(deploy, /# info: edge-info-server/)
    assert.doesNotMatch(deploy, /# login: edge-login-server/)
    assert.ok(
      w.relay.calls.some(
        call =>
          call.args[0] === 'scp' &&
          String(call.args[2]).endsWith(':/root/e2e-src/info.tar.gz')
      )
    )
    assert.equal(
      w.relay.calls.find(
        call => call.command?.includes('info.tar.gz.commit') === true
      )?.input,
      `${repo.branchCommit}\n`
    )
    assert.ok(
      commands(w).includes(
        'tar -xzOf /root/e2e-src/info.tar.gz src/defaultJson/dbInfo/edgeServersInternal.json'
      )
    )
  })

  it('blocks before making anything: an unknown ref, a checkout without the control server', async () => {
    const w = world()
    await assert.rejects(
      up(w.ctx, { ...w.options, refs: { login: 'no/suchBranch' } }),
      { name: 'Blocked' }
    )
    await assert.rejects(
      up(w.ctx, { ...w.options, checkout: tmpdir() }),
      /has no e2e\/stack\/server\.js/
    )
    assert.equal(w.mason.machines.length, 0)
  })

  it("takes --fixed-rates over the checkout's fixedRates.json, which wins over the built-in default", async () => {
    const own = { default: 20000, overrides: [] }
    const flag = {
      default: 30000,
      overrides: [
        { rate: 60000, pluginId: 'bitcoin' },
        { rate: 0.9, fiatCurrency: 'iso:EUR' }
      ]
    }
    const deployOf = (w: World): any => {
      const text =
        w.relay.calls.find(
          call => call.command?.includes('e2e-deploy.sh') === true
        )?.input ?? ''
      // The rates server's config and the control server's, as written:
      const rates =
        /cat > \/srv\/edge-e2e\/rates\/serverConfig\.json <<'(E2E_EOF_\d+)'\n([\s\S]*?)\n\1\n/.exec(
          text
        )
      const control =
        /cat > \/etc\/edge-e2e\/control\.json <<'(E2E_EOF_\d+)'\n([\s\S]*?)\n\1\n/.exec(
          text
        )
      return {
        rates: JSON.parse(rates?.[2] ?? '{}'),
        control: JSON.parse(control?.[2] ?? '{}')
      }
    }

    // The checkout's own file:
    const a = world()
    writeFileSync(
      join(a.options.checkout, 'e2e', 'fixtures', 'stack', 'fixedRates.json'),
      JSON.stringify(own)
    )
    await up(a.ctx, a.options)
    const fromCheckout = deployOf(a)
    assert.deepEqual(fromCheckout.rates.fixedRates, own)
    assert.deepEqual(fromCheckout.control.rates.defaultFixedRates, own)
    assert.ok(
      a.lines.some(line =>
        /^Fixed rates: .*e2e\/fixtures\/stack\/fixedRates\.json\.$/.test(line)
      ),
      a.lines.join('\n')
    )

    // --fixed-rates wins over it:
    const b = world()
    writeFileSync(
      join(b.options.checkout, 'e2e', 'fixtures', 'stack', 'fixedRates.json'),
      JSON.stringify(own)
    )
    const file = join(mkdtempSync(join(tmpdir(), 'edge-e2e-rates-')), 'f.json')
    writeFileSync(file, JSON.stringify(flag))
    await up(b.ctx, { ...b.options, fixedRatesFile: file })
    const fromFlag = deployOf(b)
    const cleaned = {
      default: 30000,
      overrides: [
        { rate: 60000, pluginId: 'bitcoin', tokenId: null },
        { rate: 0.9, fiatCurrency: 'iso:EUR' }
      ]
    }
    assert.deepEqual(fromFlag.rates.fixedRates, cleaned)
    assert.deepEqual(fromFlag.control.rates.defaultFixedRates, cleaned)
    assert.ok(b.lines.includes(`Fixed rates: ${file}.`))
  })

  it('blocks on a bad fixed rates file before making anything, naming the field', async () => {
    const w = world()
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-rates-'))
    const bad = join(dir, 'bad.json')
    writeFileSync(
      bad,
      JSON.stringify({
        default: 10000,
        overrides: [{ rate: 1, pluginId: 'bitcoin', fiatCurrency: 'iso:EUR' }]
      })
    )
    await assert.rejects(
      up(w.ctx, { ...w.options, fixedRatesFile: bad }),
      blockedWith(
        /bad\.json: fixedRates\.overrides\[0\] must have exactly one of pluginId or fiatCurrency$/
      )
    )
    const notJson = join(dir, 'x.json')
    writeFileSync(notJson, '{')
    await assert.rejects(
      up(w.ctx, { ...w.options, fixedRatesFile: notJson }),
      blockedWith(/x\.json is not valid JSON$/)
    )
    await assert.rejects(
      up(w.ctx, { ...w.options, fixedRatesFile: join(dir, 'missing.json') }),
      blockedWith(/missing\.json is missing$/)
    )
    // The checkout's own file is checked the same way:
    writeFileSync(
      join(w.options.checkout, 'e2e', 'fixtures', 'stack', 'fixedRates.json'),
      JSON.stringify({ default: 0 })
    )
    await assert.rejects(
      up(w.ctx, w.options),
      blockedWith(/fixedRates\.default must be a finite positive number$/)
    )
    assert.equal(w.mason.machines.length, 0)
  })

  it('blocks on a missing or bad captcha.json before asking for a machine', async () => {
    const w = world()
    const path = checkoutCaptchaPath(w.options.checkout)
    writeFileSync(path, '{}')
    await assert.rejects(
      up(w.ctx, w.options),
      blockedWith(/captcha\.json: captcha\.off is missing$/)
    )
    rmSync(path)
    await assert.rejects(
      up(w.ctx, w.options),
      blockedWith(/captcha\.json is missing$/)
    )
    assert.equal(w.mason.machines.length, 0)
  })

  it('holds the push admin key in the control config only, never in the handle or a line', async () => {
    const w = world()
    const record = await up(w.ctx, w.options)
    const deploy =
      w.relay.calls.find(
        call => call.command?.includes('e2e-deploy.sh') === true
      )?.input ?? ''
    const key = /"adminKey": "([0-9a-f]+)"/.exec(deploy)?.[1] ?? ''
    assert.match(key, /^[0-9a-f]{32}$/)
    // In the control config and the db_api_keys document, nowhere else:
    assert.equal(deploy.split(key).length - 1, 2)
    assert.ok(deploy.includes(`"_id": "${key}"`))
    assert.equal(JSON.stringify(record).includes(key), false)
    assert.equal(JSON.stringify(handleOf(record)).includes(key), false)
    assert.equal(
      readFileSync(handlePath(w.ctx, record.id), 'utf8').includes(key),
      false
    )
    for (const line of w.lines) assert.equal(line.includes(key), false, line)
    for (const call of w.relay.calls)
      assert.equal(call.args.join(' ').includes(key), false, 'argv')
    // The redactor remembers it:
    assert.equal(hide(`key ${key}`), 'key <hidden>')
  })

  it('brings a delivering stack up only with the Firebase key, which no line, handle or argv shows', async () => {
    const w = world()
    await assert.rejects(
      up(w.ctx, { ...w.options, push: 'deliver' }),
      blockedWith(
        /^a delivering stack needs PUSH_FIREBASE_ADMIN, which this stack up did not fetch$/
      )
    )
    assert.equal(w.mason.machines.length, 0)

    const privateKey = TEST_FIREBASE_KEY_LINE
    const record = await up(w.ctx, {
      ...w.options,
      push: 'deliver',
      firebaseAdmin: TEST_FIREBASE_ADMIN
    })
    assert.equal(record.push, 'deliver')
    assert.equal(handleOf(record).push, 'deliver')
    assert.ok(
      w.lines.includes('Push: deliver (the app key sends through Firebase).')
    )
    const deployCall = w.relay.calls.find(
      call => call.command?.includes('e2e-deploy.sh') === true
    )
    const deploy = deployCall?.input ?? ''
    // The script, and the document file a failed deploy leaves holding the
    // key, are removed once the script has run, however it ends:
    assert.match(
      deployCall?.command ?? '',
      /bash \/root\/e2e-deploy\.sh [^;]*; code=\$\?; rm -f \/root\/e2e-deploy\.sh \/root\/e2e-doc\.json;/
    )
    assert.ok(deploy.includes('"captureOnly": false'))
    assert.ok(deploy.includes(`"_id": "${w.options.apiKeys.app.apiKey}"`))
    assert.ok(deploy.includes(privateKey))
    assert.equal(JSON.stringify(record).includes(privateKey), false)
    assert.equal(
      readFileSync(handlePath(w.ctx, record.id), 'utf8').includes(privateKey),
      false
    )
    for (const line of w.lines)
      assert.equal(line.includes(privateKey), false, line)
    for (const call of w.relay.calls)
      assert.equal(call.args.join(' ').includes(privateKey), false, 'argv')
  })

  it('brings a capture-only stack up by default, with no push in its handle', async () => {
    const w = world()
    const record = await up(w.ctx, w.options)
    assert.equal(record.push, undefined)
    assert.equal('push' in handleOf(record), false)
    assert.ok(w.lines.includes('Push: capture-only.'))
    const deploy =
      w.relay.calls.find(
        call => call.command?.includes('e2e-deploy.sh') === true
      )?.input ?? ''
    assert.ok(deploy.includes('"captureOnly": true'))
    assert.equal(deploy.includes('adminsdk'), false)
  })

  it('builds the image when it is missing, and destroys the builder', async () => {
    const w = world()
    w.mason.snapshots.length = 0
    assert.equal(await stackImage(w.ctx, 'e2e-image-20261201-100000'), w.image)
    const [builder] = w.mason.machines
    assert.deepEqual(builder.labels, [IMAGE_LABEL, 'e2e-image-20261201-100000'])
    // In the region of the pool's pairs, as Mason's address list answers it:
    assert.equal(builder.request.region, 'fixture-1')
    assert.equal(builder.state, 'destroying')
    assert.equal(w.mason.snapshots[0].name, w.image)
  })
})

describe('the handle', () => {
  it("answers the harness's four fields only", () => {
    const record: StackRecord = {
      version: 3,
      id: 'e2e-a-20261201-100000',
      name: 'p01',
      machine: 'tm-aaaaaaaaaa',
      hosts: {
        login: 'https://login.p01.edgetest.co',
        sync: 'https://sync.p01.edgetest.co',
        info: 'https://info.p01.edgetest.co',
        change: 'https://change.p01.edgetest.co',
        control: 'https://control.p01.edgetest.co'
      },
      control: { url: 'https://control.p01.edgetest.co', token: 't' },
      couch: { port: 5984, user: 'admin', password: 'p' },
      commits: { login: 'c' },
      apiKeys: {
        harness: { apiKey: 'h', apiSecret: 'aa' },
        cli: { apiKey: 'c', apiSecret: 'bb' }
      },
      createdAt: NOW.toISOString(),
      upAt: NOW.toISOString(),
      expiresAt: NOW.toISOString()
    }
    assert.deepEqual(Object.keys(handleOf(record)).sort(), [
      'commits',
      'control',
      'hosts',
      'name'
    ])
  })

  it("answers a record's own key pairs, and none for a handle that predates them", () => {
    const apiKeys = {
      harness: { apiKey: 'h', apiSecret: 'aa' },
      cli: { apiKey: 'c', apiSecret: 'bb' }
    }
    assert.deepEqual(stackApiKeysOf({ version: 3, apiKeys }), apiKeys)
    assert.equal(stackApiKeysOf({ version: 2 }), undefined)
    assert.equal(stackApiKeysOf(undefined), undefined)
    assert.equal(
      stackApiKeysOf({ apiKeys: { harness: apiKeys.harness } }),
      undefined
    )
    assert.equal(
      stackApiKeysOf({
        apiKeys: { ...apiKeys, cli: { apiKey: 'c', apiSecret: 'ZZ' } }
      }),
      undefined
    )
    assert.match(
      noStackKeys('p07'),
      /^the handle given for stack p07 holds no key pairs of its own: pass the stack's id/
    )
  })
})

describe('two keys: a stack is its owner key alone', () => {
  it("lists A's stack as yours to A and as held by a machine id to B, who sees nothing else", async () => {
    const w = world()
    const record = await up(w.ctx, w.options)
    const a = await status(w.ctx)
    assert.match(
      a[0],
      new RegExp(
        `^p01: yours, machine ${record.machine} \\(ready\\), stack ${record.id}, "edge-e2e stack ${record.id} on p01, from bench", since .*Z, ends .*Z$`
      )
    )
    assert.equal(a[1], 'p02: free')
    assert.equal(a.length, 32)
    const b = await status(w.ctxFor(KEY_B))
    assert.equal(b[0], `p01: held by machine ${record.machine}`)
    assert.equal(b.length, 32)
    assert.ok(!b.join('\n').includes(record.id))
    assert.deepEqual(await w.ctxFor(KEY_B).machines.list(), [])
  })

  it("refuses B's handle and down of A's id as an unknown id, destroying nothing", async () => {
    const w = world()
    const record = await up(w.ctx, w.options)
    const b = w.ctxFor(KEY_B)
    await assert.rejects(
      readHandle(b, record.id),
      blockedWith(NOT_AMONG(record.id))
    )
    await assert.rejects(
      stackMachine(b, record.id),
      blockedWith(NOT_AMONG(record.id))
    )
    await assert.rejects(down(b, record.id), blockedWith(NOT_AMONG(record.id)))
    assert.equal(w.mason.machines[0].state, 'ready')
    assert.ok(!w.mason.requests.some(request => request.method === 'DELETE'))
    // B's relay cannot reach A's machine either:
    const reached = await w.relay
      .relayFor(KEY_B)(record.machine)
      .ssh(`cat ${HANDLE_FILE}`)
    assert.equal(reached.code, 255)
    assert.match(reached.stderr, /No test machine/)
  })

  it('lets a second client of A (same key, empty cache) read the handle and take the stack down', async () => {
    const w = world()
    const record = await up(w.ctx, w.options)
    const a2 = w.ctxFor(KEY_A)
    assert.ok(!existsSync(handlePath(a2, record.id)))
    const read = await readHandle(a2, record.id)
    assert.deepEqual(read.record, record)
    assert.equal(read.path, handlePath(a2, record.id))
    assert.equal(statSync(read.path).mode & 0o777, 0o600)
    assert.equal(hide(read.record.couch.password), '<hidden>')
    // A leftover of A's labelled with the id (a create that never answered):
    const stray = machineOf(w, KEY_A, {
      labels: [record.id],
      state: 'creating'
    })
    await down(a2, record.id)
    assert.equal(w.mason.machines[0].state, 'destroyed')
    assert.equal(stray.state, 'destroyed')
    assert.ok(existsSync(join(a2.logsDir, record.id, 'login.log')))
    assert.ok(!existsSync(read.path))
  })

  it('refuses a stack that is not up yet, and a handle that names another machine', async () => {
    const w = world()
    const half = machineOf(w, KEY_A, {
      labels: [STACK_LABEL, 'e2e-half-20261201-095900']
    })
    await assert.rejects(
      readHandle(w.ctx, 'e2e-half-20261201-095900'),
      blockedWith(
        new RegExp(
          `^stack e2e-half-20261201-095900 \\(machine ${half.id}, ready\\) has no handle: it is not up`
        )
      )
    )
    w.relay.put(
      half.id,
      HANDLE_FILE,
      JSON.stringify({ id: 'e2e-other-20261201-095900', machine: half.id })
    )
    await assert.rejects(
      readHandle(w.ctx, 'e2e-half-20261201-095900'),
      /names e2e-other/
    )
    w.relay.put(half.id, HANDLE_FILE, 'not json')
    await assert.rejects(
      readHandle(w.ctx, 'e2e-half-20261201-095900'),
      /is not JSON/
    )
    await assert.rejects(
      readHandle(w.ctx, 'p01'),
      blockedWith(/^p01 is not a stack id$/)
    )
  })

  it("refuses to destroy a machine that lacks the id's label", async () => {
    const w = world()
    const id = 'e2e-mine-20261201-095900'
    const mine = machineOf(w, KEY_A, { labels: [STACK_LABEL, id] })
    const unrelated = machineOf(w, KEY_A, {
      labels: [STACK_LABEL, 'e2e-x-20261201-095900']
    })
    // A local copy that names the unrelated machine:
    const ctx = w.ctxFor(KEY_A)
    const path = handlePath(ctx, id)
    mkdirSync(ctx.stacksDir, { recursive: true })
    writeFileSync(path, JSON.stringify({ id, machine: unrelated.id }))
    await assert.rejects(
      down(ctx, id),
      blockedWith(
        new RegExp(
          `^refusing to take down ${unrelated.id} for ${id}: not labelled with it$`
        )
      )
    )
    assert.equal(mine.state, 'ready')
    assert.equal(unrelated.state, 'ready')
    assert.doesNotThrow(() => {
      guardMachines(id, [mine as any])
    })
  })

  it("reaps only the caller's own: B leaves A's leftover; A takes it and an old builder, and leaves an up stack", async () => {
    const w = world()
    const up1 = await up(w.ctx, w.options)
    const leftover = machineOf(w, KEY_A, {
      labels: [STACK_LABEL, 'e2e-left-20261201-070000', nameLabelOf('p09')],
      createdAt: NOW.getTime() - 3 * HOUR
    })
    const young = machineOf(w, KEY_A, {
      labels: [STACK_LABEL, 'e2e-young-20261201-095000'],
      createdAt: NOW.getTime() - HOUR
    })
    const builder = machineOf(w, KEY_A, {
      labels: [IMAGE_LABEL, 'e2e-image-20261201-070000'],
      createdAt: NOW.getTime() - 3 * HOUR
    })
    const newBuilder = machineOf(w, KEY_A, {
      labels: [IMAGE_LABEL, 'e2e-image-20261201-095000'],
      createdAt: NOW.getTime() - HOUR
    })
    const failed = machineOf(w, KEY_A, {
      labels: [STACK_LABEL, 'e2e-failed-20261201-070000'],
      state: 'init-failed',
      createdAt: NOW.getTime() - 3 * HOUR
    })
    // The up stack is old too, but has its handle:
    w.mason.machines[0].createdAt = NOW.getTime() - 5 * HOUR
    assert.deepEqual(await reap(w.ctxFor(KEY_B)), [])
    assert.equal(leftover.state, 'ready')
    const gone = await reap(w.ctx)
    assert.deepEqual(gone, [
      `e2e-left-20261201-070000 (machine ${leftover.id})`,
      `e2e-image-20261201-070000 (machine ${builder.id})`,
      `e2e-failed-20261201-070000 (machine ${failed.id})`
    ])
    assert.equal(leftover.state, 'destroying')
    assert.equal(builder.state, 'destroying')
    assert.equal(failed.state, 'destroying')
    assert.equal(young.state, 'ready')
    assert.equal(newBuilder.state, 'ready')
    assert.equal(w.mason.machines[0].state, 'ready')
    assert.equal(w.mason.machines[0].id, up1.machine)
  })

  it('leaves a stack machine whose handle the relay cannot check', async () => {
    const w = world()
    const unsure = machineOf(w, KEY_A, {
      labels: [STACK_LABEL, 'e2e-unsure-20261201-070000'],
      createdAt: NOW.getTime() - 3 * HOUR
    })
    w.relay.sshAnswers.push({
      match: 'test -f',
      result: { code: 255, stderr: 'relay down' }
    })
    assert.deepEqual(await reap(w.ctx), [])
    assert.equal(unsure.state, 'ready')
    assert.ok(
      w.lines.some(line => line.startsWith('Could not tell whether e2e-unsure'))
    )
  })

  it('takes a leftover age of two hours, or EDGE_E2E_LEFTOVER_MS (a non-number is ignored)', async () => {
    assert.equal(LEFTOVER_MS, 2 * HOUR)
    assert.equal(leftoverMsOf({}), LEFTOVER_MS)
    assert.equal(leftoverMsOf({ EDGE_E2E_LEFTOVER_MS: '60000' }), 60000)
    assert.equal(leftoverMsOf({ EDGE_E2E_LEFTOVER_MS: 'soon' }), LEFTOVER_MS)
    assert.equal(leftoverMsOf({ EDGE_E2E_LEFTOVER_MS: '' }), LEFTOVER_MS)
    assert.equal(leftoverMsOf({ EDGE_E2E_LEFTOVER_MS: '-5' }), LEFTOVER_MS)
    const w = world()
    const minuteOld = machineOf(w, KEY_A, {
      labels: [STACK_LABEL, 'e2e-minute-20261201-095800'],
      createdAt: NOW.getTime() - 2 * 60 * 1000
    })
    assert.deepEqual(await reap(w.ctx), [])
    assert.deepEqual(
      await reap(
        w.ctxFor(KEY_A, {
          leftoverMs: leftoverMsOf({ EDGE_E2E_LEFTOVER_MS: '60000' })
        })
      ),
      [`e2e-minute-20261201-095800 (machine ${minuteOld.id})`]
    )
  })

  it('shows a pool name Mason has not imported, other states, and machines with no pair', async () => {
    const w = world()
    w.mason.pairs.splice(31, 1)
    w.mason.pairs[2].state = 'pending'
    w.mason.pairs[3].state = 'invalid'
    w.mason.pairs[3].reason = 'no A record'
    const bare = machineOf(w, KEY_A, {
      labels: [STACK_LABEL, 'e2e-bare-20261201-095900'],
      state: 'creating',
      createdAt: NOW.getTime()
    })
    const builder = machineOf(w, KEY_A, {
      labels: [IMAGE_LABEL, 'e2e-image-20261201-095900'],
      createdAt: NOW.getTime()
    })
    machineOf(w, KEY_A, { labels: ['something-else'] })
    const lines = await status(w.ctx)
    assert.equal(lines[2], 'p03: pending')
    assert.equal(lines[3], 'p04: invalid (no A record)')
    assert.equal(lines[31], 'p32: not imported')
    assert.match(
      lines[32],
      new RegExp(
        `^stack e2e-bare-20261201-095900: machine ${bare.id} \\(creating\\) holds no pool name, since `
      )
    )
    assert.match(
      lines[33],
      new RegExp(
        `^image builder ${builder.id} \\(ready\\) for e2e-image-20261201-095900, since `
      )
    )
    assert.equal(lines.length, 34)
  })

  it("after A's down, with Mason still listing the machine destroyed and another destroying: free, unlisted, unreaped, unreachable", async () => {
    const w = world()
    const record = await up(w.ctx, w.options)
    await down(w.ctx, record.id)
    const dying = machineOf(w, KEY_A, {
      labels: [STACK_LABEL, record.id],
      state: 'destroying',
      steps: ['destroying'],
      createdAt: NOW.getTime() - 3 * HOUR
    })
    assert.equal(w.mason.machines[0].state, 'destroyed')
    const lines = await status(w.ctx)
    assert.equal(lines[0], 'p01: free')
    assert.equal(lines.length, 32)
    assert.ok(!lines.join('\n').includes(record.machine))
    assert.ok(!lines.join('\n').includes(dying.id))
    w.relay.calls.length = 0
    const short = w.ctxFor(KEY_A, { leftoverMs: 60000 })
    assert.deepEqual(await reap(short), [])
    assert.equal(w.relay.calls.length, 0)
    assert.equal(dying.state, 'destroying')
    for (const attempt of [
      async () => await readHandle(short, record.id),
      async () => await stackMachine(short, record.id),
      async () => {
        await down(short, record.id)
      }
    ])
      await assert.rejects(attempt(), blockedWith(NOT_AMONG(record.id)))
  })

  it('says why down stopped short, and when no log could be copied back', async () => {
    const w = world()
    const record = await up(w.ctx, w.options)
    w.relay.scpFails = true
    const original = w.mason.answer
    w.mason.answer = async request =>
      request.method === 'GET' &&
      request.url.pathname === `/api/v2/test-machines/${record.machine}`
        ? {
            status: 200,
            headers: {},
            body: Buffer.from(
              JSON.stringify({ ...w.mason.machines[0], state: 'destroying' })
            )
          }
        : await original(request)
    await assert.rejects(
      down(w.ctx, record.id),
      /is not all gone: .* is not destroyed yet; run stack down again/
    )
    assert.ok(w.lines.includes("Copied none of the stack's logs back."))
  })
})

describe('down, confirming a machine Mason will not show', () => {
  /** A stack whose machine answers each look after its destroy with `fault`. */
  async function downWith(
    fault: number
  ): Promise<{ w: ReturnType<typeof world>; id: string; looks: () => number }> {
    const w = world()
    const { id, machine } = await up(w.ctx, w.options)
    let destroyed = false
    let looks = 0
    w.mason.fault = request => {
      if (!request.url.pathname.endsWith(`/test-machines/${machine}`))
        return undefined
      if (request.method === 'DELETE') destroyed = true
      if (request.method !== 'GET' || !destroyed) return undefined
      looks++
      return fault
    }
    return { w, id, looks: () => looks }
  }

  it('takes a 404 for a machine that is gone', async () => {
    const { w, id, looks } = await downWith(404)
    await down(w.ctx, id)
    assert.equal(looks(), 1)
    assert.ok(w.lines.some(line => line.startsWith(`${id} is down: `)))
  })

  it('does not take a 500 for one, however often it looks', async () => {
    const { w, id, looks } = await downWith(500)
    await assert.rejects(
      down(w.ctx, id),
      /is not all gone: .* is not destroyed yet; run stack down again/
    )
    assert.equal(looks(), w.ctx.confirmTries)
  })
})

describe('preflight', () => {
  it('reads the API-key fixture and refuses bad shapes', () => {
    const gui = guiCheckout()
    assert.equal(readApiKeys(gui.apiKeysPath).app.apiKey, 'fixture-key-1')
    // Only the app pair: a stack makes its own harness and cli pairs.
    assert.deepEqual(Object.keys(readApiKeys(gui.apiKeysPath)), ['app'])
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-keys-'))
    const write = (text: string): string => {
      const path = join(dir, `${Math.random()}.json`)
      writeFileSync(path, text)
      return path
    }
    assert.throws(() => readApiKeys(join(dir, 'missing.json')), /is missing/)
    assert.throws(() => readApiKeys(write('{ nope')), /is not valid JSON/)
    assert.throws(
      () =>
        readApiKeys(
          write(JSON.stringify({ app: { apiKey: 'a', apiSecret: 'zz' } }))
        ),
      /no valid "app" key pair/
    )
    assert.throws(() => {
      checkCheckout(dir)
    }, /has no e2e\/stack\/server\.js/)
  })
})
