import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { archive } from '../compositions/cache'
import { Blocked, HarnessFault, sentenceOf, wireStatusOf } from '../errors'
import { type AddressPair, machinesClient } from '../machines'
import {
  answerOf,
  type FakeMason,
  fakeMason,
  TEST_WORK_KEY,
  testTarget,
  WORK_PERMISSIONS
} from '../test/fakeMason'
import {
  addPool,
  type FakeRelay,
  fakeRelay,
  type ServerRepo,
  serverRepo
} from '../test/fakes'
import {
  BUILDER_CLEANUP,
  BUILDER_DISK_GB,
  BUILDER_MAX_DISK_GB,
  BUILDER_PLATFORM,
  ensureImage,
  IMAGE_PREFIX,
  type ImageContext,
  imageNameOf,
  imageScriptOf,
  placeOf,
  serverInstallOf,
  SNAPSHOT_TTL_HOURS
} from './image'
import { IMAGE_LABEL } from './names'
import { initScriptOf, relayOnlySsh } from './settings/droplet'
import { pinnedServers, SERVER_NAMES, type ServerName } from './stackServers'

const KEY_B = 'test-work-key-b-0002'

describe('the image script', () => {
  const servers = pinnedServers()
  const script = imageScriptOf(servers)

  it("runs each server's own install and build from servers.json", () => {
    assert.match(
      script,
      /cd \/srv\/edge-e2e\/login && npm ci --ignore-scripts && npm run build/
    )
    assert.match(
      script,
      /cd \/srv\/edge-e2e\/sync && npx --yes yarn@1 install --frozen-lockfile --ignore-scripts && npx --yes yarn@1 build\.lib/
    )
    assert.match(
      script,
      /cd \/srv\/edge-e2e\/info && npm ci --ignore-scripts && npm run build/
    )
    assert.doesNotMatch(script, /sync && npm ci/)
  })

  it('installs all eight servers, the rates, push, referral and logs ones included', () => {
    for (const name of SERVER_NAMES) {
      assert.ok(
        script.includes(
          `tar -xzf /root/e2e-src/${name}.tar.gz -C /srv/edge-e2e/${name}.new`
        ),
        name
      )
      assert.ok(script.includes(`> /srv/edge-e2e/${name}/.e2e-commit`), name)
    }
    assert.equal(SERVER_NAMES.length, 8)
    assert.ok(
      script.includes(
        'cd /srv/edge-e2e/logs && npx --yes yarn@1 install --frozen-lockfile --ignore-scripts && npx --yes yarn@1 build.lib'
      )
    )
    assert.ok(
      script.includes(
        'cd /srv/edge-e2e/rates && npx --yes yarn@1 install --frozen-lockfile --ignore-scripts && npx --yes yarn@1 build.lib && cp ./src/utils/currencyCodeMaps.json ./lib/utils/currencyCodeMaps.json'
      )
    )
    assert.ok(
      script.includes('cd /srv/edge-e2e/push && npx --yes yarn@1 install')
    )
    assert.ok(script.includes('&& npx --yes yarn@1 build.server'))
  })

  it('installs RabbitMQ from the archive on loopback alone, and enables it', () => {
    const conf =
      "mkdir -p /etc/rabbitmq\ncat > /etc/rabbitmq/rabbitmq.conf <<'CONF'\nlisteners.tcp.default = 127.0.0.1:5672\nloopback_users.guest = true\nCONF\n"
    const env =
      "cat > /etc/rabbitmq/rabbitmq-env.conf <<'CONF'\nNODENAME=rabbit@localhost\nNODE_IP_ADDRESS=127.0.0.1\nERL_EPMD_ADDRESS=127.0.0.1\nCONF\n"
    const install =
      'apt-get install -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold rabbitmq-server\nsystemctl enable rabbitmq-server\n'
    // The config is written before the package starts the broker:
    assert.ok(script.includes(`${conf}${env}`), script)
    assert.ok(script.indexOf(env) < script.indexOf(install))
    assert.ok(script.includes(install))
    assert.match(
      script,
      /^systemctl enable redis-server couchdb rabbitmq-server$/m
    )
    // No third-party repository: Ubuntu's archive.
    assert.doesNotMatch(
      script,
      /rabbitmq.*\.list|packagecloud|cloudsmith.*rabbit/
    )
    // The firewall is unchanged: nothing opens 5672.
    assert.doesNotMatch(script, /ufw allow/)
  })

  it('installs CouchDB, Redis, Caddy and Node 24, and starts no server', () => {
    assert.match(script, /apt-get install -y couchdb/)
    assert.match(script, /redis-server/)
    assert.match(
      script,
      /apt-get install -y caddy\nsystemctl disable --now caddy/
    )
    assert.match(script, /nvm install 24/)
    assert.match(script, /purge unattended-upgrades/)
    assert.doesNotMatch(script, /edge-e2e-login/)
  })

  it('installs another Node only for a server that names one', () => {
    const older = { ...servers, sync: { ...servers.sync, node: '20' } }
    const text = imageScriptOf(older)
    assert.match(text, /nvm install 20/)
    assert.match(text, /nvm install 24/)
    assert.match(
      serverInstallOf('sync', older, '/root/e2e-src/sync.tar.gz'),
      /\/opt\/edge-e2e\/node\/20\/bin/
    )
  })

  it('names the image by its pins, script, cleanup and the disk its builder asks for', () => {
    const hash = createHash('sha256')
      .update(['{}', script, BUILDER_CLEANUP, '50 GB'].join('\0'))
      .digest('hex')
    assert.equal(
      imageNameOf('{}', script, 'fixture-1-fixture-account'),
      `${IMAGE_PREFIX}${hash.slice(0, 12)}-fixture-1-fixture-account`
    )
    // Mason gives each machine its own keys at first boot: the cleanup
    // leaves root's authorized keys to it.
    assert.doesNotMatch(BUILDER_CLEANUP, /authorized_keys/)
    assert.match(BUILDER_CLEANUP, /^rm -rf \/root\/e2e-src /)
  })

  it("leaves the image a firewall that admits SSH alone, from any address of Mason's master", () => {
    const steps = BUILDER_CLEANUP.split(' && ')
    // The builder's own rules go first, and the new ones are on at the end:
    assert.deepEqual(steps.slice(1), [
      'ufw --force reset',
      'ufw default deny incoming',
      'ufw default allow outgoing',
      'ufw allow 22/tcp',
      'ufw --force enable'
    ])
    // Each machine made from it starts over, and narrows SSH:
    const init = initScriptOf()
    assert.ok(init.indexOf('ufw --force reset') > 0)
    assert.ok(init.indexOf(relayOnlySsh()) > init.indexOf('ufw --force reset'))
  })

  it('names a new image when the script changes', () => {
    const json = JSON.stringify(servers)
    const before = imageNameOf(json, script, 'sfo3-a')
    const fewer = imageScriptOf(servers).replace(
      /\n# RabbitMQ[\s\S]*?systemctl enable rabbitmq-server\n/,
      '\n'
    )
    assert.notEqual(fewer, script)
    assert.notEqual(imageNameOf(json, fewer, 'sfo3-a'), before)
  })

  it('names the image by servers.json, the script and the place', () => {
    const a = imageNameOf('{"a":1}', script, 'sfo3-edge-test-team-api-key')
    assert.match(
      a,
      new RegExp(`^${IMAGE_PREFIX}[0-9a-f]{12}-sfo3-edge-test-team-api-key$`)
    )
    // A Mason snapshot name: at most 60 characters, lower case:
    assert.match(a, /^[a-z0-9][a-z0-9._-]{0,59}$/)
    assert.equal(
      imageNameOf('{"a":1}', script, 'sfo3-edge-test-team-api-key'),
      a
    )
    assert.notEqual(
      imageNameOf('{"a":2}', script, 'sfo3-edge-test-team-api-key'),
      a
    )
    assert.notEqual(
      imageNameOf('{"a":1}', `${script}\n`, 'sfo3-edge-test-team-api-key'),
      a
    )
    assert.notEqual(
      imageNameOf('{"a":1}', script, 'nyc3-edge-test-team-api-key'),
      a
    )
  })

  it("answers the place of the pool's pairs, and blocks when Mason holds none", () => {
    const pair = (name: string, region: string): AddressPair => ({
      name,
      ip: '192.0.2.1',
      account: 'edge-test-team-api-key',
      region,
      state: 'free'
    })
    assert.deepEqual(
      placeOf([
        pair('*.other.example.com', 'nyc3'),
        pair('*.p02.edgetest.co', 'sfo3')
      ]),
      { place: 'sfo3-edge-test-team-api-key', region: 'sfo3' }
    )
    assert.throws(
      () => placeOf([pair('*.p33.edgetest.co', 'sfo3')]),
      (error: Error) =>
        error instanceof Blocked &&
        error.message.includes("none of the pool's address pairs")
    )
  })
})

describe('ensureImage', () => {
  interface Setup {
    mason: FakeMason
    repo: ServerRepo
    relay: FakeRelay
    lines: string[]
    ctxFor: (key: string) => ImageContext
    options: Parameters<typeof ensureImage>[1]
    packed: ServerName[]
  }
  const setup = (mason: FakeMason = fakeMason()): Setup => {
    addPool(mason, 2)
    mason.principals.set(KEY_B, {
      permissions: WORK_PERMISSIONS,
      projects: ['edge-react-gui']
    })
    const repo = serverRepo()
    const relay = fakeRelay(mason)
    const lines: string[] = []
    const outDir = mkdtempSync(join(tmpdir(), 'edge-e2e-image-'))
    const cache = repo.cache(join(outDir, 'cache'))
    const packed: ServerName[] = []
    const ctxFor = (key: string): ImageContext => ({
      machines: machinesClient({
        master: mason.open({ target: testTarget({ key }) }),
        sleep: async () => undefined,
        pollMs: 0
      }),
      say: (line: string) => lines.push(line),
      pause: async () => undefined,
      pollTries: 5,
      relayFor: relay.relayFor(key),
      host: 'test-host',
      pack: async (name: ServerName) => {
        packed.push(name)
        return await archive(
          cache,
          repo.servers[name].module,
          repo.servers[name].commit,
          outDir
        )
      }
    })
    const script = imageScriptOf(repo.servers)
    const name = imageNameOf(
      repo.serversJsonText,
      script,
      'fixture-1-fixture-account'
    )
    const options = {
      name,
      script,
      servers: repo.servers,
      region: 'fixture-1',
      id: 'e2e-image-20261201-100000'
    }
    return { mason, repo, relay, lines, ctxFor, options, packed }
  }

  it('builds a missing image on a builder, snapshots it with stop and TTL 168, and destroys the builder', async () => {
    const { mason, relay, lines, ctxFor, options, packed } = setup()
    const image = await ensureImage(ctxFor(TEST_WORK_KEY), options)
    assert.equal(image, options.name)
    // One builder, the work key's own, Ubuntu 24.04 LTS, labelled:
    assert.equal(mason.machines.length, 1)
    const [builder] = mason.machines
    assert.equal(builder.owner, TEST_WORK_KEY)
    assert.deepEqual(builder.request.platform, BUILDER_PLATFORM)
    assert.equal(builder.request.ttlMinutes, 120)
    assert.equal(builder.request.minCores, 4)
    assert.equal(builder.request.minMemoryGb, 8)
    assert.equal(builder.request.minDiskGb, 50)
    assert.deepEqual(builder.labels, [IMAGE_LABEL, options.id])
    assert.match(builder.request.initScript, /^#!\/bin\/bash\n/)
    assert.equal(builder.request.addressPairName, undefined)
    // Made in the pool's region, read from the pairs:
    assert.equal(builder.request.region, 'fixture-1')
    assert.equal(builder.region, 'fixture-1')
    assert.equal(builder.state, 'destroying')
    // Each server packed here and copied up, then the script, then the cleanup:
    assert.deepEqual(packed, SERVER_NAMES)
    const copies = relay.calls.filter(call => call.args[0] === 'scp')
    assert.deepEqual(
      copies.map(call => call.args[2]),
      SERVER_NAMES.map(server => `${builder.id}:/root/e2e-src/${server}.tar.gz`)
    )
    const commands = relay.calls
      .filter(call => call.command != null)
      .map(call => call.command)
    assert.ok(
      commands.some(command => command?.includes('/root/e2e-image.sh') === true)
    )
    assert.equal(commands[commands.length - 1], BUILDER_CLEANUP)
    const scripted = relay.calls.find(
      call => call.command?.includes('/root/e2e-image.sh') === true
    )
    assert.equal(scripted?.input, options.script)
    // The snapshot:
    assert.equal(mason.snapshots.length, 1)
    assert.equal(mason.snapshots[0].name, options.name)
    assert.equal(mason.snapshots[0].mode, 'stop')
    assert.equal(mason.snapshots[0].ttlHours, SNAPSHOT_TTL_HOURS)
    assert.equal(SNAPSHOT_TTL_HOURS, 168)
    assert.ok(lines.includes(`Built the stack image ${options.name}.`))
    assert.ok(!lines.some(line => line.includes('GB of disk')))
    // No snapshot is ever deleted:
    assert.ok(
      !mason.requests.some(
        request =>
          request.method === 'DELETE' && request.path.includes('snapshots')
      )
    )
  })

  it('says so when the image needs a larger disk, to its builder and to whoever uses it', async () => {
    const line =
      'A stack made from it needs 100 GB of disk, not 50: that is the disk its builder got.'
    for (const [disk, told] of [
      [BUILDER_MAX_DISK_GB, true],
      [BUILDER_DISK_GB, false]
    ] as const) {
      const { mason, lines, ctxFor, options } = setup()
      mason.machineDiskGb = disk
      // Built here, then used by another key:
      await ensureImage(ctxFor(TEST_WORK_KEY), options)
      assert.equal(lines.includes(line), told, 'built')
      lines.length = 0
      await ensureImage(ctxFor(KEY_B), options)
      assert.equal(lines.includes(line), told, 'available')
      // Used after waiting for another build:
      lines.length = 0
      mason.snapshots[0].state = 'creating'
      mason.snapshots[0].steps = ['creating', 'available']
      await ensureImage(ctxFor(KEY_B), options)
      assert.ok(lines.some(text => text.includes('another build is making')))
      assert.equal(lines.includes(line), told, 'waited for')
    }
  })

  it('stops when the builder got more than 100 GB of disk, before any work on it', async () => {
    const { mason, relay, ctxFor, options, packed } = setup()
    mason.machineDiskGb = 160
    await assert.rejects(ensureImage(ctxFor(TEST_WORK_KEY), options), {
      name: 'Blocked',
      message:
        'the image builder got 160 GB of disk, over the 100 GB limit: every stack made from its image would need as much. An admin has to offer a machine of 50 to 100 GB in fixture-1 (e2e/runner/README.md, Machine sizes)'
    })
    assert.deepEqual(packed, [])
    assert.deepEqual(relay.calls, [])
    assert.deepEqual(mason.snapshots, [])
    // The builder is not left behind:
    assert.equal(mason.machines.length, 1)
    assert.equal(mason.machines[0].state, 'destroying')
  })

  it("uses an available snapshot by name, whoever made it: A's image serves B", async () => {
    const { mason, lines, ctxFor, options, packed } = setup()
    await ensureImage(ctxFor(TEST_WORK_KEY), options)
    const before = mason.machines.length
    lines.length = 0
    assert.equal(await ensureImage(ctxFor(KEY_B), options), options.name)
    assert.equal(mason.machines.length, before)
    assert.equal(packed.length, SERVER_NAMES.length)
    assert.deepEqual(lines, [`Using the stack image ${options.name}.`])
  })

  it('waits for a snapshot another build is making, and makes no builder', async () => {
    const { mason, lines, ctxFor, options } = setup()
    mason.snapshots.push({
      id: 'snap-other',
      name: options.name,
      machine: 'tm-aaaaaaaaaa',
      region: 'fixture-1',
      regions: ['fixture-1'],
      state: 'creating',
      mode: 'stop',
      steps: ['creating', 'available']
    })
    assert.equal(await ensureImage(ctxFor(KEY_B), options), options.name)
    assert.equal(mason.machines.length, 0)
    assert.ok(
      lines.some(line => line.includes('which another build is making'))
    )
  })

  it('destroys its builder and waits for the holder on a 409 "is taken", which then serves', async () => {
    const { mason, lines, ctxFor, options } = setup()
    // Another build takes the name while this one runs its script:
    const original = mason.answer
    mason.answer = async request => {
      if (
        request.method === 'POST' &&
        request.url.pathname.endsWith('/snapshots') &&
        !mason.snapshots.some(item => item.id === 'snap-winner')
      )
        mason.snapshots.push({
          id: 'snap-winner',
          name: options.name,
          machine: 'tm-bbbbbbbbbb',
          region: 'fixture-1',
          regions: ['fixture-1'],
          state: 'creating',
          mode: 'stop',
          steps: ['available']
        })
      return await original(request)
    }
    assert.equal(
      await ensureImage(ctxFor(TEST_WORK_KEY), options),
      options.name
    )
    assert.equal(mason.machines[0].state, 'destroying')
    assert.equal(mason.snapshots.length, 1)
    assert.equal(mason.snapshots[0].state, 'available')
    assert.ok(
      lines.some(line => line.includes('which another build is making'))
    )
  })

  it('throws any other refusal of the snapshot as it is, its builder destroyed', async () => {
    for (const [status, sentence] of [
      [409, 'the machine is snapshotting'],
      [500, 'the name is taken by a bug']
    ] as const) {
      const { mason, ctxFor, options } = setup()
      const original = mason.answer
      mason.answer = async request =>
        request.method === 'POST' && request.url.pathname.endsWith('/snapshots')
          ? answerOf(status, JSON.stringify({ error: sentence }))
          : await original(request)
      await assert.rejects(
        ensureImage(ctxFor(TEST_WORK_KEY), options),
        (error: unknown) => {
          assert.equal(wireStatusOf(error), status)
          assert.equal(sentenceOf(error), sentence)
          return true
        }
      )
      assert.equal(mason.machines.length, 1)
      assert.equal(mason.machines[0].state, 'destroying')
    }
  })

  it("destroys a builder Mason placed outside the pairs' region, and blocks naming it", async () => {
    const { mason, ctxFor, options } = setup()
    mason.placeIn = 'fixture-2'
    await assert.rejects(
      ensureImage(ctxFor(TEST_WORK_KEY), options),
      (error: Error) => {
        assert.ok(error instanceof Blocked)
        assert.equal(
          error.message,
          "the image builder landed in fixture-2, not fixture-1 as asked; the pool's address pairs are in fixture-1, so the image is made there"
        )
        return true
      }
    )
    assert.equal(mason.machines[0].request.region, 'fixture-1')
    assert.equal(mason.machines[0].state, 'destroying')
    assert.equal(mason.snapshots.length, 0)
  })

  it('destroys the builder when the script fails, and says so when it cannot', async () => {
    const { mason, relay, ctxFor, options } = setup()
    relay.sshAnswers.push({
      match: '/root/e2e-image.sh',
      result: { code: 1, stdout: 'npm ERR! boom' }
    })
    await assert.rejects(
      ensureImage(ctxFor(TEST_WORK_KEY), options),
      /the image script failed/
    )
    assert.equal(mason.machines[0].state, 'destroying')
    assert.equal(mason.snapshots.length, 0)
    // A builder Mason will not destroy is left to its TTL, and said:
    const second = setup()
    second.relay.sshAnswers.push({
      match: '/root/e2e-image.sh',
      result: { code: 1 }
    })
    const original = second.mason.answer
    second.mason.answer = async request =>
      request.method === 'DELETE'
        ? answerOf(500, '{"error":"nope"}')
        : await original(request)
    await assert.rejects(
      ensureImage(second.ctxFor(TEST_WORK_KEY), second.options)
    )
    assert.ok(
      second.lines.some(line =>
        /Could not destroy the image builder .*TTL/.test(line)
      )
    )
  })

  it('throws a harness error with the init log when the builder never becomes ready', async () => {
    const { mason, ctxFor, options } = setup()
    mason.machineSteps = ['initializing', 'init-failed']
    await assert.rejects(
      ensureImage(ctxFor(TEST_WORK_KEY), options),
      (error: Error) =>
        error instanceof HarnessFault && error.message.includes('init-failed')
    )
  })
})
