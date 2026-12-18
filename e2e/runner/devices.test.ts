import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { MasonError } from '@edge.app/mason'
import {
  COMMANDS,
  type CommandSpec,
  type ErrorCode,
  type StepResult
} from '@edge.app/mason-types/testing'

import type { EdgeDevice } from '../core/device'
import type { MasonHttpRequest } from './compositions/build/mason'
import {
  checkDevicesKey,
  type DevicesClient,
  devicesClient,
  errorCodeOf,
  IOS_TYPING_FREQUENCY,
  masonDevices,
  NO_SUCH_DEVICE,
  permissionOf,
  retryableAnswer
} from './devices'
import { statusOf, wireStatusOf } from './errors'
import { outageOf } from './masonOutage'
import { forgetAll, hide } from './redact'
import {
  envelope,
  type FakeMason,
  fakeMason,
  HOST_REPORTS,
  PNG,
  testTarget
} from './test/fakeMason'

const IOS = 'phone-1@lab'
const ANDROID = 'phone-2@lab'

afterEach(() => {
  forgetAll()
})

function setup(
  options: { transport?: FakeMason['transport']; ids?: string[] } = {}
): {
  fake: FakeMason
  client: DevicesClient
  sleeps: number[]
  lines: string[]
} {
  const fake = fakeMason()
  fake.devices.addPhone({ id: IOS, platform: 'ios' })
  fake.devices.addPhone({ id: ANDROID, platform: 'android' })
  const sleeps: number[] = []
  let id = 0
  const client = devicesClient({
    target: testTarget({ key: fake.devices.key }),
    transport: options.transport ?? fake.transport,
    sleep: async ms => {
      sleeps.push(ms)
    },
    newId: () => options.ids?.[id] ?? `req-${++id}`
  })
  return { fake, client, sleeps, lines: [] }
}

function appFile(
  bytes = Buffer.from('an app, byte for byte\n'.repeat(500))
): string {
  const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-devices-'))
  const file = join(dir, 'edge-41.ipa')
  writeFileSync(file, bytes)
  return file
}

const sha = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex')

/** A failed step's own answer, as the library's error carries it. */
const resultOf = (error: MasonError): StepResult => error.result as StepResult

describe('devices.ts', () => {
  it('lists the target and leases with the label as holder text, no attach', async () => {
    const { fake, client } = setup()
    const listed = await client.list()
    assert.deepEqual(
      listed.map(device => device.id),
      [IOS, ANDROID]
    )
    const lease = await client.lease(IOS, {
      ttlSec: 7200,
      label: 'edge-e2e run-1'
    })
    assert.equal(lease.device, IOS)
    assert.equal(lease.holder, fake.devices.holder)
    assert.equal(lease.label, 'edge-e2e run-1')
    const posted = fake.devices.seen.find(row => row.path === 'leases')
    assert.equal(posted?.requestId, 'req-1')
    assert.equal(fake.devices.leases.get(lease.id)?.ttlSec, 7200)
    assert.equal(client.leaseOf(IOS), lease.id)
    assert.equal(fake.devices.phones[0].attached, undefined)
    assert.equal((await client.renew(lease.id, 600)).ttlSec, 600)
    assert.equal(fake.devices.leases.get(lease.id)?.ttlSec, 600)
    await client.release(lease.id)
    assert.deepEqual(
      fake.devices.seen.slice(-1).map(row => [row.method, row.path]),
      [['DELETE', `leases/${lease.id}`]]
    )
    assert.equal(fake.devices.leases.size, 0)
    assert.equal(client.leaseOf(IOS), undefined)
  })

  it('sends the lease on every device request and a fresh request id on each command', async () => {
    const { fake, client } = setup()
    const lease = await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const file = appFile()
    const app = await client.upload(IOS, file)
    await client.install(IOS, { app })
    const device = await client.attach(IOS, {
      platform: 'ios',
      appId: 'co.edgesecure.app'
    })
    await device.tapOn({ text: 'Sign in' })
    await device.inputText({ text: 'hello' })
    await device.back()
    for (const row of fake.devices.seen.filter(item =>
      item.path.startsWith('devices/')
    ))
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
    assert.ok(
      fake.devices.seen.find(row => row.path.endsWith('/apps'))?.requestId !=
        null
    )
    assert.deepEqual(fake.devices.commands[0].body, { text: 'Sign in' })
    assert.equal(fake.devices.commands[2].body, undefined)
  })

  it('keeps the request id through transport retries, and runs the call once', async () => {
    const fake = fakeMason()
    fake.devices.addPhone({ id: IOS, platform: 'ios' })
    let resets = 0
    let peers = 0
    let gateways = 0
    const transport = async (request: MasonHttpRequest): Promise<any> => {
      if (request.url.pathname.endsWith('/commands/tapOn')) {
        if (resets++ === 0)
          throw Object.assign(new Error('read ECONNRESET'), {
            code: 'ECONNRESET'
          })
        const answer = await fake.transport(request)
        if (peers++ === 0)
          return envelope({
            status: 503,
            code: 'PEER_UNAVAILABLE',
            message: 'relinking'
          })
        if (gateways++ === 0)
          return {
            status: 504,
            headers: {},
            body: Buffer.from('<html>gateway</html>')
          }
        return answer
      }
      return await fake.transport(request)
    }
    const sleeps: number[] = []
    const client = devicesClient({
      target: testTarget({ key: fake.devices.key }),
      transport,
      sleep: async ms => {
        sleeps.push(ms)
      }
    })
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const device = await client.attach(IOS, {
      platform: 'ios',
      appId: 'co.edgesecure.app'
    })
    const answer = await device.tapOn({ text: 'Sign in' })
    assert.equal(answer.ok, true)
    const tried = fake.devices.seen.filter(row =>
      row.path.endsWith('/commands/tapOn')
    )
    assert.equal(tried.length, 3)
    assert.equal(new Set(tried.map(row => row.requestId)).size, 1)
    // Mason ran it once; the other answers were replays of its outcome:
    assert.equal(
      fake.devices.commands.filter(row => row.name === 'tapOn').length,
      1
    )
    assert.deepEqual(sleeps, [500, 1000, 2000])
    // A deliberate second attempt is a new call, with a new id:
    await device.tapOn({ text: 'Sign in' })
    const again = fake.devices.seen.filter(row =>
      row.path.endsWith('/commands/tapOn')
    )
    assert.notEqual(again[again.length - 1].requestId, tried[0].requestId)
  })

  it('stops retrying after three, and never retries the engine DEVICE_ERROR', async () => {
    const { fake, client, sleeps } = setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const device = await client.attach(IOS, { platform: 'ios', appId: 'a' })
    fake.devices.fail = ({ path }) =>
      path.endsWith('/tapOn')
        ? { status: 503, code: 'PEER_UNAVAILABLE', message: 'away' }
        : path.endsWith('/killApp')
        ? { status: 502, code: 'DEVICE_ERROR', message: 'WDA died' }
        : undefined
    await assert.rejects(device.tapOn({ text: 'x' }), (error: MasonError) => {
      assert.ok(error instanceof MasonError)
      assert.equal(error.code, 'PEER_UNAVAILABLE')
      assert.equal(error.reason, 'away')
      return true
    })
    assert.deepEqual(sleeps, [500, 1000, 2000])
    await assert.rejects(
      device.killApp({ appId: 'a' }),
      /WDA died \(DEVICE_ERROR\)/
    )
    assert.equal(
      fake.devices.seen.filter(row => row.path.endsWith('/killApp')).length,
      1
    )
    // A network failure beyond the retries is thrown as it is:
    const dead = devicesClient({
      target: testTarget({ key: 'test-devices-key-0001' }),
      transport: async () => {
        throw Object.assign(new Error('connect ECONNREFUSED'), {
          code: 'ECONNREFUSED'
        })
      },
      sleep: async () => undefined
    })
    assert.equal(dead.name, 'mason.example.test')
    await assert.rejects(dead.list(), /ECONNREFUSED/)
    await assert.rejects(
      devicesClient({
        target: testTarget({ key: 'test-devices-key-0001' }),
        transport: async () => {
          throw new Error('certificate expired')
        }
      }).list(),
      /certificate expired/
    )
  })

  it("throws the library's error, with the step's data and outputs from the answer or its details", async () => {
    const { fake, client } = setup()
    fake.devices.fail = () => ({
      status: 422,
      code: 'COMMAND_FAILED',
      message: 'differs',
      step: 'assertScreenshot: k.png',
      data: { matchPercentage: 80 }
    })
    await assert.rejects(client.list(), (thrown: any) => {
      assert.ok(thrown instanceof MasonError)
      assert.equal(thrown.reason, 'differs')
      assert.equal(thrown.step, 'assertScreenshot: k.png')
      assert.deepEqual(resultOf(thrown).data, { matchPercentage: 80 })
      assert.equal(resultOf(thrown).outputs, undefined)
      return true
    })
    const viaDetails = devicesClient({
      target: testTarget({ key: 'test-devices-key-0001' }),
      transport: async () => ({
        status: 422,
        headers: {},
        body: Buffer.from(
          JSON.stringify({
            ok: false,
            error: {
              code: 'COMMAND_FAILED',
              message: 'differs',
              details: {
                data: { matchPercentage: 90 },
                outputs: ['outputs/ab12cd34/goldens/k.png']
              }
            }
          })
        )
      })
    })
    await assert.rejects(viaDetails.list(), (thrown: any) => {
      assert.ok(thrown instanceof MasonError)
      assert.equal(thrown.message, 'differs (COMMAND_FAILED)')
      assert.deepEqual(resultOf(thrown).outputs, [
        'outputs/ab12cd34/goldens/k.png'
      ])
      assert.deepEqual(resultOf(thrown).data, { matchPercentage: 90 })
      return true
    })
  })

  it('reads the error code from the header when the answer has no body', async () => {
    const { fake, client } = setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    fake.devices.fail = ({ method }) =>
      method === 'GET'
        ? { status: 409, code: 'LEASE_EXPIRED', message: '', bare: true }
        : undefined
    const device = await client.attach(IOS, { platform: 'ios', appId: 'a' })
    await assert.rejects(device.screenshot(), (error: MasonError) => {
      assert.equal(error.code, 'LEASE_EXPIRED')
      assert.equal(error.result, undefined)
      return true
    })
    assert.equal(
      errorCodeOf({
        status: 404,
        headers: {},
        body: Buffer.from('{"error":"x"}')
      }),
      undefined
    )
    assert.equal(
      errorCodeOf({ status: 500, headers: {}, body: Buffer.from('not json') }),
      undefined
    )
    assert.equal(
      retryableAnswer({ status: 502, headers: {}, body: Buffer.alloc(0) }),
      true
    )
    assert.equal(
      retryableAnswer(
        envelope({ status: 502, code: 'DEVICE_ERROR', message: 'x' })
      ),
      false
    )
    // An engine that is not there answers Mason's own JSON:
    fake.devices.fail = () => undefined
    const engine = devicesClient({
      target: testTarget({ key: fake.devices.key }),
      transport: async () => ({
        status: 500,
        headers: {},
        body: Buffer.from(
          JSON.stringify({ error: 'The device engine is restarting' })
        )
      })
    })
    await assert.rejects(engine.list(), (error: MasonError) => {
      assert.equal(error.code, 'INTERNAL')
      assert.equal(wireStatusOf(error), 500)
      assert.match(error.message, /The device engine is restarting/)
      return true
    })
  })

  it('blocks on a refused key, naming the file and the permission', async () => {
    const { fake, client } = setup()
    fake.devices.permissions = ['testDevices.read']
    await client.list()
    await assert.rejects(
      client.lease(IOS, { ttlSec: 60, label: 'x' }),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(
          error.message,
          /mason\.example\.test answered 403 to POST leases: your work key \(MASON_API_KEY\) needs testDevices\.lease/
        )
        return true
      }
    )
    fake.devices.key = 'another-key-entirely'
    await assert.rejects(
      client.list(),
      /answered 401 to GET devices: .*needs testDevices\.read/
    )
    assert.equal(
      permissionOf('GET', 'devices/x@lab/screenshot'),
      'testDevices.lease'
    )
    assert.equal(permissionOf('HEAD', 'leases/x'), 'testDevices.read')
    assert.equal(permissionOf('DELETE', 'leases/x'), 'testDevices.lease')
  })

  it('names the step Mason reports in the error message', async () => {
    const { fake, client } = setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const device = await client.attach(IOS, { platform: 'ios', appId: 'app' })
    fake.devices.fail = request =>
      request.path.endsWith('/commands/tapOn')
        ? {
            status: 422,
            code: 'COMMAND_FAILED',
            message: 'no such element',
            step: 'tapOn: id="signIn"'
          }
        : undefined
    await assert.rejects(
      async () => await device.tapOn({ id: 'signIn' }),
      /^MasonError: tapOn: id="signIn": no such element \(COMMAND_FAILED\)$/
    )
  })

  it('never puts the bearer key in a message or a line', async () => {
    const { fake, client } = setup()
    fake.devices.fail = () => ({
      status: 422,
      code: 'COMMAND_FAILED',
      message: 'nope'
    })
    const seen: string[] = []
    try {
      await client.lease(IOS, { ttlSec: 60, label: 'x' })
    } catch (error) {
      seen.push(String((error as Error).message), JSON.stringify(error))
    }
    for (const text of seen)
      assert.equal(text.includes(fake.devices.key), false)
    assert.equal(hide(`Bearer ${fake.devices.key}`), 'Bearer <hidden>')
  })

  it('uploads byte for byte, skips a blob the node has, and resumes after a dropped connection', async () => {
    const { fake, client, sleeps } = setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const bytes = Buffer.from('0123456789abcdef'.repeat(4096))
    const file = appFile(bytes)
    fake.devices.dropUploadAt = 10_000
    const ref = await client.upload(IOS, file)
    assert.equal(ref, `blob:sha256:${sha(bytes)}/edge-41.ipa`)
    assert.ok(fake.devices.blobs.get(sha(bytes))?.equals(bytes) === true)
    const puts = fake.devices.seen.filter(row => row.method === 'PUT')
    assert.equal(puts.length, 2)
    assert.equal(puts[0].range, undefined)
    assert.equal(
      puts[1].range,
      `bytes 10000-${bytes.length - 1}/${bytes.length}`
    )
    assert.deepEqual(sleeps, [500])
    // Already there: one HEAD, no PUT.
    const before = fake.devices.seen.length
    assert.equal(await client.upload(IOS, file), ref)
    assert.deepEqual(
      fake.devices.seen.slice(before).map(row => row.method),
      ['HEAD']
    )
    // An install takes the blob ref:
    assert.deepEqual(await client.install(IOS, { app: ref }), {
      appId: 'co.edgesecure.app'
    })
    assert.equal(fake.devices.phones[0].installed, ref)
    // A refused HEAD (no lease) is an error with its header's code:
    await assert.rejects(client.upload(ANDROID, file), /LEASE_REQUIRED/)
  })

  it('retries an upload the node answers 503, and gives up after three', async () => {
    const { fake, client, sleeps } = setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const file = appFile()
    fake.devices.fail = ({ method }) =>
      method === 'PUT'
        ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
        : undefined
    // The last 503 is Mason's own error, so the outage watch rides it:
    await assert.rejects(client.upload(IOS, file), (error: MasonError) => {
      assert.ok(error instanceof MasonError)
      assert.equal(error.code, 'DAEMON_UNAVAILABLE')
      assert.equal(outageOf(error), 'DAEMON_UNAVAILABLE')
      return true
    })
    assert.deepEqual(sleeps, [500, 1000, 2000])
    fake.devices.fail = ({ method }) =>
      method === 'PUT'
        ? { status: 400, code: 'USAGE', message: 'bad range' }
        : undefined
    await assert.rejects(client.upload(IOS, file), /bad range \(USAGE\)/)
    fake.devices.fail = ({ method }) =>
      method === 'HEAD'
        ? { status: 503, code: 'PEER_UNAVAILABLE', message: '', bare: true }
        : undefined
    sleeps.length = 0
    await assert.rejects(client.upload(IOS, file), (error: MasonError) => {
      assert.equal(error.code, 'PEER_UNAVAILABLE')
      assert.equal(outageOf(error), 'PEER_UNAVAILABLE')
      return true
    })
    assert.equal(sleeps.length, 3)
    // A connection that keeps dropping is thrown as it is:
    fake.devices.fail = undefined
    const dropping = devicesClient({
      target: testTarget({ key: fake.devices.key }),
      transport: async request => {
        if (request.method === 'PUT')
          throw Object.assign(new Error('socket hang up'), {
            code: 'ECONNRESET'
          })
        return await fake.transport(request)
      },
      sleep: async () => undefined
    })
    await dropping.lease(ANDROID, { ttlSec: 60, label: 'x' })
    await assert.rejects(
      dropping.upload(ANDROID, appFile(Buffer.from('other bytes'))),
      /socket hang up/
    )
  })

  it("is a harness error, not blocked, when an upload's HEAD is refused LEASE_EXPIRED in the header", async () => {
    const { fake, client } = setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    fake.devices.fail = ({ method }) =>
      method === 'HEAD'
        ? { status: 409, code: 'LEASE_EXPIRED', message: '', bare: true }
        : undefined
    await assert.rejects(client.upload(IOS, appFile()), (error: MasonError) => {
      assert.equal(error.code, 'LEASE_EXPIRED')
      assert.equal(wireStatusOf(error), undefined)
      assert.equal(statusOf(error), 'harness-error')
      return true
    })
    // A header code the library does not know falls back to the status:
    fake.devices.fail = ({ method }) =>
      method === 'HEAD'
        ? { status: 500, code: 'BRAND_NEW', message: '', bare: true }
        : undefined
    await assert.rejects(client.upload(IOS, appFile()), { code: 'INTERNAL' })
  })

  it('attaches with the installed blob as appFile, every time; the fake refuses an iOS clearState without one', async () => {
    const { fake, client } = setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const bare = await client.attach(IOS, {
      platform: 'ios',
      appId: 'co.edgesecure.app'
    })
    await assert.rejects(
      bare.clearState({ appId: 'co.edgesecure.app' }),
      /clearState on real iOS devices requires --app-file .*\(COMMAND_FAILED\)/
    )
    await client.detach(IOS)
    const ref = await client.upload(IOS, appFile())
    await client.install(IOS, { app: ref })
    const device = await client.attach(IOS, {
      platform: 'ios',
      appId: 'co.edgesecure.app'
    })
    await device.clearState({ appId: 'co.edgesecure.app' })
    await client.detach(IOS)
    await client.attach(IOS, { platform: 'ios', appId: 'co.edgesecure.app' })
    const attaches = fake.devices.seen.filter(row =>
      row.path.endsWith('/attach')
    )
    assert.equal(attaches.length, 3)
    assert.deepEqual(fake.devices.phones[0].attached, {
      platform: 'ios',
      appId: 'co.edgesecure.app',
      appFile: ref,
      typingFrequency: IOS_TYPING_FREQUENCY
    })
    // The harness's attach client is the same:
    const harnessDevice = await masonDevices(client).attach(IOS, {
      platform: 'ios',
      appId: 'co.edgesecure.app'
    })
    assert.equal(await harnessDevice.foregroundApp(), 'co.edgesecure.app')
    assert.equal(fake.devices.phones[0].attached?.appFile, ref)
  })

  it("slows an iPhone's typing to IOS_TYPING_FREQUENCY and leaves Android's alone", async () => {
    const { fake, client } = setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    await client.lease(ANDROID, { ttlSec: 60, label: 'x' })
    await client.attach(IOS, { platform: 'ios', appId: 'co.edgesecure.app' })
    await client.attach(ANDROID, {
      platform: 'android',
      appId: 'co.edgesecure.app'
    })
    const [ios, android] = [IOS, ANDROID].map(id =>
      fake.devices.phones.find(phone => phone.id === id)
    )
    assert.equal(ios?.attached?.typingFrequency, IOS_TYPING_FREQUENCY)
    assert.equal(IOS_TYPING_FREQUENCY, 10)
    assert.ok(android?.attached != null)
    assert.equal('typingFrequency' in android.attached, false)
  })

  it('reads the screenshot, hierarchy, foreground app and artifacts', async () => {
    const { fake, client } = setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const device = await client.attach(IOS, {
      platform: 'ios',
      appId: 'co.edgesecure.app'
    })
    assert.ok(Buffer.from(await device.screenshot()).equals(PNG))
    assert.equal((await device.hierarchy()).type, 'Root')
    assert.equal(await device.foregroundApp(), 'co.edgesecure.app')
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

  it('assertScreenshot uploads its local reference, and passes captureOut through for the harness to fetch', async () => {
    const { fake, client } = setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const device = await client.attach(IOS, {
      platform: 'ios',
      appId: 'co.edgesecure.app'
    })
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-golden-'))
    const key = 'platform/devices/tour#tour/wallets-listed-ios-phone'
    const reference = join(dir, 'goldens-in', `${key}.png`)
    mkdirSync(dirname(reference), { recursive: true })
    writeFileSync(reference, PNG)
    const answer = await device.assertScreenshot({
      path: reference,
      mask: [{ id: 'walletListRow.My Bitcoin.BTC' }],
      requireBaseline: true,
      captureOut: `goldens/${key}.png`,
      thresholdPercentage: 99.5
    })
    const compared = answer.data as any
    assert.equal(compared.matchPercentage, 100)
    // capturePath is a path on the node's host, which artifacts refuses;
    // the harness reads the capture through the step's outputs instead:
    assert.ok(String(compared.capturePath).startsWith(HOST_REPORTS))
    await assert.rejects(
      device.media.artifact(compared.capturePath),
      /FORBIDDEN/
    )
    const hash8 = sha(Buffer.from(`goldens/${key}.png`)).slice(0, 8)
    assert.deepEqual(answer.outputs, [`outputs/${hash8}/goldens/${key}.png`])
    assert.ok(
      Buffer.from(
        await device.media.artifact(answer.outputs?.[0] ?? '')
      ).equals(PNG)
    )
    const sent = fake.devices.commands.find(
      row => row.name === 'assertScreenshot'
    )?.body
    assert.equal(
      sent.path,
      `blob:sha256:${sha(PNG)}/wallets-listed-ios-phone.png`
    )
    assert.deepEqual(sent.mask, [{ id: 'walletListRow.My Bitcoin.BTC' }])
    assert.equal(sent.captureOut, `goldens/${key}.png`)
    assert.equal(sent.thresholdPercentage, 99.5)
    // A failed step carries its data, for the harness to read:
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
        // A failed step's outputs reach the error, for the harness:
        const hash8 = sha(Buffer.from('goldens/none.png')).slice(0, 8)
        assert.deepEqual(resultOf(error).outputs, [
          `outputs/${hash8}/goldens/none.png`
        ])
        assert.equal(statusOf(error), 'failed')
        return true
      }
    )
    assert.equal(
      fake.devices.commands.slice(-1)[0].body.path,
      join(dir, 'none.png')
    )
  })
  it('reads a live stream for its seconds over HTTPS, and answers what it read', async () => {
    const fake = fakeMason()
    fake.devices.addPhone({ id: IOS, platform: 'ios' })
    const served = await fake.serve()
    try {
      const client = devicesClient({
        target: testTarget({
          origin: served.url,
          pin: served.pin,
          key: fake.devices.key
        })
      })
      await client.lease(IOS, { ttlSec: 60, label: 'x' })
      const device = await client.attach(IOS, { platform: 'ios', appId: 'a' })
      const started = Date.now()
      const bytes = await device.media.stream({ seconds: 0.4, fps: 15 })
      const took = Date.now() - started
      assert.ok(took >= 350 && took < 3000, String(took))
      assert.ok(bytes.length >= fake.devices.streamChunk.length * 2)
      assert.ok(Buffer.from(bytes).subarray(4, 8).equals(Buffer.from('ftyp')))
      assert.match(
        fake.devices.seen.slice(-1)[0].path,
        /stream\?fps=15&audio=false$/
      )
      // The upload over the real transport, with a dropped connection:
      fake.devices.dropUploadAt = 5000
      const file = appFile(Buffer.alloc(20000, 7))
      const ref = await client.upload(IOS, file)
      assert.ok(
        fake.devices.blobs
          .get(ref.split(':')[2].split('/')[0])
          ?.equals(Buffer.alloc(20000, 7)) === true
      )
      // A wrong pin names the work key's source:
      const wrong = devicesClient({
        target: testTarget({
          origin: served.url,
          pin: 'sha256//AAAA',
          key: fake.devices.key
        })
      })
      await assert.rejects(
        wrong.list(),
        /Mason's certificate at https:\/\/127\.0\.0\.1:\d+ does not match the pin of your work key \(MASON_API_KEY\)/
      )
    } finally {
      await served.close()
    }
  })
})

describe('EdgeDevice commands', () => {
  const specs = Object.entries(COMMANDS) as Array<[string, CommandSpec]>
  /** Each input field a command takes as a local file, from COMMANDS. */
  const inputs = specs.flatMap(([name, spec]) =>
    Object.entries(spec.files ?? {})
      .filter(([, mark]) => mark.kind === 'path')
      .map(([field, mark]) => ({ name, spec, field, suffix: mark.suffix }))
  )

  async function attached(): Promise<{ fake: FakeMason; device: EdgeDevice }> {
    const { fake, client } = setup()
    await client.lease(IOS, { ttlSec: 60, label: 'x' })
    const device = await client.attach(IOS, { platform: 'ios', appId: 'a' })
    return { fake, device }
  }

  const lastBody = (fake: FakeMason): any =>
    fake.devices.commands.slice(-1)[0].body

  /** A local file and the ref it is uploaded as. */
  function localFile(name: string): { file: string; ref: string } {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-input-'))
    const bytes = Buffer.from(`${dir}/${name}`)
    writeFileSync(join(dir, name), bytes)
    return { file: join(dir, name), ref: `blob:sha256:${sha(bytes)}/${name}` }
  }

  it('has a method for every command, and nothing of the lease', async () => {
    const { fake, device } = await attached()
    for (const [name] of specs)
      assert.equal(typeof (device as any)[name], 'function', name)
    assert.ok(specs.some(([name]) => name === 'addMedia'))
    assert.ok(specs.some(([name]) => name === 'removeMedia'))
    for (const name of ['release', 'renew', 'lease', 'detach', 'id'])
      assert.equal(name in device, false, name)
    // Each posts Mason's command of its name:
    for (const [name, spec] of specs) {
      const before = fake.devices.seen.length
      await (device as any)
        [name](...(spec.valueLess ? [] : [{}]))
        .catch(() => undefined)
      assert.deepEqual(
        fake.devices.seen.slice(before).map(row => [row.method, row.path]),
        [['POST', `devices/${IOS}/commands/${name}`]]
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
    assert.equal(fake.devices.commands[0].name, 'brandNew')
    assert.deepEqual(lastBody(fake), { speed: 2, loud: true })
  })

  it("builds a command's value as the library does", async () => {
    const { fake, device } = await attached()
    await device.removeMedia()
    assert.equal(lastBody(fake), undefined)
    const sent = fake.devices.seen.length
    await assert.rejects(
      (device as any).back({}),
      /TypeError: back takes no value/
    )
    assert.equal(fake.devices.seen.length, sent)
    await device.tapOn('Sign in')
    assert.equal(lastBody(fake), 'Sign in')
    await device.tapOn('Sign in', { optional: true, timeout: undefined })
    assert.deepEqual(lastBody(fake), { text: 'Sign in', optional: true })
    await device.setDarkMode(false)
    assert.equal(lastBody(fake), false)
  })

  it("takes the library's per-call options, and refuses a signal", async () => {
    const { fake, device } = await attached()
    const { file, ref } = localFile('qr.png')
    await device.addMedia({ files: [basename(file)] }, {
      cwd: dirname(file),
      wait: false
    } as any)
    assert.deepEqual(lastBody(fake), { files: [ref] })
    assert.match(
      fake.devices.seen.slice(-1)[0].path,
      /commands\/addMedia\?wait=false$/
    )
    const sent = fake.devices.seen.length
    await assert.rejects(
      device.command('tapOn', 'x', { signal: new AbortController().signal }),
      /tapOn: signal is not supported/
    )
    assert.equal(fake.devices.seen.length, sent)
  })

  for (const { name, spec, field, suffix } of inputs) {
    it(`uploads ${name}'s ${field}`, async () => {
      const { fake, device } = await attached()
      const run = (device as any)[name]
      const one = localFile(`one${suffix ?? '.png'}`)
      const two = localFile(`two${suffix ?? '.png'}`)
      const send = async (value: unknown): Promise<any> => {
        await run(value).catch((error: MasonError) => {
          // The fake fails a comparison it has no reference for:
          assert.equal(error.code, 'COMMAND_FAILED')
        })
        return lastBody(fake)
      }
      assert.deepEqual(await send({ [field]: one.file, label: 'l' }), {
        [field]: one.ref,
        label: 'l'
      })
      assert.ok(fake.devices.blobs.has(one.ref.split(':')[2].split('/')[0]))
      assert.deepEqual(await send({ [field]: [one.file, two.file, 7] }), {
        [field]: [one.ref, two.ref, 7]
      })
      // A bare value, or a bare list, stands for the bare field:
      if (spec.bareField === field) {
        assert.equal(await send(one.file), one.ref)
        assert.deepEqual(await send([one.file, two.file]), [one.ref, two.ref])
      }
      // A ref, a missing file and a directory are sent as given:
      const missing = `${one.file}.missing${suffix ?? ''}`
      for (const given of [one.ref, missing, dirname(one.file), ''])
        assert.deepEqual(await send({ [field]: given }), { [field]: given })
      // With a suffix, only a value that ends in it names a file:
      if (suffix != null) {
        const other = localFile('script.txt')
        assert.deepEqual(await send({ [field]: other.file }), {
          [field]: other.file
        })
      }
    })
  }

  it('sends flow and output fields as given', async () => {
    const { fake, device } = await attached()
    const { file } = localFile('flow.yaml')
    await device.runFlow({ file })
    assert.deepEqual(lastBody(fake), { file })
    await device.takeScreenshot({ path: file })
    assert.deepEqual(lastBody(fake), { path: file })
    await device.takeScreenshot(file)
    assert.equal(lastBody(fake), file)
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
    // A 404 that names no code says nothing of the key:
    const elsewhere = await checkDevicesKey({
      list: async () => [],
      lease: async () => {
        throw MasonError.fromResponse(404, '<html>no such page</html>')
      },
      release: async () => undefined
    })
    assert.equal(elsewhere[1].ok, false)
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
