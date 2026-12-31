import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { MasonError } from '@edge.app/mason'
import {
  COMMANDS,
  type CommandSpec,
  type ErrorCode,
  type StepResult
} from '@edge.app/mason-types/testing'

import type { EdgeDevice } from '../core/device'
import {
  checkDevicesKey,
  type DevicesClient,
  devicesClient,
  IOS_TYPING_FREQUENCY,
  NO_SUCH_DEVICE,
  permissionOf
} from './devices'
import { statusOf, wireStatusOf } from './errors'
import { outageOf } from './masonOutage'
import { forgetAll, hide } from './redact'
import {
  type FakeMason,
  fakeMason,
  HOST_REPORTS,
  MP4_CHUNK,
  PNG
} from './test/fakeMason'

const IOS = 'phone-1@lab'
const ANDROID = 'phone-2@lab'

const open: DevicesClient[] = []

afterEach(async () => {
  for (const client of open.splice(0)) await client.close()
  forgetAll()
})

async function setup(): Promise<{
  fake: FakeMason
  client: DevicesClient
  runDir: string
}> {
  const fake = fakeMason()
  fake.devices.addPhone({ id: IOS, platform: 'ios' })
  fake.devices.addPhone({ id: ANDROID, platform: 'android' })
  const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-devices-run-'))
  const client = devicesClient({ target: await fake.target(), runDir })
  open.push(client)
  return { fake, client, runDir }
}

/** A leased and attached iPhone. */
async function attached(): Promise<{
  fake: FakeMason
  client: DevicesClient
  runDir: string
  device: EdgeDevice
}> {
  const made = await setup()
  await made.client.lease(IOS, { ttlSec: 60, label: 'x' })
  const device = await made.client.attach(IOS, {
    platform: 'ios',
    appId: 'co.edgesecure.app'
  })
  return { ...made, device }
}

function appFile(
  bytes = Buffer.from('an app, byte for byte\n'.repeat(500)),
  name = 'edge-41.ipa'
): string {
  const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-devices-'))
  const file = join(dir, name)
  writeFileSync(file, bytes)
  return file
}

const sha = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex')

/** A failed step's own answer, as the library's error carries it. */
const resultOf = (error: MasonError): StepResult => error.result as StepResult

/** The requests whose path ends so, in order. */
const sentTo = (fake: FakeMason, end: string): FakeMason['devices']['seen'] =>
  fake.devices.seen.filter(row => row.path.endsWith(end))

describe('devices.ts', () => {
  it('lists the target and leases with the label as holder text, no attach', async () => {
    const { fake, client, runDir } = await setup()
    assert.equal(client.name, '127.0.0.1')
    const listed = await client.list()
    assert.deepEqual(
      listed.map(device => device.id),
      [IOS, ANDROID]
    )
    const lease = await client.lease(IOS, {
      ttlSec: 7200,
      label: 'edge-e2e run-1',
      requestId: 'req-1'
    })
    assert.equal(lease.device, IOS)
    assert.equal(lease.holder, fake.devices.holder)
    assert.equal(lease.label, 'edge-e2e run-1')
    const posted = fake.devices.seen.find(row => row.method === 'POST')
    assert.equal(posted?.path, 'leases')
    assert.equal(posted?.requestId, 'req-1')
    assert.equal(fake.devices.leases.get(lease.id)?.ttlSec, 7200)
    assert.equal(client.leaseOf(IOS), lease.id)
    assert.equal(client.leaseOf(ANDROID), undefined)
    assert.equal(fake.devices.phones[0].attached, undefined)
    // The library's record of it is in the run's own directory:
    assert.match(
      readFileSync(join(runDir, 'mason-home', 'leases.json'), 'utf8'),
      new RegExp(lease.id)
    )
    assert.deepEqual(
      (await client.leases()).map(row => row.id),
      [lease.id]
    )
    assert.equal((await client.renew(lease.id, 600)).ttlSec, 600)
    assert.equal(fake.devices.leases.get(lease.id)?.ttlSec, 600)
    await client.release(lease.id)
    assert.equal(fake.devices.leases.size, 0)
    assert.equal(client.leaseOf(IOS), undefined)
    // Its lease gone, a renewal says so, as does every call that needs one:
    await assert.rejects(client.renew(lease.id, 60), { code: 'LEASE_EXPIRED' })
    await assert.rejects(client.uninstall(IOS, { appId: 'a' }), {
      code: 'LEASE_REQUIRED'
    })
    await assert.rejects(client.artifact(ANDROID, 'x'), {
      code: 'LEASE_REQUIRED'
    })
  })

  it('answers the grant again, by its request id, when its answer was lost', async () => {
    const { fake, client } = await setup()
    let lost = 0
    fake.devices.lose = ({ method, path }) =>
      method === 'POST' && path === 'leases' && ++lost === 1
    const lease = await client.lease(IOS, {
      ttlSec: 60,
      label: 'x',
      requestId: 'req-7'
    })
    assert.equal(fake.devices.leases.size, 1)
    assert.equal(client.leaseOf(IOS), lease.id)
    const posts = fake.devices.seen.filter(
      row => row.method === 'POST' && row.path === 'leases'
    )
    assert.deepEqual(
      posts.map(row => row.requestId),
      ['req-7', 'req-7']
    )
  })

  it('releases a lease it does not hold, and one already gone', async () => {
    const { fake, client } = await setup()
    fake.devices.leases.set('lease-9@lab', {
      id: 'lease-9@lab',
      device: ANDROID,
      holder: fake.devices.holder,
      ttlSec: 60,
      state: 'active'
    })
    await client.release('lease-9@lab')
    assert.equal(fake.devices.leases.size, 0)
    await client.release('lease-9@lab')
    assert.equal(
      fake.devices.seen.filter(row => row.method === 'DELETE').length,
      2
    )
  })

  it('sends the lease on every device request and a fresh request id on each command', async () => {
    const { fake, client } = await setup()
    const lease = await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const from = fake.devices.seen.length
    await client.install(IOS, { app: appFile() })
    const device = await client.attach(IOS, {
      platform: 'ios',
      appId: 'co.edgesecure.app'
    })
    await device.tapOn({ text: 'Sign in' })
    await device.inputText({ text: 'hello' })
    await device.back()
    for (const row of fake.devices.seen.slice(from))
      assert.equal(row.lease, lease.id, row.path)
    const commands = fake.devices.seen.filter(row =>
      row.path.includes('/commands/')
    )
    assert.deepEqual(
      commands.map(row => row.path.split('/').pop()),
      ['tapOn', 'inputText', 'back']
    )
    assert.ok(fake.devices.commands.every(row => row.device === IOS))
    const ids = commands.map(row => row.requestId)
    assert.equal(new Set(ids).size, 3)
    assert.ok(ids.every(id => id != null))
    assert.ok(sentTo(fake, '/apps')[0].requestId != null)
    assert.deepEqual(fake.devices.commands[0].body, { text: 'Sign in' })
    assert.equal(fake.devices.commands[2].body, null)
  })

  it('runs a command once though its answer was lost, and never retries the engine DEVICE_ERROR', async () => {
    const { fake, device } = await attached()
    let lost = 0
    fake.devices.lose = ({ path }) => path.endsWith('/tapOn') && ++lost === 1
    assert.equal((await device.tapOn({ text: 'Sign in' })).ok, true)
    const tried = sentTo(fake, '/tapOn')
    assert.equal(tried.length, 2)
    assert.equal(new Set(tried.map(row => row.requestId)).size, 1)
    assert.equal(
      fake.devices.commands.filter(row => row.name === 'tapOn').length,
      1
    )
    // A deliberate second attempt is a new call, with a new id:
    await device.tapOn({ text: 'Sign in' })
    assert.notEqual(sentTo(fake, '/tapOn')[2].requestId, tried[0].requestId)
    fake.devices.fail = ({ path }) =>
      path.endsWith('/killApp')
        ? { status: 502, code: 'DEVICE_ERROR', message: 'WDA died' }
        : undefined
    await assert.rejects(
      device.killApp({ appId: 'a' }),
      /WDA died \(DEVICE_ERROR\)/
    )
    assert.equal(sentTo(fake, '/killApp').length, 1)
  })

  it('blocks on a refused key, naming the key and the permission', async () => {
    const { fake, client } = await setup()
    fake.devices.permissions = ['testDevices.read']
    await client.list()
    await assert.rejects(client.lease(IOS, { ttlSec: 60, label: 'x' }), {
      name: 'Blocked',
      message:
        /^127\.0\.0\.1 answered 403 to the devices target lease: your work key \(MASON_API_KEY\) needs testDevices\.lease \(This key's/
    })
    fake.devices.key = 'another-key-entirely'
    await assert.rejects(
      client.list(),
      /answered 401 to the devices target list: .*needs testDevices\.read/
    )
    for (const call of ['connect', 'list', 'leases'])
      assert.equal(permissionOf(call), 'testDevices.read')
    for (const call of ['lease', 'attach', 'screenshot', 'release'])
      assert.equal(permissionOf(call), 'testDevices.lease')
  })

  it("throws the library's error, naming the step, and never the key", async () => {
    const { fake, device } = await attached()
    fake.devices.fail = ({ path }) =>
      path.endsWith('/tapOn')
        ? {
            status: 422,
            code: 'COMMAND_FAILED',
            message: 'no such element',
            step: 'tapOn: id="signIn"'
          }
        : undefined
    await assert.rejects(device.tapOn({ id: 'signIn' }), (error: any) => {
      assert.equal(
        String(error),
        'MasonError: tapOn: id="signIn": no such element (COMMAND_FAILED)'
      )
      assert.equal(statusOf(error), 'failed')
      assert.equal(JSON.stringify(error).includes(fake.devices.key), false)
      return true
    })
    assert.equal(hide(`Bearer ${fake.devices.key}`), 'Bearer <hidden>')
  })

  it('installs a local file, and sends the node no byte it has', async () => {
    const { fake, client } = await setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const bytes = Buffer.from('0123456789abcdef'.repeat(4096))
    const file = appFile(bytes)
    const ref = `blob:sha256:${sha(bytes)}/edge-41.ipa`
    // The upload's connection drops on the way, and it resumes:
    fake.devices.dropUploadAt = 10_000
    assert.equal(
      (await client.install(IOS, { app: file })).appId,
      'co.edgesecure.app'
    )
    assert.equal(fake.devices.phones[0].installed, ref)
    assert.ok(fake.devices.blobs.get(sha(bytes))?.equals(bytes) === true)
    const puts = (): Array<string | undefined> =>
      fake.devices.seen
        .filter(row => row.method === 'PUT')
        .map(row => row.range)
    assert.deepEqual(puts().slice(-1), [
      `bytes 10000-${bytes.length - 1}/${bytes.length}`
    ])
    // The attach names the same file, and no byte goes up again:
    const sent = puts().length
    await client.attach(IOS, { platform: 'ios', appId: 'co.edgesecure.app' })
    assert.equal(fake.devices.phones[0].attached?.appFile, ref)
    assert.equal(puts().length, sent)
  })

  it("is a harness error, not blocked, when an upload's HEAD is refused LEASE_EXPIRED in the header", async () => {
    const { fake, client } = await setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    fake.devices.fail = ({ method }) =>
      method === 'HEAD'
        ? { status: 409, code: 'LEASE_EXPIRED', message: '', bare: true }
        : undefined
    await assert.rejects(
      client.install(IOS, { app: appFile() }),
      (error: MasonError) => {
        assert.equal(error.code, 'LEASE_EXPIRED')
        assert.equal(wireStatusOf(error), undefined)
        assert.equal(statusOf(error), 'harness-error')
        return true
      }
    )
  })

  it('attaches with what was installed and noAppInstall, every time', async () => {
    const { fake, client, device: bare } = await attached()
    await assert.rejects(
      bare.clearState({ appId: 'co.edgesecure.app' }),
      /clearState on real iOS devices requires --app-file .*\(COMMAND_FAILED\)/
    )
    await client.detach(IOS)
    const bytes = Buffer.from('a build')
    const file = appFile(bytes)
    await client.install(IOS, { app: file })
    assert.deepEqual(client.attachOptionsOf(IOS, 'ios'), {
      appFile: file,
      typingFrequency: IOS_TYPING_FREQUENCY
    })
    const app = { platform: 'ios', appId: 'co.edgesecure.app' }
    const device = await client.attach(IOS, app)
    await device.clearState({ appId: 'co.edgesecure.app' })
    await client.detach(IOS)
    await client.attach(IOS, app)
    assert.deepEqual(fake.devices.phones[0].attached, {
      ...app,
      appFile: `blob:sha256:${sha(bytes)}/edge-41.ipa`,
      noAppInstall: true,
      typingFrequency: IOS_TYPING_FREQUENCY
    })
    assert.equal(sentTo(fake, '/attach').length, 3)
    assert.equal(IOS_TYPING_FREQUENCY, 10)
    // Android types at its own speed:
    assert.deepEqual(client.attachOptionsOf(ANDROID, 'android'), {})
    await client.lease(ANDROID, { ttlSec: 60, label: 'x' })
    await client.attach(ANDROID, { platform: 'android', appId: 'a' })
    assert.deepEqual(fake.devices.phones[1].attached, {
      platform: 'android',
      appId: 'a',
      noAppInstall: true
    })
  })

  it('detaches before an attach that captures or answers otherwise, and only then', async () => {
    const { fake, client } = await setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const app = { platform: 'ios', appId: 'a' }
    /** Attaches as the harness does; answers the calls and the captures asked for. */
    const attach = async (
      noCaptures: boolean,
      more: { alertMonitor?: boolean } = {}
    ): Promise<[string, unknown]> => {
      fake.devices.seen.length = 0
      await client.attachDevice({
        device: IOS,
        ...app,
        ...client.attachOptionsOf(IOS, 'ios', { noCaptures }),
        ...more
      })
      const calls = fake.devices.seen
        .filter(({ method }) => method === 'POST')
        .map(({ path }) => path.split('/').pop())
      const { artifacts } = fake.devices.phones[0].attached as any
      return [calls.join(' '), artifacts]
    }
    assert.deepEqual(await attach(false), ['attach', undefined])
    assert.deepEqual(await attach(false), ['attach', undefined])
    assert.deepEqual(await attach(true), ['detach attach', 'none'])
    assert.deepEqual(await attach(true), ['attach', 'none'])
    assert.deepEqual(await attach(true, { alertMonitor: false }), [
      'detach attach',
      'none'
    ])
    assert.deepEqual(await attach(false), ['detach attach', undefined])
    // A session that has ended by itself needs no detach:
    fake.devices.phones[0].attached = undefined
    assert.deepEqual(await attach(true), ['detach attach', 'none'])
    // The runner's own attach goes the same way:
    await client.attach(IOS, { ...app, noCaptures: true })
    assert.equal((fake.devices.phones[0].attached as any).artifacts, 'none')
    assert.deepEqual(client.attachOptionsOf(IOS, 'ios', { noCaptures: true }), {
      typingFrequency: IOS_TYPING_FREQUENCY,
      artifacts: 'none',
      discardReports: true
    })
    // Another lease starts with no session:
    await client.release(client.leaseOf(IOS)!)
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    fake.devices.phones[0].attached = undefined
    assert.deepEqual(await attach(false), ['attach', undefined])
  })

  it('detaches a session opened on another app file, once', async () => {
    const { fake, client } = await setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const app = { platform: 'ios', appId: 'a' }
    /** Attaches, and answers the calls that took and the session's file. */
    const attach = async (): Promise<[string, string | undefined]> => {
      fake.devices.seen.length = 0
      await client.attach(IOS, app)
      const calls = fake.devices.seen
        .filter(({ method }) => method === 'POST')
        .map(({ path }) => path.split('/').pop())
      const file = fake.devices.phones[0].attached?.appFile
      return [calls.join(' '), file?.replace(/^.*\//, '')]
    }
    const install = async (name: string): Promise<void> => {
      await client.install(IOS, { app: appFile(Buffer.from(name), name) })
    }
    await install('one.ipa')
    assert.deepEqual(await attach(), ['attach', 'one.ipa'])
    await install('two.ipa')
    assert.deepEqual(await attach(), ['detach attach', 'two.ipa'])
    assert.deepEqual(await attach(), ['attach', 'two.ipa'])
    // After a detach of its caller's, also one that finds no session:
    for (const isOpen of [true, false]) {
      await attach()
      if (!isOpen) fake.devices.phones[0].attached = undefined
      const detached = client.detach(IOS)
      if (isOpen) await detached
      else await assert.rejects(detached, { code: 'DEVICE_NOT_ATTACHED' })
      await install(isOpen ? 'three.ipa' : 'four.ipa')
      const [calls] = await attach()
      assert.equal(calls, 'attach')
    }
  })

  it('sends no attach with other captures while the old session may hold', async () => {
    const { fake, client } = await setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const app = { platform: 'ios', appId: 'a' }
    const attach = async (noCaptures: boolean): Promise<unknown> =>
      await client.attachDevice({
        device: IOS,
        ...app,
        ...client.attachOptionsOf(IOS, 'ios', { noCaptures })
      })
    const posts = (): string[] =>
      fake.devices.seen
        .filter(({ method }) => method === 'POST')
        .map(({ path }) => path.split('/').pop() ?? '')
    await attach(false)
    // A detach that failed leaves the session that captures:
    fake.devices.fail = ({ path }) =>
      path.endsWith('/detach')
        ? { status: 502, code: 'DEVICE_ERROR', message: 'gone' }
        : undefined
    fake.devices.seen.length = 0
    await assert.rejects(attach(true), /gone/)
    assert.deepEqual([...new Set(posts())], ['detach'])
    fake.devices.fail = undefined
    await attach(true)

    // An attach whose answer was lost may have made a session:
    fake.devices.lose = ({ path }) => path.endsWith('/attach')
    await client.detach(IOS)
    await assert.rejects(attach(false))
    fake.devices.lose = undefined
    fake.devices.seen.length = 0
    await attach(true)
    assert.deepEqual(posts(), ['detach', 'attach'])
    assert.equal((fake.devices.phones[0].attached as any).artifacts, 'none')
  })

  it('uninstalls an app by its id, in one call', async () => {
    const { fake, client } = await setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    await client.uninstall(IOS, { appId: 'app.edge.develop' })
    assert.deepEqual(fake.devices.uninstalls, [
      { device: IOS, appId: 'app.edge.develop' }
    ])
    // The library sends it once: the watch is what sends it again.
    fake.devices.lose = ({ method }) => method === 'DELETE'
    await assert.rejects(
      client.uninstall(IOS, { appId: 'app.edge.develop' }),
      (error: unknown) => outageOf(error) === 'ECONNRESET'
    )
    assert.equal(fake.devices.uninstalls.length, 2)
    fake.devices.lose = undefined
  })

  it('reads the screenshot, hierarchy, foreground app, screen and artifacts', async () => {
    const { fake, client, device } = await attached()
    assert.ok(Buffer.from(await device.screenshot()).equals(PNG))
    assert.equal((await device.hierarchy()).type, 'Root')
    assert.equal(await device.foregroundApp(), 'co.edgesecure.app')
    assert.deepEqual(await device.screenSize(), { width: 1080, height: 3200 })
    fake.devices.phones[0].attached = { platform: 'ios' }
    assert.equal(await device.foregroundApp(), undefined)
    const recording = await device.stopRecording({ path: 'tour-swipe' })
    assert.equal(recording.data, 'recordings/tour-swipe.mp4')
    assert.ok(
      Buffer.from(
        await device.media.artifact('recordings/tour-swipe.mp4')
      ).equals(fake.devices.streamChunk)
    )
    assert.ok(
      (await client.artifact(IOS, 'recordings/tour-swipe.mp4')).length > 0
    )
    await assert.rejects(device.media.artifact('recordings/none.mp4'), /USAGE/)
    const verdict = await device.assertWithAI({
      assertion: 'two wallets',
      budgetUsd: 0.25
    })
    const judged = verdict.data as any
    assert.equal(judged.verdict, 'pass')
    assert.equal(judged.budgetUsd, 0.25)
  })

  it('reads a live stream for its seconds, ended on a whole box', async () => {
    const { fake, client, device } = await attached()
    const started = Date.now()
    const bytes = await device.media.stream({ seconds: 0.4, fps: 10 })
    const took = Date.now() - started
    assert.ok(took >= 350 && took < 3000, String(took))
    assert.ok(bytes.length >= fake.devices.streamChunk.length * 2)
    assert.equal(bytes.length % fake.devices.streamChunk.length, 0)
    assert.ok(Buffer.from(bytes).subarray(4, 8).equals(Buffer.from('ftyp')))
    assert.match(
      fake.devices.seen.slice(-1)[0].path,
      /stream\?fps=10&audio=false$/
    )
    assert.ok((await client.stream(IOS, { seconds: 0.1 })).length > 0)
    assert.match(fake.devices.seen.slice(-1)[0].path, /fps=15/)
  })

  it('answers what a live stream sent before it was cut off, and fails one that sent nothing', async () => {
    const box = MP4_CHUNK
    const streaming = (chunks: Uint8Array[]): any => ({
      id: IOS,
      stream: async () => ({
        body: new ReadableStream({
          pull: controller => {
            const next = chunks.shift()
            if (next != null) controller.enqueue(next)
            else
              controller.error(
                MasonError.of(
                  'DAEMON_UNAVAILABLE',
                  'daemon lab: the stream was cut off'
                )
              )
          }
        })
      })
    })
    const { client } = await setup()
    const cut = client.edgeDevice(streaming([box, box, box]))
    assert.ok(
      Buffer.from(await cut.media.stream({ seconds: 5 })).equals(
        Buffer.concat([box, box, box])
      )
    )
    const empty = client.edgeDevice(streaming([]))
    await assert.rejects(empty.media.stream({ seconds: 5 }), /was cut off/)
  })

  it('holds no lease once Mason has answered that it is over', async () => {
    const app = { platform: 'ios', appId: 'co.edgesecure.app' }
    const calls: Array<
      (client: DevicesClient, device: EdgeDevice) => Promise<unknown>
    > = [
      async (_client, device) => await device.tapOn({ text: 'Sign in' }),
      // The setup's calls, and the runner's own reads:
      async client => await client.install(IOS, { app: appFile() }),
      async client => {
        await client.uninstall(IOS, { appId: app.appId })
      },
      async client => await client.attach(IOS, app),
      async client => {
        await client.detach(IOS)
      },
      async client => await client.artifact(IOS, 'recordings/a.mp4'),
      async client => await client.stream(IOS, { seconds: 0.1 })
    ]
    for (const call of calls) {
      const { fake, client, device } = await attached()
      const lease = client.leaseOf(IOS)
      assert.notEqual(lease, undefined)
      // Any other failure leaves the lease held:
      fake.devices.fail = () => ({
        status: 422,
        code: 'COMMAND_FAILED',
        message: 'no such element'
      })
      await assert.rejects(call(client, device), { code: 'COMMAND_FAILED' })
      assert.equal(client.leaseOf(IOS), lease, String(call))
      fake.devices.fail = () => ({
        status: 409,
        code: 'LEASE_EXPIRED',
        message: 'lease gone'
      })
      await assert.rejects(call(client, device), { code: 'LEASE_EXPIRED' })
      assert.equal(client.leaseOf(IOS), undefined, String(call))
      fake.devices.fail = undefined
    }
  })

  it('assertScreenshot uploads its local reference, and brings the capture back', async () => {
    const { fake, device, runDir } = await attached()
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-golden-'))
    const key = 'platform/devices/tour#tour/wallets-listed-ios-phone'
    const reference = join(dir, 'goldens-in', `${key}.png`)
    mkdirSync(dirname(reference), { recursive: true })
    writeFileSync(reference, PNG)
    const answer = await device.assertScreenshot({
      path: reference,
      requireBaseline: true,
      captureOut: `goldens/${key}.png`,
      thresholdPercentage: 99.5
    })
    const compared = answer.data as any
    assert.equal(compared.matchPercentage, 100)
    // capturePath is a path on the node's host, which artifacts refuses; the
    // capture itself is under the run's directory:
    assert.ok(String(compared.capturePath).startsWith(HOST_REPORTS))
    await assert.rejects(
      device.media.artifact(compared.capturePath),
      /FORBIDDEN/
    )
    assert.ok(readFileSync(join(runDir, 'goldens', `${key}.png`)).equals(PNG))
    const sent = fake.devices.commands.slice(-1)[0].body
    assert.equal(
      sent.path,
      `blob:sha256:${sha(PNG)}/wallets-listed-ios-phone.png`
    )
    assert.equal(sent.thresholdPercentage, 99.5)
    // A failed step carries its data, and its capture comes back too:
    await assert.rejects(
      device.assertScreenshot({
        path: join(dir, 'none.png'),
        requireBaseline: true,
        captureOut: 'goldens/none.png'
      }),
      (error: MasonError) => {
        assert.ok(error instanceof MasonError)
        assert.equal(error.code, 'COMMAND_FAILED')
        assert.equal((resultOf(error).data as any).code, 'BASELINE_MISSING')
        assert.equal(resultOf(error).outputs?.length, 1)
        assert.equal(statusOf(error), 'failed')
        return true
      }
    )
    assert.ok(existsSync(join(runDir, 'goldens', 'none.png')))
  })
})

describe('EdgeDevice commands', () => {
  const specs = Object.entries(COMMANDS) as Array<[string, CommandSpec]>
  /** Each input field a command takes as a local file, from COMMANDS. */
  const inputs = specs.flatMap(([name, spec]) =>
    Object.entries(spec.files ?? {})
      .filter(([, mark]) => mark.kind === 'path')
      .map(([field, mark]) => ({ name, field, suffix: mark.suffix }))
  )

  const lastBody = (fake: FakeMason): any =>
    fake.devices.commands.slice(-1)[0].body

  /** A local file and the ref it is uploaded as. */
  function localFile(dir: string, name: string): { file: string; ref: string } {
    const bytes = Buffer.from(`${dir}/${name}`)
    writeFileSync(join(dir, name), bytes)
    return { file: join(dir, name), ref: `blob:sha256:${sha(bytes)}/${name}` }
  }

  it('has a method for every command, and nothing of the lease', async () => {
    const { fake, device } = await attached()
    for (const [name] of specs)
      assert.equal(typeof (device as any)[name], 'function', name)
    assert.ok(specs.some(([name]) => name === 'addMedia'))
    for (const name of ['release', 'renew', 'lease', 'detach', 'id'])
      assert.equal(name in device, false, name)
    // Each posts Mason's command of its name:
    for (const [name, spec] of specs) {
      const before = fake.devices.seen.length
      await (device as any)
        [name](...(spec.valueLess ? [] : [{}]))
        .catch(() => undefined)
      assert.deepEqual(
        fake.devices.seen
          .slice(before)
          .filter(row => row.method === 'POST')
          .map(row => row.path),
        [`devices/${IOS}/commands/${name}`]
      )
    }
  })

  it('sends a command the types do not have by name', async () => {
    const { fake, device } = await attached()
    const answer = await device.command(
      'brandNew',
      { speed: 2 },
      { loud: true }
    )
    assert.equal(answer.type, 'brandNew')
    assert.deepEqual(lastBody(fake), { speed: 2, loud: true })
  })

  it("builds a command's value as the library does", async () => {
    const { fake, device } = await attached()
    await device.removeMedia()
    assert.equal(lastBody(fake), null)
    const sent = fake.devices.seen.length
    await assert.rejects(
      (device as any).back({}),
      /TypeError: back takes no value/
    )
    assert.equal(fake.devices.seen.length, sent)
    await device.tapOn('Sign in')
    assert.equal(lastBody(fake), 'Sign in')
    await device.tapOn('Sign in', { optional: true })
    assert.deepEqual(lastBody(fake), { text: 'Sign in', optional: true })
    await device.setDarkMode(false)
    assert.equal(lastBody(fake), false)
  })

  it("takes the library's per-call options, a signal among them", async () => {
    const { device } = await attached()
    const stop = new AbortController()
    stop.abort()
    await assert.rejects(
      device.command('tapOn', 'x', { signal: stop.signal }),
      { code: 'INTERRUPTED' }
    )
  })

  it("uploads every local input file, a relative one from the run's directory", async () => {
    const { fake, device, runDir } = await attached()
    assert.ok(inputs.length >= 7)
    for (const { name, field, suffix } of inputs) {
      const { file, ref } = localFile(runDir, `${name}${suffix ?? '.png'}`)
      const list = field.endsWith('s')
      for (const given of [file, `${name}${suffix ?? '.png'}`]) {
        await (device as any)
          [name]({ [field]: list ? [given] : given })
          .catch((error: MasonError) => {
            // The fake fails a comparison it has no reference for:
            assert.equal(error.code, 'COMMAND_FAILED', name)
          })
        assert.deepEqual(
          lastBody(fake)[field],
          list ? [ref] : ref,
          `${name} ${field}`
        )
      }
    }
  })

  it('uploads a local flow file, as a bundle', async () => {
    const { fake, device, runDir } = await attached()
    writeFileSync(
      join(runDir, 'flow.yaml'),
      'appId: co.edgesecure.app\n---\n- tapOn: Sign in\n'
    )
    const blobs = fake.devices.blobs.size
    await device.runFlow({ file: 'flow.yaml' })
    assert.equal(fake.devices.commands.slice(-1)[0].name, 'runFlow')
    assert.match(
      lastBody(fake).file,
      /^bundle:sha256:[0-9a-f]{64}\/flow\.yaml$/
    )
    // The flow and its bundle's manifest:
    assert.equal(fake.devices.blobs.size, blobs + 2)
  })

  it("brings an output file back into the run's directory", async () => {
    const { device, runDir } = await attached()
    await device.takeScreenshot({ path: 'shots/wallets.png' })
    assert.ok(readFileSync(join(runDir, 'shots', 'wallets.png')).equals(PNG))
  })
})

describe('checkDevicesKey', () => {
  it('checks the work key against the devices routes, granting nothing', async () => {
    const released: string[] = []
    const refused = (code: ErrorCode): Error => MasonError.of(code, 'no device')
    const good = await checkDevicesKey({
      list: async () => [{ id: 'phone-1@lab' } as any],
      lease: async device => {
        assert.equal(device, NO_SUCH_DEVICE)
        throw refused('DEVICE_NOT_FOUND')
      },
      release: async id => {
        released.push(id)
      }
    })
    assert.deepEqual(
      good.map(row => row.ok),
      [true, true]
    )
    assert.match(good[0].line, /1 device\(s\) listed/)
    const bad = await checkDevicesKey({
      list: async () => {
        throw new Error('needs testDevices.read')
      },
      lease: async () => {
        throw new Error('needs testDevices.lease')
      },
      release: async () => undefined
    })
    assert.deepEqual(
      bad.map(row => [row.ok, row.line]),
      [
        [false, 'testDevices.read: needs testDevices.read'],
        [false, 'testDevices.lease: needs testDevices.lease']
      ]
    )
    // A 404 that names no code says nothing of the key, whatever its body:
    for (const body of ['<html>no such page</html>', '']) {
      const elsewhere = await checkDevicesKey({
        list: async () => [],
        lease: async () => {
          throw MasonError.fromResponse(404, body)
        },
        release: async () => undefined
      })
      assert.equal(elsewhere[1].ok, false, body)
    }
    const granted = await checkDevicesKey({
      list: async () => [],
      lease: async () => ({ id: 'lease-9@lab', device: NO_SUCH_DEVICE } as any),
      release: async id => {
        released.push(id)
      }
    })
    assert.equal(granted[1].ok, false)
    assert.deepEqual(released, ['lease-9@lab'])
  })
})
