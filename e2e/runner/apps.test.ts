import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { isMasonError, MasonError } from '@edge.app/mason'

import {
  type AppPhase,
  chooserAppOf,
  chooserRow,
  chooserTitle,
  chooserTree,
  installBuild,
  LINK_PICTURE,
  localBuild,
  otherEdgeApp,
  pickChooserApp,
  pointAtStack,
  putPhoneBack,
  STACK_LINK_RETRY_MS,
  STACK_LINK_TRIES,
  STACK_REFUSED,
  STACK_SET,
  stopApp,
  stopAppWithin
} from './apps'
import { type DevicesClient, devicesClient } from './devices'
import { HarnessFault } from './errors'
import { type FakeMason, fakeMason, TEST_WORK_KEY } from './test/fakeMason'

const IOS = 'phone-1@lab'
const IOS_APP = { appId: 'co.edgesecure.app' }

const open: DevicesClient[] = []

afterEach(async () => {
  for (const client of open.splice(0)) await client.close()
})

async function setup(): Promise<{
  fake: FakeMason
  devices: DevicesClient
  lines: string[]
  phases: AppPhase[]
  ctx: any
  dir: string
}> {
  const fake = fakeMason()
  fake.devices.addPhone({ id: IOS, platform: 'ios' })
  const devices = devicesClient({ target: await fake.target() })
  open.push(devices)
  const lines: string[] = []
  const phases: AppPhase[] = []
  const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-apps-'))
  const downloads: number[] = []
  const ctx = {
    devices,
    buildsDir: join(dir, 'builds'),
    download: async (id: number, path: string) => {
      downloads.push(id)
      writeFileSync(path, fake.buildBytes(id))
    },
    downloads,
    say: (line: string) => lines.push(line),
    onStep: (phase: AppPhase) => phases.push(phase),
    sleep: async () => undefined
  }
  return { fake, devices, lines, phases, ctx, dir }
}

const ANDROID = 'pixel-1@lab'
const ANDROID_APP = { appId: 'co.edgesecure.app' }

/** Points a leased, installed Android phone at a stack, answering the commands sent after openLink. */
async function pointAndroid(
  chooser: boolean,
  rows?: Array<{ text: string; bounds: any }>,
  delay = 0,
  title?: string,
  appId: string = ANDROID_APP.appId
): Promise<{
  commands: string[]
  error?: Error
  stackSet: boolean
  lines: string[]
}> {
  const { ctx, fake, devices, lines } = await setup()
  const phone = fake.devices.addPhone({ id: ANDROID, platform: 'android' })
  phone.linkChooser = chooser
  phone.chooserDelay = delay
  if (title != null) phone.chooserTitle = title
  if (rows != null) fake.devices.chooserRows = rows
  await devices.lease(ANDROID, { ttlSec: 60, label: 'l' })
  const file = await localBuild(ctx, { id: 42, platform: 'android' })
  await installBuild(ctx, ANDROID, file, { ...ANDROID_APP, appId })
  let error: Error | undefined
  try {
    await pointAtStack(ctx, {
      deviceId: ANDROID,
      platform: 'android',
      appId,
      stackName: 'p07'
    })
  } catch (caught) {
    error = caught as Error
  }
  const names = fake.devices.commands.map(row => row.name)
  const commands = fake.devices.commands
    .slice(names.indexOf('openLink'))
    .map(row => `${row.name} ${JSON.stringify(row.body)}`)
  return { commands, error, stackSet: phone.stackSet, lines }
}

describe('apps', () => {
  it('taps "Just once" on a chooser titled exactly "Open with Edge", and searches no row', async () => {
    const { commands, error, stackSet, lines } = await pointAndroid(
      true,
      undefined,
      0,
      'Open with Edge'
    )
    assert.equal(error, undefined)
    assert.equal(stackSet, true)
    assert.deepEqual(commands.slice(0, 3), [
      'openLink {"link":"edge://e2e/stack?name=p07"}',
      'tapOn {"text":"Just once"}',
      'assertVisible {"text":"Test stack set"}'
    ])
    assert.equal(
      commands.some(line => line.startsWith('swipe')),
      false
    )
    assert.ok(
      lines.some(line =>
        line.includes('"Open with Edge" chooser; tapping "Just once"')
      )
    )
  })

  it('taps "Edge Develop" for the develop app, on a chooser naming another app last', async () => {
    const { commands, error, stackSet, lines } = await pointAndroid(
      true,
      undefined,
      0,
      'Open with Edge',
      'app.edge.develop'
    )
    assert.equal(error, undefined)
    assert.equal(stackSet, true)
    // The "Edge Develop" row, at the top of the list:
    assert.equal(commands[1], 'tapOn {"point":"540,2500"}')
    assert.ok(
      lines.some(line =>
        line.includes('"Open with" chooser; tapping "Edge Develop"')
      )
    )
  })

  it('taps "Just once" for the develop app on a chooser titled exactly "Open with Edge Develop"', async () => {
    const { commands, error, stackSet, lines } = await pointAndroid(
      true,
      undefined,
      0,
      'Open with Edge Develop',
      'app.edge.develop'
    )
    assert.equal(error, undefined)
    assert.equal(stackSet, true)
    assert.equal(commands[1], 'tapOn {"text":"Just once"}')
    assert.ok(
      lines.some(line =>
        line.includes('"Open with Edge Develop" chooser; tapping "Just once"')
      )
    )
  })

  it("reads the stack link's answers as the app's own English strings", () => {
    // The runner knows the app's answer to the stack link only by its text:
    const strings: Record<string, string> = JSON.parse(
      readFileSync(
        join(__dirname, '..', '..', 'src', 'locales', 'strings', 'enUS.json'),
        'utf8'
      )
    )
    assert.equal(strings.e2e_stack_refused_title, STACK_REFUSED)
    assert.ok(
      strings.e2e_stack_set_1s.startsWith(STACK_SET),
      strings.e2e_stack_set_1s
    )
  })

  it('names the installed app in the chooser and the other Edge app it uninstalls', () => {
    assert.equal(chooserAppOf('app.edge.develop'), 'Edge Develop')
    assert.equal(chooserAppOf('co.edgesecure.app'), 'Edge')
    assert.equal(otherEdgeApp('app.edge.develop'), 'co.edgesecure.app')
    assert.equal(otherEdgeApp('co.edgesecure.app'), 'app.edge.develop')
    assert.equal(otherEdgeApp('com.example.other'), undefined)
  })

  it('searches the rows on a bare "Open with" chooser, as on one naming another app', async () => {
    const { commands, error, stackSet } = await pointAndroid(
      true,
      undefined,
      0,
      'Open with'
    )
    assert.equal(error, undefined)
    assert.equal(stackSet, true)
    assert.equal(commands[1], 'tapOn {"point":"540,2900"}')
  })

  it("never takes the launcher's Edge icon behind the chooser for a row", () => {
    const tree: any = {
      children: [
        { text: 'Edge', bounds: { x: 0, y: 100, width: 100, height: 100 } },
        {
          children: [
            { text: 'Open with Edge Develop' },
            {
              text: 'Edge Develop',
              id: 'android:id/text1',
              bounds: { x: 0, y: 500, width: 100, height: 100 }
            }
          ]
        }
      ]
    }
    assert.equal(
      chooserRow(tree, { width: 1080, height: 3200 }, 'Edge'),
      undefined
    )
    // An exact "Edge" in the chooser that is no row label is not one either:
    tree.children[1].children.push({
      text: 'Edge',
      bounds: { x: 0, y: 700, width: 100, height: 100 }
    } as any)
    assert.equal(
      chooserRow(tree, { width: 1080, height: 3200 }, 'Edge'),
      undefined
    )
    tree.children[1].children.push({
      text: 'Edge',
      id: 'android:id/text1',
      bounds: { x: 0, y: 900, width: 100, height: 100 }
    } as any)
    assert.deepEqual(chooserRow(tree, { width: 1080, height: 3200 }, 'Edge'), {
      x: 0,
      y: 900,
      width: 100,
      height: 100
    })
    assert.equal(chooserTree({ text: 'nothing' }), undefined)
    assert.equal(chooserTitle(undefined), undefined)
  })

  it('stops looking for a chooser once a text holding "Test stack set" is on screen', async () => {
    let slept = 0
    let reads = 0
    const device: any = {
      hierarchy: async () => {
        reads++
        return { children: [{ text: 'Test stack set: p07' }] }
      }
    }
    await pickChooserApp(
      {
        say: () => undefined,
        sleep: async () => {
          slept++
        }
      },
      'pixel-1@lab',
      device,
      'Edge'
    )
    assert.equal(reads, 1)
    assert.equal(slept, 0)
  })

  it('stops looking for a chooser once the app refuses the link', async () => {
    let slept = 0
    let reads = 0
    const device: any = {
      hierarchy: async () => {
        reads++
        return { children: [{ text: 'Test stack not set' }] }
      }
    }
    await pickChooserApp(
      {
        say: () => undefined,
        sleep: async () => {
          slept++
        }
      },
      'pixel-1@lab',
      device,
      'Edge Develop'
    )
    assert.equal(reads, 1)
    assert.equal(slept, 0)
  })

  it('stops at once with a harness error when the app refuses the stack link', async () => {
    for (const platform of ['ios', 'android'] as const) {
      const { ctx, fake, devices } = await setup()
      const id = platform === 'ios' ? IOS : ANDROID
      if (platform === 'android')
        fake.devices.addPhone({ id, platform, linkChooser: true })
      await devices.lease(id, { ttlSec: 60, label: 'l' })
      await installBuild(ctx, id, await localBuild(ctx, { id: 41, platform }), {
        appId: 'app.edge.develop'
      })
      const phone = fake.devices.phones.find(row => row.id === id)
      assert.ok(phone != null)
      // A login clearState left behind:
      phone.refusesStack = true
      const slept: number[] = []
      await assert.rejects(
        pointAtStack(
          {
            ...ctx,
            sleep: async (ms: number) => {
              slept.push(ms)
            }
          },
          {
            deviceId: id,
            platform,
            appId: 'app.edge.develop',
            stackName: 'p07'
          }
        ),
        (error: Error) => {
          assert.equal(error.name, 'HarnessFault')
          assert.equal(
            error.message,
            `app.edge.develop on ${id} refused the stack link ("Test stack not set"): it still holds a logged-in account or a saved login after clearState`
          )
          return true
        }
      )
      // One link, no retry and no wait for a chooser that never comes:
      assert.equal(
        fake.devices.commands.filter(row => row.name === 'openLink').length,
        1
      )
      assert.deepEqual(slept, [])
    }
  })

  it('opens the stack link straight in the app when no chooser comes up', async () => {
    const { commands, error, stackSet } = await pointAndroid(false)
    assert.equal(error, undefined)
    assert.equal(stackSet, true)
    assert.equal(
      commands.some(line => line.startsWith('tapOn')),
      false
    )
  })

  it('taps the exact "Edge" row of Android\'s "Open with" chooser, then "Just once" if asked', async () => {
    const { commands, error, stackSet, lines } = await pointAndroid(true)
    assert.equal(error, undefined)
    assert.equal(stackSet, true)
    assert.deepEqual(commands.slice(0, 4), [
      'openLink {"link":"edge://e2e/stack?name=p07"}',
      // The "Edge" row, not "Edge Develop" or "Edge Deep Links" above it:
      'tapOn {"point":"540,2900"}',
      'tapOn {"text":"Just once","optional":true}',
      'assertVisible {"text":"Test stack set"}'
    ])
    assert.ok(lines.some(line => line.includes('"Open with" chooser')))
  })

  it('waits for a chooser Android draws a moment after the link', async () => {
    const { commands, error, stackSet } = await pointAndroid(true, undefined, 3)
    assert.equal(error, undefined)
    assert.equal(stackSet, true)
    assert.ok(commands.some(line => line === 'tapOn {"point":"540,2900"}'))
  })

  it('stops with a harness error when the chooser lists no "Edge" app', async () => {
    const { error } = await pointAndroid(true, [
      {
        text: 'Edge Develop',
        bounds: { x: 0, y: 2400, width: 1080, height: 200 }
      }
    ])
    assert.equal(error?.name, 'HarnessFault')
    assert.match(
      String(error?.message),
      /shows no "Edge" row on its 1080x3200 screen after 3 scrolls \(no such row at all\)/
    )
  })

  it('scrolls the chooser to an "Edge" row below the screen, then taps it', async () => {
    const { commands, error, stackSet } = await pointAndroid(true, [
      {
        text: 'Edge Develop',
        bounds: { x: 0, y: 2400, width: 1080, height: 200 }
      },
      { text: 'Edge', bounds: { x: 0, y: 4000, width: 1080, height: 200 } }
    ])
    assert.equal(error, undefined)
    assert.equal(stackSet, true)
    assert.deepEqual(
      commands.filter(line => /^(swipe|tapOn)/.test(line)).slice(0, 2),
      [
        'swipe {"startX":540,"startY":2720,"endX":540,"endY":1440,"duration":400}',
        // 4100 - 1280 scrolled:
        'tapOn {"point":"540,2820"}'
      ]
    )
  })

  it('stops after three scrolls when the "Edge" row never comes on screen', async () => {
    const { commands, error } = await pointAndroid(true, [
      { text: 'Edge', bounds: { x: 0, y: 90000, width: 1080, height: 200 } }
    ])
    assert.equal(error?.name, 'HarnessFault')
    assert.match(
      String(error?.message),
      /after 3 scrolls \(rows at 0,86160 1080x200\)/
    )
    assert.equal(commands.filter(line => line.startsWith('swipe')).length, 3)
  })

  it('downloads one build once for two runs installing it at once, each getting the whole file', async () => {
    const { ctx, fake } = await setup()
    const bytes = fake.buildBytes(44)
    // A slow download, written in two halves, so the other run looks while
    // it is half written:
    ctx.download = async (id: number, path: string) => {
      ctx.downloads.push(id)
      const part = `${path}.part-0001`
      writeFileSync(part, bytes.subarray(0, bytes.length / 2))
      await new Promise(resolve => setTimeout(resolve, 50))
      writeFileSync(part, bytes)
      renameSync(part, path)
    }
    const run = (runId: string): Parameters<typeof localBuild>[0] => ({
      ...ctx,
      lock: { runId, pollMs: 10 }
    })
    const [a, b] = await Promise.all([
      localBuild(run('RunA'), { id: 44, platform: 'ios' }),
      localBuild(run('RunB'), { id: 44, platform: 'ios' })
    ])
    assert.equal(a, b)
    assert.deepEqual(ctx.downloads, [44])
    assert.ok(readFileSync(a).equals(bytes))
    assert.deepEqual(readdirSync(join(ctx.buildsDir, '44')), ['edge-44.ipa'])
  })

  it('names in its lock when its download must end, and a run waiting for it waits until then', async () => {
    const { ctx, fake } = await setup()
    const bytes = fake.buildBytes(47)
    const lockPath = join(ctx.buildsDir, '47', 'edge-e2e.lock')
    let t = Date.parse('2026-12-13T16:00:00.000Z')
    const start = t
    let lock: { at: string; until?: string } | undefined
    let done: () => void = () => {}
    const ended = new Promise<void>(resolve => {
      done = resolve
    })
    // Run A's slow download ends a minute before the time its lock names:
    ctx.download = async (id: number, path: string) => {
      ctx.downloads.push(id)
      lock = JSON.parse(readFileSync(lockPath, 'utf8'))
      await ended
      writeFileSync(path, bytes)
    }
    const timed = (runId: string): Parameters<typeof localBuild>[0] => ({
      ...ctx,
      lock: {
        runId,
        alive: () => true,
        now: () => new Date(t),
        random: () => 0.9999999,
        pause: async (ms: number) => {
          t += ms
          const until = Date.parse(lock?.until ?? '')
          if (t >= until - 60_000) done()
          await new Promise(resolve => setImmediate(resolve))
        }
      }
    })
    const first = localBuild(timed('RunA'), { id: 47, platform: 'ios' })
    const second = localBuild(timed('RunB'), { id: 47, platform: 'ios' })
    assert.equal(await second, await first)
    assert.deepEqual(ctx.downloads, [47])
    // Run B waited past its own wait (half an hour), as long as run A's
    // download could still run:
    const at = Date.parse(lock?.at ?? '')
    const until = Date.parse(lock?.until ?? '')
    assert.ok(until - at > 30 * 60 * 1000, JSON.stringify(lock))
    assert.ok(t - start >= until - at - 60_000)
  })

  it('removes the part file a gone run left, under the lock, before it downloads', async () => {
    const { ctx } = await setup()
    const dir = join(ctx.buildsDir, '46')
    mkdirSync(dir, { recursive: true })
    // Mason's library names its own, and an older runner its run's:
    writeFileSync(join(dir, 'edge-46.ipa.part-0a1b2c3d'), 'half')
    writeFileSync(join(dir, 'edge-46.ipa.20261201-0900-dead.part'), 'half')
    // A still older runner, which takes no lock, may still be writing its own:
    writeFileSync(join(dir, 'edge-46.ipa.part'), 'older')
    const file = await localBuild(ctx, { id: 46, platform: 'ios' })
    assert.deepEqual(readdirSync(dir).sort(), [
      'edge-46.ipa',
      'edge-46.ipa.part'
    ])
    assert.equal(file, join(dir, 'edge-46.ipa'))
  })

  it('leaves no build after a failed download, and the next one removes what it left', async () => {
    const { ctx } = await setup()
    const whole = ctx.download
    ctx.download = async (_id: number, path: string) => {
      // A process killed here leaves its part file:
      writeFileSync(`${path}.part-0002`, 'half')
      throw new Error('connection reset')
    }
    await assert.rejects(
      localBuild(ctx, { id: 45, platform: 'android' }),
      /connection reset/
    )
    ctx.download = whole
    await localBuild(ctx, { id: 45, platform: 'android' })
    assert.deepEqual(readdirSync(join(ctx.buildsDir, '45')), ['edge-45.apk'])
  })

  it('downloads a build once per build id and reuses it', async () => {
    const { ctx, fake } = await setup()
    const first = await localBuild(ctx, { id: 41, platform: 'ios' })
    assert.equal(first, join(ctx.buildsDir, '41', 'edge-41.ipa'))
    assert.ok(readFileSync(first).equals(fake.buildBytes(41)))
    assert.equal(await localBuild(ctx, { id: 41, platform: 'ios' }), first)
    assert.deepEqual(ctx.downloads, [41])
    assert.match(
      await localBuild(ctx, { id: 42, platform: 'android' }),
      /42\/edge-42\.apk$/
    )
    assert.match(
      await localBuild(ctx, { id: 43, platform: 'tvos' }),
      /43\/edge-43\.app$/
    )
    assert.deepEqual(ctx.downloads, [41, 42, 43])
  })

  it('installs, clears, links, waits, kills and launches, in order', async () => {
    const { ctx, fake, devices, phases } = await setup()
    await devices.lease(IOS, { ttlSec: 60, label: 'l' })
    const file = await localBuild(ctx, { id: 41, platform: 'ios' })
    await installBuild(ctx, IOS, file, IOS_APP)
    assert.match(
      fake.devices.phones[0].installed ?? '',
      /^blob:sha256:[0-9a-f]{64}\/edge-41\.ipa$/
    )
    const device = await pointAtStack(ctx, {
      deviceId: IOS,
      platform: 'ios',
      appId: 'co.edgesecure.app',
      stackName: 'p07'
    })
    assert.equal(typeof device.tapOn, 'function')
    assert.ok(fake.devices.commands.every(row => row.device === IOS))
    assert.deepEqual(
      fake.devices.seen
        .filter(row => row.method !== 'GET' && !row.path.includes('/blobs/'))
        .map(row => `${row.method} ${row.path.replace(`devices/${IOS}/`, '')}`),
      [
        'POST leases',
        'DELETE apps/co.edgesecure.app',
        'DELETE apps/app.edge.develop',
        'POST apps',
        'POST attach',
        'POST commands/clearState',
        'POST commands/openLink',
        'POST commands/assertVisible',
        'POST commands/killApp',
        'POST commands/launchApp'
      ]
    )
    assert.deepEqual(
      fake.devices.commands.find(row => row.name === 'openLink')?.body,
      { link: 'edge://e2e/stack?name=p07' }
    )
    assert.deepEqual(
      fake.devices.commands.find(row => row.name === 'assertVisible')?.body,
      { text: 'Test stack set' }
    )
    assert.deepEqual(phases, [
      'installApp',
      'clearState',
      'stackLink',
      'launch'
    ])
  })

  it('uninstalls the app before every install, so a downgrade installs', async () => {
    const { ctx, fake, devices, lines } = await setup()
    const file = await localBuild(ctx, { id: 41, platform: 'ios' })
    await devices.lease(IOS, { ttlSec: 60, label: 'l' })
    fake.devices.downgrade = true
    await installBuild(ctx, IOS, file, IOS_APP)
    // The run's app, then the other Edge app, which takes the same links:
    assert.deepEqual(fake.devices.uninstalls, [
      { device: IOS, appId: 'co.edgesecure.app' },
      { device: IOS, appId: 'app.edge.develop' }
    ])
    const installs = fake.devices.seen.filter(row => row.path.endsWith('/apps'))
    assert.equal(installs.length, 1)
    assert.ok(lines.includes(`${IOS}: uninstalled co.edgesecure.app`))
    // An app that is not there is passed over, and the build installs:
    fake.devices.uninstallError =
      'uninstall: co.edgesecure.app is not installed'
    await installBuild(ctx, IOS, file, IOS_APP)
    assert.ok(
      lines.some(line =>
        /uninstall co\.edgesecure\.app passed over: .*not installed/.test(line)
      )
    )
    assert.equal(fake.devices.uninstalls.length, 4)
    // Any other answer is passed over too, its message said, since what Mason answers for a missing app is not yet known:
    let refusals = 0
    fake.devices.fail = ({ method }) =>
      method === 'DELETE' && refusals++ === 0
        ? {
            status: 404,
            code: 'COMMAND_FAILED',
            message: 'no such bundle'
          }
        : undefined
    await installBuild(ctx, IOS, file, IOS_APP)
    fake.devices.fail = undefined
    assert.ok(
      lines.includes(
        `${IOS}: uninstall co.edgesecure.app passed over: ` +
          'no such bundle (COMMAND_FAILED)'
      ),
      lines.join('\n')
    )
    // (the refused call is answered before the fake records it)
    assert.equal(fake.devices.uninstalls.length, 5)
    // A develop run uninstalls the production app beside its own:
    await installBuild(ctx, IOS, file, {
      ...IOS_APP,
      appId: 'app.edge.develop'
    })
    assert.deepEqual(
      fake.devices.uninstalls.slice(5).map(row => row.appId),
      ['app.edge.develop', 'co.edgesecure.app']
    )
    // Any other app uninstalls only itself:
    await installBuild(ctx, IOS, file, {
      ...IOS_APP,
      appId: 'com.example.other'
    })
    assert.deepEqual(
      fake.devices.uninstalls.slice(7).map(row => row.appId),
      ['com.example.other']
    )
    // A lost lease, an engine's FORBIDDEN and a refused key are thrown, as the install would fail alike:
    fake.devices.fail = ({ method }) =>
      method === 'DELETE'
        ? { status: 409, code: 'LEASE_EXPIRED', message: 'lease gone' }
        : undefined
    await assert.rejects(installBuild(ctx, IOS, file, IOS_APP), /lease gone/)
    // The library has let go of that lease, so the rest takes another:
    fake.devices.phones[0].lease = undefined
    await devices.lease(IOS, { ttlSec: 60, label: 'l' })
    fake.devices.fail = ({ method }) =>
      method === 'DELETE'
        ? { status: 403, code: 'FORBIDDEN', message: 'not your lease' }
        : undefined
    await assert.rejects(
      installBuild(ctx, IOS, file, IOS_APP),
      /not your lease/
    )
    fake.devices.fail = undefined
    fake.devices.key = 'a-revoked-key-0001'
    await assert.rejects(installBuild(ctx, IOS, file, IOS_APP), {
      name: 'Blocked',
      message: /answered 401 to the devices target uninstall/
    })
    fake.devices.key = TEST_WORK_KEY
    // A Mason outage that outlasts the ride is thrown,
    // and nothing is installed:
    const installsBefore = fake.devices.seen.filter(
      row => row.method === 'POST' && row.path.endsWith('/apps')
    ).length
    for (const code of ['DAEMON_UNAVAILABLE', 'PEER_UNAVAILABLE'] as const) {
      fake.devices.fail = ({ method }) =>
        method === 'DELETE'
          ? { status: 503, code, message: 'Mason is away' }
          : undefined
      await assert.rejects(
        installBuild(ctx, IOS, file, IOS_APP),
        (error: any) => isMasonError(error, code)
      )
    }
    fake.devices.fail = undefined
    const { uninstall } = ctx.devices
    // A bare 503, with no code of its own (the library gives it DAEMON_UNAVAILABLE):
    const bare = MasonError.fromResponse(503, '')
    ctx.devices.uninstall = async () => {
      throw bare
    }
    await assert.rejects(installBuild(ctx, IOS, file, IOS_APP), bare)
    // Any error that is not the library's (a fault of the runner's own) is
    // thrown as it is:
    const broke = new HarnessFault('the runner broke')
    ctx.devices.uninstall = async () => {
      throw broke
    }
    await assert.rejects(installBuild(ctx, IOS, file, IOS_APP), broke)
    assert.equal(
      fake.devices.seen.filter(
        row => row.method === 'POST' && row.path.endsWith('/apps')
      ).length,
      installsBefore
    )
    ctx.devices.uninstall = uninstall
    // An install error is thrown as it is:
    fake.devices.fail = ({ method, path }) =>
      method === 'POST' && path.endsWith('/apps')
        ? { status: 502, code: 'DEVICE_ERROR', message: 'devicectl failed' }
        : undefined
    await assert.rejects(
      installBuild(ctx, IOS, file, IOS_APP),
      /devicectl failed/
    )
  })

  it('retries a kill or a launch once after a detach and a re-attach, as a new call', async () => {
    const { ctx, fake, devices, lines } = await setup()
    await devices.lease(IOS, { ttlSec: 60, label: 'l' })
    await installBuild(
      ctx,
      IOS,
      await localBuild(ctx, { id: 41, platform: 'ios' }),
      IOS_APP
    )
    let launches = 0
    fake.devices.fail = ({ path }) =>
      path.endsWith('/launchApp') && ++launches === 1
        ? { status: 502, code: 'DEVICE_ERROR', message: 'WDA EOF' }
        : undefined
    await pointAtStack(ctx, {
      deviceId: IOS,
      platform: 'ios',
      appId: 'co.edgesecure.app',
      stackName: 'p07'
    })
    const tail = fake.devices.seen
      .filter(row => row.method === 'POST')
      .slice(-4)
      .map(row => row.path.replace(`devices/${IOS}/`, ''))
    assert.deepEqual(tail, [
      'commands/launchApp',
      'detach',
      'attach',
      'commands/launchApp'
    ])
    const ids = fake.devices.seen
      .filter(row => row.path.endsWith('/launchApp'))
      .map(row => row.requestId)
    assert.notEqual(ids[0], ids[1])
    assert.ok(
      lines.some(line =>
        line.includes(
          'launchApp failed on phone-1@lab (WDA EOF (DEVICE_ERROR)); re-attaching'
        )
      )
    )
    // The re-attach carries the installed blob:
    const attaches = fake.devices.seen.filter(row =>
      row.path.endsWith('/attach')
    )
    assert.equal(attaches.length, 2)
    assert.ok(
      fake.devices.phones[0].attached?.appFile?.startsWith('blob:sha256:') ===
        true
    )
  })

  it('fails a kill that fails twice as a harness error naming both', async () => {
    const { ctx, fake, devices } = await setup()
    await devices.lease(IOS, { ttlSec: 60, label: 'l' })
    await installBuild(
      ctx,
      IOS,
      await localBuild(ctx, { id: 41, platform: 'ios' }),
      IOS_APP
    )
    fake.devices.fail = ({ path }) =>
      path.endsWith('/killApp')
        ? { status: 502, code: 'DEVICE_ERROR', message: 'gone' }
        : path.endsWith('/detach')
        ? { status: 404, code: 'DEVICE_NOT_ATTACHED', message: 'no' }
        : undefined
    await assert.rejects(
      pointAtStack(ctx, {
        deviceId: IOS,
        platform: 'ios',
        appId: 'co.edgesecure.app',
        stackName: 'p07'
      }),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(
          error.message,
          /^killApp co\.edgesecure\.app failed twice on phone-1@lab, re-attached between: gone \(DEVICE_ERROR\); then gone \(DEVICE_ERROR\)$/
        )
        return true
      }
    )
  })

  it('stops the app on a fresh attach, once more after a re-attach, and not a third time', async () => {
    const { ctx, fake, devices } = await setup()
    await devices.lease(IOS, { ttlSec: 60, label: 'l' })
    const app = {
      deviceId: IOS,
      platform: 'ios' as const,
      appId: IOS_APP.appId
    }
    const stop = async (failures: number): Promise<string[]> => {
      let kills = 0
      fake.devices.seen.length = 0
      fake.devices.fail = ({ path }) =>
        path.endsWith('/killApp') && ++kills <= failures
          ? { status: 502, code: 'DEVICE_ERROR', message: 'gone' }
          : undefined
      if (failures < 2) await stopApp(ctx, app)
      else
        await assert.rejects(stopApp(ctx, app), {
          name: 'HarnessFault',
          message: /^killApp .* failed twice on/
        })
      return fake.devices.seen.map(row =>
        row.path.replace(`devices/${IOS}/`, '')
      )
    }
    const once = ['attach', 'commands/killApp']
    const twice = [...once, 'detach', ...once]
    assert.deepEqual(await stop(0), once)
    assert.deepEqual(await stop(1), twice)
    assert.deepEqual(await stop(2), twice)
  })

  it('asks again for a phone that shows a key through every outage, and after no other answer', async () => {
    const { ctx, devices } = await setup()
    await devices.lease(IOS, { ttlSec: 60, label: 'l' })
    const app = {
      deviceId: IOS,
      platform: 'ios' as const,
      appId: IOS_APP.appId
    }
    const outages = [
      MasonError.of('DAEMON_UNAVAILABLE', 'x'),
      MasonError.of('PEER_UNAVAILABLE', 'x'),
      MasonError.fromResponse(502, ''),
      // As the library has a connection that never came:
      ...['ENOTFOUND', 'ENETDOWN'].map(code =>
        Object.assign(MasonError.of('DAEMON_UNAVAILABLE', code), {
          cause: Object.assign(new Error(code), { code })
        })
      )
    ]
    for (const [error, isStopped, attaches] of [
      ...outages.map(error => [error, true, 2] as const),
      [MasonError.of('DEVICE_IN_USE', 'x'), false, 1] as const
    ]) {
      let asked = 0
      // Not a failure of the fake server, since the library asks again itself:
      const attach: DevicesClient['attach'] = async (...args) => {
        if (++asked === 1) throw error
        return await devices.attach(...args)
      }
      const away = { ...ctx, devices: { ...devices, attach } }
      assert.equal(
        await stopAppWithin(away, app, 'that shows a key'),
        isStopped,
        error.message
      )
      assert.equal(asked, attaches, error.message)
    }
  })

  it('asks no more for a phone once the time to hide a key is over', async () => {
    const { ctx, fake, devices } = await setup()
    await devices.lease(IOS, { ttlSec: 60, label: 'l' })
    fake.devices.fail = ({ path }) =>
      path.endsWith('/attach')
        ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'gone' }
        : undefined
    let wake = (): void => {}
    const sleep = async (): Promise<void> => {
      await new Promise<void>(resolve => {
        wake = resolve
      })
    }
    const app = {
      deviceId: IOS,
      platform: 'ios' as const,
      appId: IOS_APP.appId
    }
    const attaches = (): number =>
      fake.devices.seen.filter(({ path }) => path.endsWith('/attach')).length
    const before = attaches()
    assert.equal(
      await stopAppWithin({ ...ctx, sleep }, app, 'that shows a key', 20),
      false
    )
    assert.equal(attaches() - before, 1)
    wake()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(attaches() - before, 1)
  })

  it('puts a phone back: its notifications away, its home screen up, its session ended', async () => {
    const { ctx, fake, devices } = await setup()
    const android = 'phone-2@lab'
    fake.devices.addPhone({ id: android, platform: 'android' })
    const appId = 'co.edgesecure.app'
    const back = async (
      deviceId: string,
      platform: 'ios' | 'android'
    ): Promise<string[]> => {
      fake.devices.seen.splice(0)
      await putPhoneBack(ctx, { deviceId, platform, appId })
      return fake.devices.seen.map(row =>
        row.path.replace(`devices/${deviceId}/`, '')
      )
    }
    for (const id of [IOS, android])
      await devices.lease(id, { ttlSec: 60, label: 'l' })
    // Only an iPhone's Cover Sheet needs the swipe:
    const end = ['commands/pressKey', 'detach']
    assert.deepEqual(await back(IOS, 'ios'), [
      'attach',
      'commands/swipe',
      ...end
    ])
    assert.deepEqual(await back(android, 'android'), ['attach', ...end])
    assert.deepEqual(
      fake.devices.commands.map(row => row.body),
      [{ start: '50%, 99%', end: '50%, 20%' }, { key: 'Home' }, { key: 'Home' }]
    )
    // The detach, which ends a recording, whatever failed before it:
    fake.devices.fail = ({ path }) =>
      path.endsWith('/swipe')
        ? { status: 422, code: 'COMMAND_FAILED', message: 'x' }
        : undefined
    await assert.rejects(back(IOS, 'ios'))
    assert.equal(fake.devices.seen.at(-1)?.path, `devices/${IOS}/detach`)
  })

  it("opens the stack link again while an iPhone's reinstall is still in progress", async () => {
    const { ctx, fake, devices, lines } = await setup()
    await devices.lease(IOS, { ttlSec: 60, label: 'l' })
    await installBuild(
      ctx,
      IOS,
      await localBuild(ctx, { id: 41, platform: 'ios' }),
      IOS_APP
    )
    const phone = fake.devices.phones.find(row => row.id === IOS)
    assert.ok(phone != null)
    phone.linksLost = 2
    const slept: number[] = []
    await pointAtStack(
      {
        ...ctx,
        sleep: async (ms: number) => {
          slept.push(ms)
        }
      },
      {
        deviceId: IOS,
        platform: 'ios',
        appId: 'co.edgesecure.app',
        stackName: 'p07'
      }
    )
    assert.equal(phone.stackSet, true)
    const links = fake.devices.commands.filter(row => row.name === 'openLink')
    assert.equal(links.length, STACK_LINK_TRIES)
    assert.deepEqual(slept, [STACK_LINK_RETRY_MS, STACK_LINK_RETRY_MS])
    assert.ok(
      lines.some(line =>
        line.includes(
          `no "Test stack set" after the link (try 1 of ${STACK_LINK_TRIES}); opening it again in 5s`
        )
      ),
      lines.join('\n')
    )
    assert.ok(lines.includes(`${IOS}: Test stack set`))
  })

  it('opens the link again when the screen cannot be read after a missed "Test stack set"', async () => {
    const { ctx, fake, devices, lines } = await setup()
    await devices.lease(IOS, { ttlSec: 60, label: 'l' })
    await installBuild(
      ctx,
      IOS,
      await localBuild(ctx, { id: 41, platform: 'ios' }),
      IOS_APP
    )
    const phone = fake.devices.phones.find(row => row.id === IOS)
    assert.ok(phone != null)
    phone.linksLost = 1
    let reads = 0
    fake.devices.fail = ({ method, path }) =>
      method === 'GET' && path.endsWith('/hierarchy') && ++reads === 1
        ? { status: 500, code: 'COMMAND_FAILED', message: 'no screen yet' }
        : undefined
    await pointAtStack(ctx, {
      deviceId: IOS,
      platform: 'ios',
      appId: 'co.edgesecure.app',
      stackName: 'p07'
    })
    fake.devices.fail = undefined
    assert.equal(reads, 1)
    assert.equal(phone.stackSet, true)
    const links = fake.devices.commands.filter(row => row.name === 'openLink')
    assert.equal(links.length, 2)
    assert.ok(lines.includes(`${IOS}: Test stack set`), lines.join('\n'))
  })

  it('stops when the link never shows "Test stack set"', async () => {
    const { ctx, fake, devices } = await setup()
    await devices.lease(IOS, { ttlSec: 60, label: 'l' })
    await installBuild(
      ctx,
      IOS,
      await localBuild(ctx, { id: 41, platform: 'ios' }),
      IOS_APP
    )
    fake.devices.visible = () => false
    await assert.rejects(
      pointAtStack(
        { ...ctx, onStep: undefined },
        {
          deviceId: IOS,
          platform: 'ios',
          appId: 'co.edgesecure.app',
          stackName: 'p07'
        }
      ),
      /Element not found: Test stack set/
    )
    // It tried the link STACK_LINK_TRIES times first:
    assert.equal(
      fake.devices.commands.filter(row => row.name === 'openLink').length,
      STACK_LINK_TRIES
    )
  })

  it('saves the screen once the link has failed for good, unless the run captures nothing', async () => {
    for (const [noCaptures, lost, want] of [
      [false, false, 'the screen after the link: '],
      [false, true, 'no picture of the screen: '],
      [true, false, undefined]
    ] as const) {
      const { ctx, fake, devices, lines } = await setup()
      await devices.lease(IOS, { ttlSec: 60, label: 'l' })
      await installBuild(
        ctx,
        IOS,
        await localBuild(ctx, { id: 41, platform: 'ios' }),
        IOS_APP
      )
      fake.devices.visible = () => false
      const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-link-'))
      const pictureDir = lost ? join(dir, 'gone') : dir
      // The link's own error comes out, whatever became of the picture:
      await assert.rejects(
        pointAtStack(
          { ...ctx, noCaptures, pictureDir },
          {
            deviceId: IOS,
            platform: 'ios',
            appId: 'co.edgesecure.app',
            stackName: 'p07'
          }
        ),
        /Element not found: Test stack set/
      )
      const file = join(pictureDir, LINK_PICTURE)
      assert.equal(existsSync(file), !noCaptures && !lost)
      if (existsSync(file))
        assert.deepEqual(readFileSync(file), fake.devices.screenshotPng)
      const said = lines.filter(line =>
        / (screen after|picture of) /.test(line)
      )
      assert.equal(said.length, want == null ? 0 : 1, lines.join('\n'))
      if (want != null) assert.ok(said[0].includes(want), said[0])
    }
  })
})
