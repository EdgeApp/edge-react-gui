import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import type { WorldFiles } from '../stack/world'
import { HIDE_KEYS_MS } from './apps'
import { Containment } from './contain'
import { Blocked, EXIT_CODES, type RunStatus } from './errors'
import { execFile } from './exec'
import {
  INTERRUPTED_WAIT_MS,
  LANE_JSON,
  LANE_STACK_TTL_MINUTES,
  type LaneAnswer,
  type LaneResult,
  type LanesAnswer,
  type LanesDeps,
  type LanesOptions,
  MAX_KEPT_STACKS,
  runLane,
  runLanes,
  worstStatus
} from './lanes'
import { loadSpec } from './load'
import { CLEAN_MS, LEAVE_MS, TAKE_OVER_MS } from './photos'
import { forgetAll, remember, rememberRunKey } from './redact'
import { EVM_SETTLE_MS } from './secretWorlds'
import { settleFolders } from './settle'
import { type RunSignal, SIGNAL_ECHO_MS } from './signals'
import { NonceUnread } from './spendReaders'
import {
  checkNoKeys,
  drive,
  fundedBench,
  giveFunds
} from './test/fakeFundedPeer'
import { envelope, fakeMason } from './test/fakeMason'
import {
  type FakePhotos,
  type FakePhotosOptions,
  givePhotos,
  makeFakePhotos
} from './test/fakePhotos'
import {
  BUILD,
  fixtureCheckout,
  runDeps,
  STACK,
  STACK_KEYS
} from './test/fakeRun'
import {
  type FakeHistory,
  fakeHistoryCli,
  NEVER_SYNCS,
  NONCE,
  privateTexts,
  recordRestores,
  secretFiles,
  SPENT,
  textsUnder,
  writeSecretWorld
} from './test/fakeSecretWorld'
import { fakeSignals } from './test/fakeSignals'

const IOS = 'phone-1@lab'
const ANDROID = 'phone-2@lab'
const STACK_ID = 'e2e-paul_e2eHarness-20261204-120000'
const EXPIRES = '2026-12-04T14:00:00.000Z'
const SPEC = 'cat/thing'

afterEach(() => {
  forgetAll()
})

/** A valid spec's source: each scenario's name → its body, and more fields. */
const specOf = (
  id: string,
  scenarios: Record<string, string>,
  extra = ''
): string => `
const phone = cls => ({
  devices: [{ role: 'phone', needs: { class: cls }, simulator: 'never' }]
})
export default {
  id: '${id}', title: 'A thing', kind: 'e2e', covers: [], stack: 'isolated',
  world: 'fixture', fixtures: ['hello'], apps: ['edge-ios', 'edge-android'],
  minutes: 5,
  surfaces: {
    'ios-app': phone('ios-phone'), 'android-app': phone('android-phone')
  },
  ${extra}
  scenarios: { ${Object.entries(scenarios)
    .map(([name, body]) => `${name}: ${body}`)
    .join(', ')} }
}
`

const PASS = "async () => 'passed'"
const THREE = { one: PASS, two: PASS, three: PASS }

const LANE = {
  id: 'LANE5',
  name: 'things',
  world: 'fixture',
  funds: false,
  push: 'capture',
  scenarios: [`${SPEC}#one`, `${SPEC}#two`, `${SPEC}#three`]
}

interface Bench {
  fake: ReturnType<typeof fakeMason>
  deps: ReturnType<typeof runDeps>
  checkout: string
  /** Runs the lane `things`. */
  lane: (options?: {
    lane?: string
    surface?: string
    runDir?: string
  }) => Promise<LaneAnswer>
  /** The phone's leases, installs and app commands, among the run's events. */
  events: string[]
}

/**
 * Sends a scenario's stray errors through a stand-in for the process, so the
 * test runner's own handler never sees them: `STRAY` raises one.
 */
function standInProcess(b: Bench): void {
  const events = new EventEmitter()
  ;(globalThis as any).edgeE2eLaneProcess = events
  b.deps.containment = new Containment({
    proc: events as any,
    say: b.deps.say
  })
}
const STRAY = `setImmediate(() => globalThis.edgeE2eLaneProcess.emit('unhandledRejection', new Error('stray')))`

/** A checkout with one lane, its specs and their world, over a fake target. */
async function bench(
  options: {
    lane?: object
    specs?: Record<string, string>
    scenarios?: Record<string, string>
    extra?: string
  } = {}
): Promise<Bench> {
  const fake = fakeMason()
  await fake.target()
  fake.devices.addPhone({ id: IOS, platform: 'ios' })
  fake.devices.addPhone({ id: ANDROID, platform: 'android' })
  const { checkout, harness } = fixtureCheckout()
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(checkout, 'e2e', path)), { recursive: true })
    writeFileSync(join(checkout, 'e2e', path), text)
  }
  const scenarios = options.scenarios ?? THREE
  const specs = options.specs ?? {
    [SPEC]: specOf(SPEC, scenarios, options.extra)
  }
  for (const [id, text] of Object.entries(specs))
    write(`tests/${id}.e2e.ts`, text)
  const lane = {
    ...LANE,
    scenarios: Object.keys(scenarios).map(name => `${SPEC}#${name}`),
    ...options.lane
  }
  write('lanes.json', JSON.stringify({ lanes: [lane] }))

  const deps = runDeps(fake, {
    load: file => loadSpec(file, { checkout, harness }),
    stackUp: async (_checkout, withs, push, { ttlMinutes } = {}) => {
      deps.events.push(
        `stack up ${String(push)} ${String(ttlMinutes)} [${withs.join(' ')}]`
      )
      return {
        id: STACK_ID,
        handle: push === 'deliver' ? { ...STACK, push } : STACK,
        apiKeys: STACK_KEYS,
        expiresAt: EXPIRES
      }
    }
  })
  const inner = fake.answer
  fake.answer = async request => {
    const path = request.url.pathname.replace(/^.*\/test-devices\//, '')
    const known: Array<[string, RegExp, string]> = [
      ['POST', /^leases$/, 'lease'],
      ['DELETE', /^leases\//, 'release'],
      ['POST', /\/apps$/, 'install'],
      ['POST', /\/commands\/clearState$/, 'clear'],
      ['POST', /\/commands\/openLink$/, 'link'],
      ['POST', /\/commands\/killApp$/, 'kill']
    ]
    for (const [method, pattern, name] of known)
      if (request.method === method && pattern.test(path))
        deps.events.push(name)
    return await inner(request)
  }
  return {
    fake,
    deps,
    checkout,
    events: deps.events,
    lane: async (given = {}) =>
      await runLane(deps, {
        lane: 'things',
        surface: 'ios-app',
        checkout,
        ...given
      })
  }
}

/** What a lane is told of a grant whose own answer was lost. */
const LOST_GRANT = envelope({
  status: 502,
  code: 'DEVICE_ERROR',
  message: 'the answer was lost'
})

const laneJson = (answer: LaneAnswer): LaneResult =>
  JSON.parse(readFileSync(join(answer.laneDir, LANE_JSON), 'utf8'))

const count = (events: string[], event: string): number =>
  events.filter(item => item === event).length

/** Leases a phone to another holder, so the lane finds none free. */
function occupy(b: Bench, id = 'lease-9@lab', label = 'someone'): void {
  b.fake.devices.leases.set(id, {
    id,
    device: IOS,
    holder: 'key:other',
    label,
    ttlSec: 60,
    state: 'active'
  })
  b.fake.devices.phones[0].lease = id
}

describe('lane run with images in the photo library', () => {
  const ELEVEN = JSON.stringify(
    Object.fromEntries('abcdefghijk'.split('').map(name => [name, name]))
  )
  const ADD = `await ctx.photoLibrary.addAll(${ELEVEN})`
  const KEEP_TAPPING =
    "for (;;) await ctx.device('phone').tapOn({ text: 'mine' })"

  /** A lane whose first scenario is `one`, on a phone with these pictures. */
  const photosBench = async (
    one: string,
    fakes: FakePhotosOptions = {}
  ): Promise<
    Bench & { photos: FakePhotos; signals: ReturnType<typeof fakeSignals> }
  > => {
    const b = await bench({
      scenarios: { one: `async ctx => { ${one} }`, two: PASS },
      extra: 'photos: true,'
    })
    const photos = makeFakePhotos(fakes)
    givePhotos(b.deps, photos)
    const signals = fakeSignals()
    b.deps.signals = signals
    ;(globalThis as any).edgeE2eSignals = signals
    return { ...b, photos, signals }
  }
  const states = (laneDir: string): string[] =>
    JSON.parse(
      readFileSync(join(laneDir, 'cat_thing-one', 'photos.json'), 'utf8')
    ).images.map(({ state }: { state: string }) => state)
  const REMOVED = Array(11).fill('removed')

  it('removes them before the next scenario, after a throw and a stray error', async () => {
    for (const how of [
      "throw Object.assign(new Error('no scene'), { status: 'failed' })",
      `${STRAY}; ${KEEP_TAPPING}`
    ]) {
      const b = await photosBench(`${ADD}; ${how}`)
      standInProcess(b)
      const answer = await b.lane()
      const json = laneJson(answer)
      assert.equal(json.scenarios[1].status, 'passed', b.deps.lines.join('\n'))
      assert.notEqual(json.scenarios[0].status, 'passed')
      assert.deepEqual(states(answer.laneDir), REMOVED, b.deps.lines.join('\n'))
      const { calls } = b.photos
      const opened = calls.findIndex(
        ({ params }) => params.appId === 'com.apple.mobileslideshow'
      )
      assert.ok(opened > 0)
      assert.ok(
        calls.slice(opened).every(({ params }) => params.text !== 'mine')
      )
    }
  })

  it('finishes the cleanup on an interrupt that comes twice, then exits', async () => {
    for (const [signal, code] of [
      ['SIGINT', 130],
      ['SIGHUP', 129]
    ] as const) {
      const b = await photosBench(
        `${ADD}; globalThis.edgeE2eSignals.send('${signal}'); globalThis.edgeE2eSignals.send('SIGTERM'); ${KEEP_TAPPING}`
      )
      const atExit = b.signals.exited.then(() => b.photos.pictures.length)
      const answer = await b.lane()
      assert.equal(await atExit, 0)
      assert.equal(b.signals.exits[0], code)
      assert.deepEqual(states(answer.laneDir), REMOVED)
      assert.equal(laneJson(answer).scenarios[1].runDir, undefined)
    }
  })

  it('exits at once on a second signal of its own', async () => {
    for (const second of ['SIGINT', 'SIGTERM'] as const) {
      const more = second === 'SIGTERM' ? ['SIGTERM', 'SIGTERM'] : ['SIGINT']
      let clock = 0
      let left = -1
      let said = ''
      let atExit: any
      const laneDir = mkdtempSync(join(tmpdir(), 'edge-e2e-second-signal-'))
      const b: Awaited<ReturnType<typeof photosBench>> = await photosBench(
        `${ADD}; globalThis.edgeE2eSignals.send('SIGINT'); ${KEEP_TAPPING}`,
        {
          before: (command, { appId }) => {
            if (appId !== 'com.apple.mobileslideshow') return
            if (command !== 'launchApp' || left !== -1) return
            clock = SIGNAL_ECHO_MS + 1
            for (const signal of more) b.signals.send(signal as RunSignal)
            left = b.signals.exits.length
            said = b.deps.lines.join('\n')
            atExit = JSON.parse(readFileSync(join(laneDir, LANE_JSON), 'utf8'))
          }
        }
      )
      const { now } = b.deps
      b.deps.now = () => new Date(now().getTime() + clock)
      await b.lane({ runDir: laneDir })
      assert.equal(left, 1)
      // Every image that may still be there is named, before the exit:
      const names =
        /left in the phone's photo library: a \(not deleted\), .*k \(not deleted\)/
      assert.match(said, names)
      assert.match(atExit.reason, names)
      assert.equal(b.signals.exits[0], second === 'SIGINT' ? 130 : 143)
    }
  })

  it('exits at once with no image, and starts no other scenario', async () => {
    const b = await photosBench("globalThis.edgeE2eSignals.send('SIGTERM')")
    const answer = await b.lane()
    assert.deepEqual(b.signals.exits, [143])
    assert.deepEqual(b.photos.calls, [])
    assert.equal(laneJson(answer).scenarios[1].runDir, undefined)
  })

  it('leaves `lanes run` time for the phone and the stack after a dead phone', async () => {
    /** The photo library's wait that has not ended. */
    let expire = (): void => {}
    const b = await photosBench(
      `${ADD}; globalThis.edgeE2eSignals.send('SIGINT'); await ctx.device('phone').tapOn({ text: 'mine' })`,
      {
        // Each wait passes once the phone has a command it never answers:
        before: async command => {
          if (command === 'addMedia') return
          setTimeout(() => {
            expire()
          }, 20)
          await new Promise(() => {})
        }
      }
    )
    const waits: number[] = []
    b.deps.timers = {
      setTimeout: (fn, ms) => {
        if (![TAKE_OVER_MS, CLEAN_MS, LEAVE_MS].includes(ms)) return undefined
        waits.push(ms)
        expire = fn
        // The scenario's own command hangs already:
        if (ms === TAKE_OVER_MS) setTimeout(fn, 20)
        return ms
      },
      clearTimeout: () => {}
    }
    // Here nothing ends the process, so the scenario hangs on:
    const laneDir = mkdtempSync(join(tmpdir(), 'edge-e2e-dead-phone-'))
    b.lane({ runDir: laneDir }).catch(() => {})
    assert.equal(await b.signals.exited, 130)
    assert.deepEqual(waits, [TAKE_OVER_MS, CLEAN_MS, LEAVE_MS, LEAVE_MS])
    assert.deepEqual(states(laneDir), Array(11).fill('left'))
    const longest = waits.reduce((sum, ms) => sum + ms, 0)
    assert.ok(longest + HIDE_KEYS_MS + 40_000 <= INTERRUPTED_WAIT_MS)
  })

  it('is forgotten once its scenario ended, so an ending lane attaches no phone for the next', async () => {
    const other = 'cat/other'
    const b = await bench({
      lane: { scenarios: [`${SPEC}#one`, `${other}#two`] },
      specs: {
        [SPEC]: specOf(
          SPEC,
          { one: `async ctx => { ${ADD} }` },
          'photos: true,'
        ),
        [other]: specOf(other, { two: PASS })
      }
    })
    const signals = fakeSignals()
    b.deps.signals = signals
    /** The attaches of each scenario's harness, and the signal among them. */
    const seen: string[] = []
    let launches = 0
    givePhotos(b.deps, makeFakePhotos())
    b.fake.devices.fail = ({ method, path }) => {
      if (method === 'POST' && path.endsWith('/attach')) seen.push('attach')
      // The last step of the second scenario's setup:
      if (path.endsWith('/commands/launchApp') && ++launches === 2) {
        seen.push('signal')
        signals.send('SIGTERM')
      }
      return undefined
    }
    const answer = await b.lane()
    assert.equal(await signals.exited, 143)
    assert.deepEqual(states(answer.laneDir), REMOVED)
    assert.ok(seen.includes('attach'))
    assert.equal(seen.at(-1), 'signal', b.deps.lines.join('\n'))
  })
})

describe('lane run with a scenario that shows a key', () => {
  it('captures nothing until the app it left is stopped, also after it failed', async () => {
    const other = 'cat/other'
    const b = await bench({
      lane: { scenarios: [`${SPEC}#one`, `${other}#two`] },
      specs: {
        [SPEC]: specOf(
          SPEC,
          { one: "async ctx => { await ctx.device('phone').tapOn('Next') }" },
          'showsKeys: true,'
        ),
        [other]: specOf(other, {
          two: "async ctx => { await ctx.device('phone').tapOn('Next') }"
        })
      }
    })
    /** Each command, with what Mason was told to capture as it ran. */
    const ran: string[] = []
    b.fake.devices.fail = ({ path }) => {
      const command = /\/commands\/(\w+)$/.exec(path)?.[1]
      if (command == null) return undefined
      const { artifacts } = b.fake.devices.phones[0].attached as any
      ran.push(`${command} ${String(artifacts)}`)
      return command === 'tapOn'
        ? { status: 422, code: 'COMMAND_FAILED', message: 'not found' }
        : undefined
    }
    const json = laneJson(await b.lane())
    assert.deepEqual(
      json.scenarios.map(({ status }) => status),
      ['failed', 'failed'],
      b.deps.lines.join('\n')
    )
    const taps = ran.filter(line => line.startsWith('tapOn'))
    // The second scenario shows no key, so its own failure is captured:
    assert.deepEqual(taps, ['tapOn none', 'tapOn undefined'])
    assert.equal(ran[ran.indexOf('tapOn none') + 1], 'killApp none')
    assert.deepEqual(
      ran.filter(line => line.endsWith('undefined')),
      ['tapOn undefined']
    )
  })
})

describe('lane run with a key that the next scenario put away', () => {
  it('stops the app no more at its end', async () => {
    const other = 'cat/other'
    const b = await bench({
      lane: { scenarios: [`${SPEC}#one`, `${other}#two`] },
      specs: {
        [SPEC]: specOf(SPEC, { one: PASS }, 'showsKeys: true,'),
        [other]: specOf(other, { two: PASS })
      }
    })
    const answer = await b.lane()
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    // One before the second scenario, and one in each scenario's setup:
    assert.equal(count(b.events, 'kill'), 3)
  })
})

describe('lane run with a key left on the screen', () => {
  const MAY_SHOW = `${IOS} may still show a key or a seed`
  /** A lane of one scenario that shows a key, then does `then`. */
  const keyBench = async (
    then: string
  ): Promise<
    Bench & { signals: ReturnType<typeof fakeSignals>; taps: string[] }
  > => {
    const b = await bench({
      scenarios: {
        one: `async ctx => { globalThis.edgeE2eEvents.push('key shows'); ${then} }`
      },
      extra: 'showsKeys: true,'
    })
    const signals = fakeSignals()
    b.deps.signals = signals
    Object.assign(globalThis, {
      edgeE2eSignals: signals,
      edgeE2eEvents: b.events
    })
    const taps: string[] = []
    b.fake.devices.fail = ({ path }) => {
      if (path.endsWith('/commands/tapOn')) taps.push(path)
      return undefined
    }
    return { ...b, signals, taps }
  }
  const since = (events: string[]): string[] =>
    events.slice(events.indexOf('key shows') + 1)
  const DOWN = `stack down ${STACK_ID}`

  it('stops the app before it releases the phone, after a pass and a throw', async () => {
    const ends = (status: string): string =>
      `throw Object.assign(new Error('no field'), { status: '${status}' })`
    for (const [then, status, after] of [
      ["return 'passed'", 'passed', ['release', DOWN]],
      [ends('harness-error'), 'harness-error', ['release', DOWN]],
      // Its stack is kept, for which the app is stopped anyway:
      [ends('failed'), 'failed', ['kill', 'release']]
    ] as const) {
      const b = await keyBench(then)
      const answer = await b.lane()
      assert.equal(answer.status, status)
      assert.doesNotMatch(answer.reason ?? '', /may still show/)
      assert.deepEqual(since(b.events), ['kill', ...after])
      const { attached } = b.fake.devices.phones[0] as any
      assert.equal(attached?.artifacts ?? 'none', 'none')
    }
  })

  it('stops it before it exits on a signal', async () => {
    const b = await keyBench(
      "globalThis.edgeE2eSignals.send('SIGTERM'); for (let i = 0; i < 50; ++i) await ctx.device('phone').tapOn({ text: 'Next' })"
    )
    let atExit: string[] = []
    const { exit } = b.signals
    b.signals.exit = code => {
      atExit = since(b.events)
      exit(code)
    }
    await b.lane()
    assert.deepEqual(b.signals.exits, [143])
    // The lane's own end waits for the same stop, and may go on by then:
    assert.equal(atExit[0], 'kill')
    // The scenario has lost its phone by then: of its 50 taps only one in
    // flight at the signal was sent.
    assert.ok(b.taps.length <= 1, `${b.taps.length} taps were sent`)
  })

  it('leaves a phone alone whose lease was lost, and says both', async () => {
    const b = await keyBench(
      "globalThis.loseLaneLease(); await ctx.device('phone').tapOn({ text: 'x' })"
    )
    ;(globalThis as any).loseLaneLease = () => {
      // An admin releases it, and another person takes the phone:
      b.fake.devices.leases.clear()
      occupy(b)
    }
    // Counted before Mason's own check of the lease, which may refuse them:
    let attaches = 0
    const { devices } = b.deps
    b.deps.devices = dir => {
      const client = devices(dir)
      return {
        ...client,
        attach: async (...args) => {
          if (b.events.includes('key shows')) ++attaches
          return await client.attach(...args)
        }
      }
    }
    const answer = await b.lane()
    const lost = `${IOS} lost the lane's lease during ${SPEC}#one`
    // The scenario's own status, a step refused with its lease, is the worse:
    assert.equal(answer.status, 'failed')
    assert.equal(answer.reason, `${lost}; ${MAY_SHOW}`)
    assert.equal(laneJson(answer).reason, answer.reason)
    assert.equal(attaches, 0)
    assert.equal(count(since(b.events), 'kill'), 0)
    assert.deepEqual([...b.fake.devices.leases.keys()], ['lease-9@lab'])
  })

  it('says once that a key may show, also on a signal after its own end said so', async () => {
    const b = await keyBench('')
    b.deps.hideKeysMs = 20
    const { devices, stackDown } = b.deps
    b.deps.devices = dir => {
      const client = devices(dir)
      return {
        ...client,
        attach: async (...args) => {
          if (b.events.includes('key shows')) throw new Error('no session')
          return await client.attach(...args)
        }
      }
    }
    // The lane's own end has written the reason by the stack's take-down:
    b.deps.stackDown = async (...args) => {
      b.signals.send('SIGTERM')
      await b.signals.exited
      await stackDown(...args)
    }
    const answer = await b.lane()
    assert.deepEqual(b.signals.exits, [143])
    assert.equal(answer.reason, MAY_SHOW)
    assert.equal(laneJson(answer).reason, MAY_SHOW)
  })

  it('is a harness error that lets go of the phone and the stack when the app does not stop', async () => {
    for (const how of ['pass', 'signal']) {
      const b = await keyBench(
        how === 'pass' ? '' : "globalThis.edgeE2eSignals.send('SIGTERM')"
      )
      b.deps.hideKeysMs = 20
      const { devices } = b.deps
      b.deps.devices = dir => {
        const client = devices(dir)
        return {
          ...client,
          attach: async (...args) => {
            if (b.events.includes('key shows')) await new Promise(() => {})
            return await client.attach(...args)
          }
        }
      }
      let atExit = ''
      const laneDir = mkdtempSync(join(tmpdir(), 'edge-e2e-key-shows-'))
      const { exit } = b.signals
      b.signals.exit = code => {
        atExit = JSON.parse(
          readFileSync(join(laneDir, LANE_JSON), 'utf8')
        ).reason
        exit(code)
      }
      const answer = await b.lane({ runDir: laneDir })
      assert.equal(answer.status, 'harness-error')
      if (how === 'pass') assert.equal(answer.reason, MAY_SHOW)
      else assert.ok(atExit.endsWith(MAY_SHOW), atExit)
      assert.deepEqual(since(b.events), ['release', DOWN])
    }
  })
})

describe('lane run with a one-run private key', () => {
  // Made up for these tests; no wallet of anyone's uses it:
  const KEY = `0x${'c1'.repeat(32)}`

  it('searches all it wrote once, its own file and every scenario among it', async () => {
    const b = await bench()
    rememberRunKey(KEY)
    const answer = await b.lane()
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    const said = b.deps.lines.filter(line => line.startsWith('one-run keys'))
    assert.equal(said.length, 1)
    assert.match(said[0], /^one-run keys: scanned [4-9]\d* files, 0 hits$/)
  })

  it('is a harness error that names the files when one holds the key', async () => {
    // In capitals the runner does not know it to hide it, and lane.json has it:
    const typed = KEY.toUpperCase()
    const b = await bench({
      scenarios: {
        one: `async () => { throw Object.assign(new Error('typed ${typed}'), { status: 'failed' }) }`,
        two: PASS
      }
    })
    rememberRunKey(KEY)
    const answer = await b.lane()
    assert.equal(answer.status, 'harness-error')
    assert.equal(answer.exitCode, EXIT_CODES['harness-error'])
    assert.match(answer.reason ?? '', /^a one-run key is in .*lane\.json/)
    const json = laneJson(answer)
    assert.equal(json.status, 'harness-error')
    assert.equal(json.exitCode, answer.exitCode)
    assert.equal(json.reason, answer.reason)
    assert.equal(json.scenarios[0].status, 'failed')
  })

  it('searches before it exits on a signal too', async () => {
    const signals = fakeSignals()
    ;(globalThis as any).edgeE2eSignals = signals
    const b = await bench({
      scenarios: {
        one: "async () => { globalThis.edgeE2eSignals.send('SIGTERM') }"
      }
    })
    b.deps.signals = signals
    rememberRunKey(KEY)
    await b.lane()
    assert.equal(await signals.exited, 143)
    assert.ok(
      b.deps.lines.some(line => /^one-run keys: .* 0 hits$/.test(line)),
      b.deps.lines.join('\n')
    )
  })

  it('names the file with a key, not the key, before it exits on a signal', async () => {
    const signals = fakeSignals()
    ;(globalThis as any).edgeE2eSignals = signals
    const laneDir = mkdtempSync(join(tmpdir(), 'edge-e2e-leaked-key-'))
    ;(globalThis as any).edgeE2ePlant = () => {
      writeFileSync(join(laneDir, 'typed.txt'), KEY)
    }
    const b = await bench({
      scenarios: {
        one: "async () => { globalThis.edgeE2ePlant(); globalThis.edgeE2eSignals.send('SIGTERM') }"
      }
    })
    let atExit: any
    let said = ''
    b.deps.signals = {
      ...signals,
      exit: code => {
        atExit = JSON.parse(readFileSync(join(laneDir, LANE_JSON), 'utf8'))
        said = b.deps.lines.join('\n')
        signals.exit(code)
      }
    }
    rememberRunKey(KEY)
    await b.lane({ runDir: laneDir })
    assert.equal(signals.exits[0], 143)
    assert.equal(atExit.reason, 'a one-run key is in typed.txt')
    assert.match(said, /^a one-run key is in typed\.txt$/m)
    assert.ok(!said.includes(KEY))
  })

  it('keeps why the lane stopped when a signal finds a key after it', async () => {
    const b = await bench()
    const signals = fakeSignals()
    const laneDir = mkdtempSync(join(tmpdir(), 'edge-e2e-stopped-lane-'))
    let atExit: string | undefined
    b.deps.signals = {
      ...signals,
      exit: code => {
        atExit ??= JSON.parse(
          readFileSync(join(laneDir, LANE_JSON), 'utf8')
        ).reason
        signals.exit(code)
      }
    }
    b.fake.devices.fail = ({ method, path }) =>
      method === 'POST' && path === 'leases'
        ? { status: 502, code: 'DEVICE_ERROR', message: 'no phone today' }
        : undefined
    b.deps.stackDown = async () => {
      writeFileSync(join(laneDir, 'typed.txt'), KEY)
      signals.send('SIGTERM')
      await signals.exited
    }
    rememberRunKey(KEY)
    await b.lane({ runDir: laneDir })
    assert.equal(signals.exits[0], 143)
    assert.match(
      atExit ?? '',
      /^.*no phone today.*; a one-run key is in typed\.txt$/
    )
  })
})

describe('lane run', () => {
  it('runs three scenarios on one build, stack, lease and install, its app stopped before each later restore', async () => {
    const b = await bench()
    const answer = await b.lane()
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    assert.equal(answer.exitCode, 0)
    const next = ['kill', 'restore hello', 'clear', 'link', 'kill']
    assert.deepEqual(b.events, [
      'build',
      `stack up capture ${LANE_STACK_TTL_MINUTES} []`,
      'restore hello',
      'download 41',
      'lease',
      'install',
      'clear',
      'link',
      'kill',
      ...next,
      ...next,
      'release',
      `stack down ${STACK_ID}`
    ])
    assert.equal(LANE_STACK_TTL_MINUTES, 120)
    assert.equal(b.fake.devices.leases.size, 0)

    const json = laneJson(answer)
    assert.equal(json.lane, 'things')
    assert.equal(json.id, 'LANE5')
    assert.equal(json.surface, 'ios-app')
    assert.match(
      json.label,
      /^edge-e2e lane-things-ios-app-20261204-120000-[0-9a-f]{4}$/
    )
    assert.equal(json.status, 'passed')
    assert.equal(json.exitCode, 0)
    assert.equal(json.reason, undefined)
    assert.deepEqual(json.stack, {
      id: STACK_ID,
      name: 'p07',
      kept: false,
      expiresAt: EXPIRES
    })
    assert.deepEqual(json.phone, { id: IOS, class: 'ios-phone', os: 'ios26' })
    assert.deepEqual(
      json.scenarios.map(({ id, status, runDir }) => ({ id, status, runDir })),
      ['one', 'two', 'three'].map(name => ({
        id: `${SPEC}#${name}`,
        status: 'passed',
        runDir: join(answer.laneDir, `cat_thing-${name}`)
      }))
    )
    // Each scenario has its own result.json, on the lane's one lease:
    for (const { runDir } of json.scenarios) {
      const result = JSON.parse(
        readFileSync(join(runDir!, 'result.json'), 'utf8')
      )
      assert.equal(result.runner.devices.phone.lease, 'lease-1@lab')
    }
    assert.match(
      answer.laneDir,
      /\/lane-things-ios-app-20261204-120000-[0-9a-f]{4}$/
    )
  })

  it("brings the stack up in the lane's push mode, and builds with its modules", async () => {
    const b = await bench({
      lane: { push: 'deliver', with: { 'edge-core-js': 'paul/x' } },
      scenarios: { one: PASS },
      extra: "stackOptions: { one: { push: 'deliver' } },"
    })
    const asked: unknown[] = []
    b.deps.checkKeys = async needs => {
      asked.push(needs)
      return {}
    }
    b.deps.readStack = async ref => {
      assert.equal(ref, STACK_ID)
      return { ...STACK, push: 'deliver' }
    }
    const builds: unknown[] = []
    b.deps.build = async (withs, _checkout, options) => {
      builds.push([withs, options])
      return BUILD
    }
    // Its chooser shows at once, so the run does not wait for one:
    b.fake.devices.phones[1].linkChooser = true
    const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-lane-'))
    const answer = await b.lane({ surface: 'android-app', runDir })
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    assert.equal(answer.laneDir, runDir)
    assert.deepEqual(asked[0], {
      goldens: false,
      stack: 'up',
      specSecrets: [],
      push: 'deliver'
    })
    assert.deepEqual(builds, [[['edge-core-js=paul/x'], { production: false }]])
    assert.ok(b.events.includes('stack up deliver 120 [edge-core-js=paul/x]'))
    assert.deepEqual(laneJson(answer).with, { 'edge-core-js': 'paul/x' })
    assert.equal(laneJson(answer).phone?.class, 'android-phone')
  })

  it('checks the keys its scenarios need, each once, before it builds', async () => {
    const asks = ['cat/a', 'cat/b']
    const extra = "secrets: ['ipApi'],"
    const b = await bench({
      specs: Object.fromEntries(
        asks.map(id => [id, specOf(id, { one: PASS }, extra)])
      ),
      lane: { scenarios: asks.map(id => `${id}#one`) }
    })
    const asked: unknown[] = []
    b.deps.checkKeys = async needs => {
      asked.push(needs)
      throw new Blocked('no keys today')
    }
    /** What the lane asks with a pin for `variant`. */
    const goldensWith = async (variant: string): Promise<unknown> => {
      const dir = join(b.checkout, 'e2e', 'goldens', 'edge', 'cat', 'b#one')
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, `home-${variant}.sha256`), 'a'.repeat(64))
      await b.lane()
      return asked.pop()
    }
    const needs = { stack: 'up', specSecrets: ['ipApi'], push: 'capture' }
    assert.deepEqual(await goldensWith('ios-phone-iPhone15-1178x2556-ios26'), {
      goldens: true,
      ...needs
    })
    // So does another phone's pin, a reference for this one's golden:
    assert.deepEqual(
      await goldensWith('android-phone-Pixel6Pro-1440x3120-android16'),
      {
        goldens: true,
        ...needs
      }
    )
    assert.deepEqual(b.events, [])
  })

  it('rides out a Mason outage that loses its release, and leaves no lease', async () => {
    const b = await bench()
    let lost = 0
    b.fake.devices.fail = ({ method, path }) =>
      ((method === 'DELETE' && path.startsWith('leases/')) ||
        (method === 'GET' && path === 'leases')) &&
      ++lost % 12 !== 0
        ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
        : undefined
    const answer = await b.lane()
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    assert.ok(lost >= 24, String(lost))
    assert.equal(b.fake.devices.leases.size, 0)

    // The grant's answer is lost too, so only the sweep can release it:
    const swept = await bench()
    const inner = swept.fake.answer
    let sweeps = 0
    swept.fake.answer = async request => {
      const path = request.url.pathname
      const lease = request.method === 'POST' && path.endsWith('/leases')
      if (request.method === 'GET' && path.endsWith('/leases') && ++sweeps < 12)
        return envelope({
          status: 503,
          code: 'DAEMON_UNAVAILABLE',
          message: 'restarting'
        })
      const given = await inner(request)
      return lease ? LOST_GRANT : given
    }
    assert.equal((await swept.lane()).status, 'harness-error')
    assert.ok(sweeps >= 12, String(sweeps))
    assert.equal(swept.fake.devices.leases.size, 0)
  })

  it('names the Mason outage that stopped it', async () => {
    const b = await bench()
    b.fake.devices.fail = ({ path }) =>
      path === 'devices'
        ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
        : undefined
    const answer = await b.lane()
    assert.equal(answer.status, 'harness-error')
    assert.match(
      laneJson(answer).reason ?? '',
      /^Mason was away \(DAEMON_UNAVAILABLE\) during the devices target list, still away after 5 min/
    )
    assert.deepEqual(b.events, [])
  })

  it('builds the CLI once, before the app, only for a lane whose scenarios call it', async () => {
    const without = await bench()
    await without.lane()
    assert.equal(count(without.events, 'cli build'), 0)

    const b = await bench({ extra: 'cli: true,' })
    const answer = await b.lane()
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    assert.deepEqual(b.events.slice(0, 2), ['cli build', 'build'])
    assert.equal(count(b.events, 'cli build'), 1)
    assert.equal(count(b.events, 'cli close'), 3)
  })

  it('shares one fresh account among its scenarios, until one does not pass', async () => {
    const share = 'await ctx.accounts.freshAccount({ shared: true })'
    const b = await bench({
      extra: 'cli: true,',
      scenarios: {
        one: `async ctx => { ${share} }`,
        two: `async ctx => { ${share}; throw new Error('left it changed') }`,
        three: `async ctx => { ${share} }`,
        four: `async ctx => { ${share} }`
      }
    })
    b.deps.edgeCli = async () => ({
      open: () => ({
        run: async args => {
          b.events.push(`cli ${args.join(' ')}`)
          return {
            code: 0,
            stdout: JSON.stringify({ sessionId: 'sess_1', rootLoginId: '1' }),
            stderr: ''
          }
        },
        close: async () => {},
        abort: () => {},
        withholdAnswers: () => {}
      })
    })
    const answer = await b.lane()
    assert.deepEqual(
      laneJson(answer).scenarios.map(row => [row.status, row.reason]),
      [
        ['passed', undefined],
        ['failed', 'left it changed'],
        ['passed', undefined],
        ['passed', undefined]
      ]
    )
    const calls = b.events
      .map(event =>
        /^cli (create-account|login-with-password) --username=(.*)$/.exec(event)
      )
      .filter(match => match != null)
      .map(match => [match?.[1], match?.[2]])
    const [first, third] = [calls[0][1], calls[2][1]]
    assert.notEqual(first, third)
    assert.deepEqual(calls, [
      ['create-account', first],
      ['login-with-password', first],
      ['create-account', third],
      ['login-with-password', third]
    ])
    const text = readFileSync(join(answer.laneDir, LANE_JSON), 'utf8')
    assert.ok(!text.includes(String(first)), text)
  })

  it("keeps a failed lane's stack, runs the rest, and releases the phone", async () => {
    const b = await bench({
      scenarios: {
        one: "async () => { throw new Error('no such wallet') }",
        two: PASS
      }
    })
    const answer = await b.lane()
    assert.equal(answer.status, 'failed')
    assert.equal(answer.exitCode, 1)
    const json = laneJson(answer)
    assert.deepEqual(
      json.scenarios.map(row => [row.status, row.reason]),
      [
        ['failed', 'no such wallet'],
        ['passed', undefined]
      ]
    )
    // The lane ran to its end, so the failure is the scenario's alone:
    assert.equal(json.reason, undefined)
    assert.equal(json.stack?.kept, true)
    assert.equal(json.stack?.expiresAt, EXPIRES)
    assert.ok(!b.events.some(event => event.startsWith('stack down')))
    // The app is stopped after its last launch, before the phone goes:
    assert.deepEqual(b.events.slice(-4), ['link', 'kill', 'kill', 'release'])
    assert.equal(b.fake.devices.leases.size, 0)
    assert.ok(
      b.deps.lines.includes(
        `stack ${STACK_ID} is kept for a re-run until ${EXPIRES}; take it down with stack down ${STACK_ID}`
      )
    )
  })

  it('releases the phone and takes the stack down when the app cannot be stopped', async () => {
    const b = await bench({
      scenarios: { one: "async () => { throw new Error('no such wallet') }" }
    })
    let kills = 0
    b.fake.devices.fail = ({ path }) =>
      path.endsWith('/killApp') && ++kills > 1
        ? { status: 502, code: 'DEVICE_ERROR', message: 'gone' }
        : undefined
    const answer = await b.lane()
    assert.equal(answer.status, 'failed')
    assert.equal(answer.reason, undefined)
    assert.equal(kills, 3)
    const said = b.deps.lines.findIndex(line =>
      /^could not stop the app on phone-1@lab: killApp .* failed twice/.test(
        line
      )
    )
    assert.notEqual(said, -1, b.deps.lines.join('\n'))
    assert.equal(
      b.deps.lines[said + 1],
      'the stack is not kept: that app may still sync into its worlds'
    )
    assert.equal(b.fake.devices.leases.size, 0)
    assert.equal(laneJson(answer).stack?.kept, false)
    assert.deepEqual(b.events.slice(-2), ['release', `stack down ${STACK_ID}`])
  })

  it('takes the stack down after a scenario that is blocked, stray or fails its setup', async () => {
    for (const [body, status] of [
      ["async () => 'blocked'", 'blocked'],
      [
        `async () => { ${STRAY}; await new Promise(resolve => setTimeout(resolve, 50)) }`,
        'harness-error'
      ]
    ]) {
      const b = await bench({ scenarios: { one: PASS, two: body } })
      standInProcess(b)
      const answer = await b.lane()
      assert.equal(answer.status, status, b.deps.lines.join('\n'))
      assert.equal(laneJson(answer).stack?.kept, false)
      assert.equal(b.events.at(-1), `stack down ${STACK_ID}`)
      assert.equal(b.fake.devices.leases.size, 0)
    }

    // A later scenario whose setup breaks:
    const b = await bench()
    let clears = 0
    b.fake.devices.fail = ({ path }) =>
      path.endsWith('/clearState') && ++clears === 2
        ? { status: 422, code: 'COMMAND_FAILED', message: 'x' }
        : undefined
    const answer = await b.lane()
    assert.deepEqual(
      laneJson(answer).scenarios.map(row => row.status),
      ['passed', 'harness-error', 'passed']
    )
    assert.equal(b.fake.devices.leases.size, 0)
    assert.equal(b.events.at(-1), `stack down ${STACK_ID}`)
  })

  it('lets no scenario that a stray error ended drive the phone under the next one', async () => {
    const b = await bench({
      scenarios: {
        // Its code goes on after the run has given it up:
        one: `async ctx => {
          ${STRAY}
          await new Promise(resolve => setTimeout(resolve, 60))
          try {
            await ctx.device('phone').tapOn({ text: 'from the last one' })
          } catch (error) { globalThis.laneLateTap = error.message }
        }`,
        two: 'async () => { await new Promise(resolve => setTimeout(resolve, 120)) }'
      }
    })
    standInProcess(b)
    const answer = await b.lane()
    assert.deepEqual(
      laneJson(answer).scenarios.map(row => row.status),
      ['harness-error', 'passed']
    )
    assert.ok(!b.fake.devices.commands.some(row => row.name === 'tapOn'))
    assert.equal(
      (globalThis as { laneLateTap?: string }).laneLateTap,
      `${IOS} tapOn: the scenario that sent it has ended`
    )
  })

  it('puts the phone back after a scenario a stray error kept from doing it, before the next', async () => {
    for (const broken of [false, true]) {
      const b = await bench({
        scenarios: {
          one: `async ctx => {
            const phone = ctx.device('phone')
            await phone.startRecording({ path: 'x' })
            ${STRAY}
            try {
              await new Promise(resolve => setTimeout(resolve, 20))
            } finally { await phone.stopRecording({ path: 'x' }) }
          }`,
          two: PASS
        }
      })
      standInProcess(b)
      if (broken)
        b.fake.devices.fail = ({ path }) =>
          path.endsWith('/pressKey')
            ? { status: 422, code: 'COMMAND_FAILED', message: 'x' }
            : undefined
      const answer = await b.lane()
      assert.deepEqual(
        laneJson(answer).scenarios.map(row => row.status),
        ['harness-error', 'passed']
      )
      // Each attach asks whether the node still has the app's file:
      const calls = b.fake.devices.seen
        .filter(row => !row.path.includes('/blobs/'))
        .map(row => row.path.split('/').at(-1))
      const from = calls.indexOf('startRecording')
      assert.deepEqual(
        calls.slice(from, calls.indexOf('killApp', from)),
        // The renewal tells that the phone is still the lane's:
        [
          'startRecording',
          'renew',
          // Its captures are off, as a scenario's are not:
          'detach',
          'attach',
          'swipe',
          'pressKey',
          'detach'
        ].concat(['devices', 'attach']),
        calls.join(' ')
      )
      assert.equal(
        b.deps.lines.some(line =>
          line.startsWith(`could not put ${IOS} back: `)
        ),
        broken
      )
    }
  })

  it('starts the next scenario once the code of one a stray error ended has stopped', async () => {
    remember('hunter2-hunter2')
    const log: string[] = []
    ;(globalThis as any).laneLog = log
    const b = await bench({
      scenarios: {
        // Its cleanup puts the shared stack back, as a rates scenario does:
        one: `async () => {
          ${STRAY}
          try {
            await new Promise(resolve => setTimeout(resolve, 60))
            throw new Error('saw hunter2-hunter2')
          } finally { globalThis.laneLog.push('one cleaned up') }
        }`,
        two: "async () => { globalThis.laneLog.push('two started') }"
      }
    })
    standInProcess(b)
    const answer = await b.lane()
    assert.deepEqual(log, ['one cleaned up', 'two started'])
    const [one, two] = laneJson(answer).scenarios
    assert.deepEqual([one.status, two.status], ['harness-error', 'passed'])
    // The harness's own late result.json did not replace the run's:
    const text = readFileSync(join(one.runDir!, 'result.json'), 'utf8')
    const result = JSON.parse(text)
    assert.equal(result.status, 'harness-error')
    assert.equal(
      result.reason,
      'an unhandled rejection during the scenario: stray'
    )
    assert.equal(result.reason, one.reason)
    assert.equal(result.runner.devices.phone.id, IOS)
    assert.ok(!text.includes('hunter2'), text)
  })

  it('runs nothing more on the stack of a scenario whose code does not stop', async () => {
    const b = await bench({
      scenarios: {
        one: `async () => { ${STRAY}; await new Promise(() => {}) }`,
        two: PASS
      }
    })
    standInProcess(b)
    b.deps.abandonedWaitMs = 20
    const answer = await b.lane()
    const stray = 'an unhandled rejection during the scenario: stray'
    const reason = `${SPEC}#one did not stop running: ${stray}`
    assert.equal(answer.status, 'harness-error')
    assert.equal(answer.reason, reason)
    const json = laneJson(answer)
    assert.deepEqual(
      json.scenarios.map(row => [row.status, row.reason, row.runDir != null]),
      [
        ['harness-error', stray, true],
        ['harness-error', `not run: ${reason}`, false]
      ]
    )
    assert.equal(json.phone?.id, IOS)
    assert.ok(
      b.deps.lines.includes("the scenario's own code still runs after 0 s")
    )
    assert.equal(b.fake.devices.leases.size, 0)
    assert.equal(b.events.at(-1), `stack down ${STACK_ID}`)
  })

  it('listens for stray errors from its start to its end, once', async () => {
    const event = 'unhandledRejection'
    const before = process.listenerCount(event)
    const seen: number[] = []
    ;(globalThis as any).laneListeners = () =>
      seen.push(process.listenerCount(event) - before)
    const b = await bench({
      scenarios: {
        one: 'async () => { globalThis.laneListeners() }',
        two: PASS
      }
    })
    // None of its own, so the lane makes the one its scenarios share:
    b.deps.containment = undefined
    const control = b.deps.control(STACK)
    b.deps.control = () => ({
      ...control,
      restoreWorld: async world => {
        ;(globalThis as any).laneListeners()
        return await control.restoreWorld(world)
      }
    })
    const answer = await b.lane()
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    assert.deepEqual(seen, [1, 1, 1])
    assert.equal(process.listenerCount(event), before)
  })

  it('ends as a harness error on a stray error outside a scenario, with its phone and stack let go', async () => {
    const threw = 'an uncaught exception during the lane: a handler threw'
    const raise = (): void => {
      setImmediate(() =>
        (globalThis as any).edgeE2eLaneProcess.emit(
          'uncaughtException',
          new Error('a handler threw')
        )
      )
    }
    const never = async (): Promise<never> => {
      raise()
      return await new Promise(() => undefined)
    }
    const late = async (): Promise<void> => {
      raise()
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    const cases: Array<
      [(b: Bench) => void, Array<RunStatus | undefined>, string[], boolean?]
    > = [
      // A build that never answers:
      [
        b => {
          b.deps.build = never
        },
        [undefined, undefined, undefined],
        [],
        true
      ],
      // A CLI, then a build, that answers after the error:
      [
        b => {
          const { load } = b.deps
          b.deps.load = file => {
            const loaded = load(file)
            const normalizedNeeds = (spec: any): any => ({
              ...loaded.harness.normalizedNeeds(spec),
              cli: true
            })
            return {
              ...loaded,
              harness: { ...loaded.harness, normalizedNeeds }
            }
          }
          const { edgeCli } = b.deps
          b.deps.edgeCli = async checkout => {
            await late()
            return await edgeCli(checkout)
          }
        },
        [undefined, undefined, undefined],
        ['cli build']
      ],
      [
        b => {
          const { build } = b.deps
          b.deps.build = async (...args) => {
            await late()
            return await build(...args)
          }
        },
        [undefined, undefined, undefined],
        ['build']
      ],
      // A stack that comes up after the error:
      [
        b => {
          const { stackUp } = b.deps
          b.deps.stackUp = async (...args) => {
            await late()
            return await stackUp(...args)
          }
        },
        [undefined, undefined, undefined],
        ['build', 'stack up capture 120 []', `stack down ${STACK_ID}`]
      ],
      // A later scenario's setup that never answers:
      [
        b => {
          const control = b.deps.control(STACK)
          let restores = 0
          b.deps.control = () => ({
            ...control,
            restoreWorld: async world =>
              ++restores === 2
                ? await never()
                : await control.restoreWorld(world)
          })
        },
        ['passed', undefined, undefined],
        ['release', `stack down ${STACK_ID}`],
        true
      ],
      // And one that answers after the error, and goes on to the phone:
      [
        b => {
          const control = b.deps.control(STACK)
          let restores = 0
          b.deps.control = () => ({
            ...control,
            restoreWorld: async world => {
              if (++restores === 2) await late()
              return await control.restoreWorld(world)
            }
          })
        },
        ['passed', 'harness-error', undefined],
        ['kill', 'restore hello', 'release', `stack down ${STACK_ID}`]
      ],
      // The first one's, which goes on to ask for a phone:
      [
        b => {
          const control = b.deps.control(STACK)
          b.deps.control = () => ({
            ...control,
            restoreWorld: async world => {
              await late()
              return await control.restoreWorld(world)
            }
          })
        },
        ['harness-error', undefined, undefined],
        ['restore hello', 'download 41', `stack down ${STACK_ID}`]
      ],
      // And as its setup opens the stack link, so that the lane is ending when
      // the harness attaches the app:
      [
        b => {
          b.deps.abandonedWaitMs = 10_000
          const inner = b.fake.answer
          b.fake.answer = async request => {
            const { pathname } = request.url
            if (pathname.endsWith('/commands/openLink')) raise()
            if (pathname.endsWith('/commands/launchApp'))
              b.events.push('launch')
            if (pathname.endsWith('/attach')) b.events.push('attach')
            return await inner(request)
          }
        },
        ['harness-error', undefined, undefined],
        [
          'attach',
          'clear',
          'link',
          'kill',
          'launch',
          'release',
          `stack down ${STACK_ID}`
        ]
      ]
    ]
    for (const [breakIt, statuses, events, still = false] of cases) {
      const b = await bench()
      standInProcess(b)
      b.deps.abandonedWaitMs = 100
      breakIt(b)
      const answer = await b.lane()
      assert.equal(answer.status, 'harness-error')
      assert.equal(answer.reason, threw)
      const json = laneJson(answer)
      assert.equal(json.status, 'harness-error')
      assert.deepEqual(
        json.scenarios.map(row => row.status),
        statuses
      )
      assert.deepEqual(
        // Every event, for one that ended before its first scenario:
        json.scenarios[0].status == null
          ? b.events
          : b.events.slice(-events.length),
        events
      )
      assert.equal(b.fake.devices.leases.size, 0)
      // Said only of a step that never stopped:
      assert.equal(
        b.deps.lines.includes(
          'what the lane was doing still runs after 0 s; stack status lists a stack it may leave up'
        ),
        still,
        b.deps.lines.join('\n')
      )
    }
  })

  it('ends its process with its own exit code when a call of its end throws from a handler', async () => {
    for (const [call, said, kept] of [
      ['release', `could not release ${IOS}`, false],
      ['leases', "could not release what else the lane's label holds", false],
      ['stackDown', `could not take down ${STACK_ID}`, true],
      ['close', 'could not close the Mason client', false]
    ] as const) {
      const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-lane-'))
      const { code, stdout, stderr } = await execFile(process.execPath, [
        '-r',
        'sucrase/register',
        join(__dirname, 'test', 'strayLane.ts'),
        call,
        runDir
      ])
      assert.equal(code, EXIT_CODES.blocked, `${stdout}${stderr}`)
      assert.ok(
        stdout.includes(
          `${said}: an uncaught exception as the lane ended: a handler threw`
        ),
        stdout
      )
      // The rest of its end still ran, to lane.json's last write:
      assert.equal(stdout.includes(`stack ${STACK_ID} is down`), !kept)
      const json = JSON.parse(readFileSync(join(runDir, LANE_JSON), 'utf8'))
      assert.equal(json.status, 'blocked')
      assert.equal(json.stack.kept, kept)
    }
  })

  it('lets go of its phone and stack, and ends, though nobody reads its output', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-lane-'))
    const script = join(__dirname, 'test', 'strayLane.ts')
    // One that never ends is killed, and so has no exit code:
    const child = spawn(
      process.execPath,
      ['-r', 'sucrase/register', script, 'unread', runDir],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60_000,
        killSignal: 'SIGKILL'
      }
    )
    // Its readers go before it has printed a line:
    child.stdout.destroy()
    child.stderr.destroy()
    const code = await new Promise(resolve => child.on('exit', resolve))
    assert.equal(code, EXIT_CODES.blocked)
    const json = JSON.parse(readFileSync(join(runDir, LANE_JSON), 'utf8'))
    assert.equal(json.status, 'blocked')
    assert.equal(json.phone.id, IOS)
    assert.equal(json.stack.kept, false)
    assert.equal(readFileSync(join(runDir, 'leases'), 'utf8'), '0')
  })

  it('says at once the stray error that stops it, and what its steps do after it', async () => {
    const b = await bench()
    standInProcess(b)
    b.deps.abandonedWaitMs = 20
    const emit = (message: string): void => {
      ;(globalThis as any).edgeE2eLaneProcess.emit(
        'uncaughtException',
        new Error(message)
      )
    }
    let atOnce: string[] = []
    b.deps.build = async () => {
      setImmediate(() => {
        emit('first')
      })
      await new Promise(resolve => setTimeout(resolve, 5))
      atOnce = [...b.deps.lines]
      emit('second')
      throw new Error('Mason answered 500: no machine')
    }
    const answer = await b.lane()
    const first = 'an uncaught exception during the lane: first'
    assert.equal(answer.reason, first)
    assert.equal(atOnce.at(-1), `the lane stops: ${first}`)
    for (const line of [
      'an uncaught exception during the lane: second (after the one that stopped it)',
      'what the lane was doing then failed: Mason answered 500: no machine'
    ])
      assert.ok(b.deps.lines.includes(line), b.deps.lines.join('\n'))
  })

  it("drives its scenarios through one Mason client, closed at its end, each one's files in its own directory", async () => {
    const shot = `async ctx => {
      const { attach } = ctx.handoff.devices.phone
      globalThis.laneAttaches.push(attach.appFile)
      await ctx.device('phone').takeScreenshot({ path: 'shot.png' })
    }`
    const attaches: string[] = []
    ;(globalThis as any).laneAttaches = attaches
    const b = await bench({ scenarios: { one: shot, two: shot } })
    const { devices } = b.deps
    const opened: string[] = []
    let closed = 0
    b.deps.devices = runDir => {
      opened.push(runDir)
      const client = devices(runDir)
      return {
        ...client,
        close: async () => {
          // With its phone let go, and its stack down:
          assert.equal(b.events.at(-1), `stack down ${STACK_ID}`)
          ++closed
          await client.close()
        }
      }
    }
    const masonHome = process.env.MASON_DAEMON_HOME
    const answer = await b.lane()
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    assert.deepEqual(opened, [answer.laneDir])
    assert.equal(closed, 1)
    assert.ok(existsSync(join(answer.laneDir, 'mason-home')))
    assert.equal(process.env.MASON_DAEMON_HOME, masonHome)
    // The second installs nothing, and its attach names the build all the same:
    assert.equal(count(b.events, 'install'), 1)
    assert.equal(attaches.length, 2)
    assert.equal(attaches[0], attaches[1])
    assert.ok(existsSync(attaches[0]))
    for (const { runDir } of laneJson(answer).scenarios)
      assert.ok(existsSync(join(runDir!, 'shot.png')), runDir)
    assert.ok(!existsSync(join(answer.laneDir, 'shot.png')))
  })

  it('ends with its own status when its Mason client does not close', async () => {
    const b = await bench({ scenarios: { one: PASS } })
    const { devices } = b.deps
    b.deps.devices = runDir => {
      const client = devices(runDir)
      return {
        ...client,
        close: async () => {
          await client.close()
          throw new Error('socket wedged')
        }
      }
    }
    const answer = await b.lane()
    assert.equal(answer.status, 'passed')
    assert.equal(laneJson(answer).status, 'passed')
    assert.ok(
      b.deps.lines.includes('could not close the Mason client: socket wedged')
    )
  })

  it('answers the worst status, and its exit code, for each pair', async () => {
    const order: RunStatus[] = [
      'failed',
      'harness-error',
      'blocked',
      'needs-review',
      'unbaselined',
      'passed'
    ]
    for (const [i, worse] of order.entries())
      for (const better of order.slice(i)) {
        assert.equal(worstStatus([worse, better]), worse)
        assert.equal(worstStatus([better, worse]), worse)
      }
    for (const status of order) {
      const b = await bench({
        scenarios: { one: `async () => '${status}'`, two: PASS }
      })
      const answer = await b.lane()
      assert.equal(answer.status, status)
      assert.equal(answer.exitCode, EXIT_CODES[status])
      assert.equal(laneJson(answer).exitCode, EXIT_CODES[status])
      assert.equal(laneJson(answer).stack?.kept, status === 'failed')
    }
  })

  it('waits for a phone once, and records the rest as not run', async () => {
    const b = await bench()
    occupy(b)
    b.deps.config.deviceWaitMinutes = 1
    const answer = await b.lane()
    const reason = 'no free ios-phone on 127.0.0.1'
    assert.equal(answer.status, 'blocked')
    assert.equal(answer.reason, reason)
    const json = laneJson(answer)
    assert.deepEqual(
      json.scenarios.map(row => [row.status, row.reason, row.runDir != null]),
      [
        ['blocked', reason, true],
        ['blocked', `not run: ${reason}`, false],
        ['blocked', `not run: ${reason}`, false]
      ]
    )
    assert.equal(json.minutes, 1)
    assert.deepEqual(
      json.scenarios.map(row => row.minutes),
      [1, 0, 0]
    )
    assert.equal(json.phone, undefined)
    assert.equal(
      b.deps.lines.filter(line => line.includes('waiting up to 1 min')).length,
      1
    )
    assert.equal(b.events.at(-1), `stack down ${STACK_ID}`)
    assert.ok(b.fake.devices.leases.has('lease-9@lab'))
  })

  it('refuses a lane it cannot run before anything is procured', async () => {
    const cases: Array<
      [Parameters<typeof bench>[0], Parameters<Bench['lane']>[0], RegExp]
    > = [
      [{}, { lane: 'nope' }, /has no lane nope; it has things/],
      [
        { lane: { world: 'elsewhere' } },
        {},
        /has no lane things[^]*things LANE5: world must be/
      ],
      [{ lane: { scenarios: [] } }, {}, /things \(LANE5\) has no scenarios/],
      [
        { lane: { push: 'deliver' } },
        {},
        /push: cat\/thing#one needs capture, not the lane's deliver/
      ],
      [
        { lane: { scenarios: ['cat/gone#one'] } },
        {},
        /cat\/gone#one names no scenario/
      ],
      [
        { lane: { scenarios: [`${SPEC}#one`, `${SPEC}#two`, `${SPEC}#one`] } },
        {},
        /cat\/thing#one is listed 2 times/
      ],
      [{ extra: 'title: 7,' }, {}, /cat\/thing: title is required/],
      [
        {},
        { surface: 'web' },
        /cannot run on web: cat\/thing#one does not declare it/
      ],
      [
        {
          extra: `surfaces: { 'ios-app': { devices: [
            { role: 'a', needs: { class: 'ios-phone' }, simulator: 'never' },
            { role: 'b', needs: { class: 'ios-phone' }, simulator: 'never' }
          ] } },`
        },
        {},
        /has one phone, and cat\/thing#one needs 2 on ios-app/
      ],
      [
        { lane: { with: { 'edge-core-jss': 'x' } } },
        {},
        /^things \(LANE5\): with: --with names no known module edge-core-jss; the modules are .*edge-core-js/
      ]
    ]
    for (const [setup, given, reason] of cases) {
      const b = await bench(setup)
      const answer = await b.lane(given)
      assert.equal(answer.status, 'blocked', answer.reason)
      assert.equal(answer.exitCode, 2)
      assert.equal(answer.laneDir, '')
      assert.match(answer.reason ?? '', reason)
      assert.deepEqual(b.events, [])
      assert.equal(existsSync(b.deps.config.runsDir), false)
    }
  })

  it('refuses a lane whose scenarios need different phones', async () => {
    const b = await bench({
      specs: {
        'cat/a': specOf('cat/a', { one: PASS }),
        'cat/b': specOf('cat/b', { one: PASS })
      },
      lane: { scenarios: ['cat/a#one', 'cat/b#one'] }
    })
    // A feature, which no spec can name yet, so the harness answers it:
    const { load } = b.deps
    b.deps.load = file => {
      const loaded = load(file)
      const normalizedNeeds = (spec: any): any => {
        const needs = loaded.harness.normalizedNeeds(spec)
        if (spec.id === 'cat/b') needs.surfaces[0].roles[0].features.push('nfc')
        return needs
      }
      return { ...loaded, harness: { ...loaded.harness, normalizedNeeds } }
    }
    const answer = await b.lane()
    assert.equal(answer.status, 'blocked')
    assert.equal(
      answer.reason,
      'things (LANE5) has one phone, and cat/b#one needs ios-phone nfc, not the ios-phone of cat/a#one'
    )
    assert.deepEqual(b.events, [])
  })

  it('names the spec that does not load or cannot be checked', async () => {
    const throwing = await bench({
      specs: { [SPEC]: 'const none = undefined\nexport default none.b' }
    })
    const answer = await throwing.lane()
    assert.equal(answer.status, 'harness-error')
    assert.match(
      answer.reason ?? '',
      /^cat\/thing: does not load: Cannot read properties of undefined/
    )

    const b = await bench()
    const { load } = b.deps
    b.deps.load = file => ({
      ...load(file),
      get spec(): any {
        return new Proxy(
          {},
          {
            get: () => {
              throw new Error('unreadable')
            }
          }
        )
      }
    })
    assert.equal(
      (await b.lane()).reason,
      'cat/thing: could not be checked: unreadable'
    )
    // One that blocks still does:
    b.deps.load = () => {
      throw new Blocked('no harness here')
    }
    const refused = await b.lane()
    assert.equal(refused.status, 'blocked')
    assert.equal(refused.reason, 'cat/thing: does not load: no harness here')
  })

  it('leaves a lane.json with the status and reason when it stops before its scenarios', async () => {
    const cases: Array<[(b: Bench) => void, RunStatus, RegExp, string[]]> = [
      [
        b => {
          b.deps.checkKeys = async () => {
            throw new Blocked('secret ipApi is missing')
          }
        },
        'blocked',
        /secret ipApi is missing/,
        []
      ],
      [
        b => {
          b.fake.devices.phones.shift()
        },
        'blocked',
        /^no ios-phone on 127\.0\.0\.1$/,
        []
      ],
      [
        b => {
          b.deps.config.excludeDevices = [IOS]
        },
        'blocked',
        /no physical ios-phone that is not excluded \(excluded: phone-1@lab\)/,
        []
      ],
      [
        b => {
          b.deps.build = async () => {
            throw new Blocked('the build branch is refused')
          }
        },
        'blocked',
        /the build branch is refused/,
        []
      ],
      [
        b => {
          b.deps.stackUp = async () => {
            throw new Error('no machine')
          }
        },
        'harness-error',
        /^no machine$/,
        ['build']
      ]
    ]
    for (const [breakIt, status, reason, events] of cases) {
      const b = await bench()
      breakIt(b)
      const answer = await b.lane()
      assert.equal(answer.status, status)
      assert.match(answer.reason ?? '', reason)
      const json = laneJson(answer)
      assert.equal(json.status, status)
      assert.equal(json.exitCode, EXIT_CODES[status])
      assert.match(json.reason ?? '', reason)
      assert.equal(json.stack, undefined)
      assert.ok(json.scenarios.every(row => row.status == null))
      assert.deepEqual(b.events, events)
    }
  })

  it('installs again for the next scenario after an install that failed', async () => {
    const b = await bench()
    let installs = 0
    b.fake.devices.fail = ({ method, path }) =>
      method === 'POST' && path.endsWith('/apps') && ++installs === 1
        ? { status: 502, code: 'DEVICE_ERROR', message: 'devicectl' }
        : undefined
    const answer = await b.lane()
    assert.deepEqual(
      laneJson(answer).scenarios.map(row => row.status),
      ['harness-error', 'passed', 'passed']
    )
    assert.equal(count(b.events, 'install'), 2)
    assert.equal(count(b.events, 'lease'), 1)
    // No app is stopped on a phone that may not have it:
    const { events } = b
    assert.ok(
      !events
        .slice(events.indexOf('install'), events.lastIndexOf('install'))
        .includes('kill')
    )
    assert.equal(b.fake.devices.leases.size, 0)
  })

  it('installs again for the next scenario after a clearState that broke, its app stopped first', async () => {
    const b = await bench()
    let clears = 0
    b.fake.devices.fail = ({ path }) =>
      path.endsWith('/clearState') && ++clears === 1
        ? { status: 502, code: 'DEVICE_ERROR', message: 'devicectl' }
        : undefined
    const answer = await b.lane()
    assert.deepEqual(
      laneJson(answer).scenarios.map(row => row.status),
      ['harness-error', 'passed', 'passed'],
      b.deps.lines.join('\n')
    )
    // Once more, and not for the third:
    const { events } = b
    assert.equal(count(events, 'install'), 2)
    const broken = events.indexOf('clear')
    assert.deepEqual(
      events
        .slice(broken + 1)
        .filter(event => ['kill', 'restore hello', 'install'].includes(event))
        .slice(0, 3),
      ['kill', 'restore hello', 'install']
    )
    assert.equal(count(events, 'lease'), 1)
  })

  it('ends at a scenario during which its lease ended, with the rest not run and its stack down', async () => {
    const lose = (b: Bench): void => {
      // An admin releases it, and another person takes the phone:
      b.fake.devices.leases.clear()
      occupy(b)
    }
    const tap = "await ctx.device('phone').tapOn({ text: 'x' })"
    const cases: Array<[string, Record<string, string>, RunStatus[]]> = [
      // Between two steps:
      [
        'one',
        {
          one: `async ctx => { globalThis.loseLaneLease(); ${tap} }`,
          two: PASS,
          three: PASS
        },
        ['failed', 'harness-error', 'harness-error']
      ],
      // Under a step, which answers INTERRUPTED:
      [
        'one',
        {
          one: `async ctx => { globalThis.interrupted = true; ${tap} }`,
          two: PASS,
          three: PASS
        },
        ['failed', 'harness-error', 'harness-error']
      ],
      // After the last step of one that passed, as the next one finds:
      [
        'two',
        {
          one: 'async () => { globalThis.loseLaneLease() }',
          two: PASS,
          three: PASS
        },
        ['passed', 'harness-error', 'harness-error']
      ]
    ]
    for (const [during, scenarios, statuses] of cases) {
      const b = await bench({ scenarios })
      b.fake.devices.addPhone({ id: 'phone-3@lab', platform: 'ios' })
      ;(globalThis as any).interrupted = false
      ;(globalThis as any).loseLaneLease = () => {
        lose(b)
      }
      let renewals = 0
      b.fake.devices.fail = ({ path }) => {
        // The lane asks again through an outage, which says nothing of a lease:
        if (path.endsWith('/renew') && ++renewals <= 2)
          return { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'gone' }
        if (
          !path.endsWith('/tapOn') ||
          (globalThis as any).interrupted !== true
        )
          return undefined
        lose(b)
        return { status: 499, code: 'INTERRUPTED', message: 'cancelled' }
      }
      const renewing = new Set<number>()
      let timers = 0
      b.deps.timers = {
        setTimeout: () => {
          renewing.add(++timers)
          return timers
        },
        clearTimeout: timer => {
          renewing.delete(timer as number)
        }
      }
      const answer = await b.lane()
      const json = laneJson(answer)
      const reason = `${IOS} lost the lane's lease during ${SPEC}#${during}`
      assert.equal(answer.reason, reason)
      assert.equal(renewals, 3)
      assert.deepEqual(
        json.scenarios.map(row => row.status),
        statuses
      )
      assert.deepEqual(
        json.scenarios.filter(row => row.runDir == null).map(row => row.reason),
        json.scenarios
          .slice(during === 'one' ? 1 : 2)
          .map(() => `not run: ${reason}`)
      )
      // No other phone is leased, though one is free, and no world is
      // restored under the app left on the first:
      assert.equal(json.phone?.id, IOS)
      assert.equal(count(b.events, 'lease'), 1)
      assert.equal(count(b.events, 'restore hello'), 1)
      // Nor is that app's stack kept, whatever the scenario's status:
      assert.equal(json.stack?.kept, false)
      assert.equal(b.events.at(-1), `stack down ${STACK_ID}`)
      // Nor does the lane try to stop it, on a phone that is another's now:
      assert.ok(
        !b.deps.lines.some(line => line.startsWith('could not stop the app on'))
      )
      // The log says that the lease was lost, not that the phone was released:
      assert.ok(
        b.deps.lines.includes(
          `the lease lease-1@lab on ${IOS} had already ended`
        ),
        b.deps.lines.join('\n')
      )
      // The dead lease is renewed no more, and the other holder's stays:
      assert.equal(timers, 1)
      assert.equal(renewing.size, 0)
      assert.deepEqual([...b.fake.devices.leases.keys()], ['lease-9@lab'])
    }
  })

  it('rides out a Mason outage to put its phone back, and to stop the app of a stack it keeps', async () => {
    for (const [body, status, said] of [
      [
        `${STRAY}; await new Promise(resolve => setTimeout(resolve, 20))`,
        'harness-error',
        `${IOS}: back to the home screen`
      ],
      [
        "throw new Error('no such wallet')",
        'failed',
        `${IOS}: killApp co.edgesecure.app, left by the last scenario`
      ]
    ] as const) {
      const b = await bench({
        scenarios: {
          one: `async () => { globalThis.laneAway = true; ${body} }`
        }
      })
      standInProcess(b)
      ;(globalThis as any).laneAway = false
      // Mason goes away as the scenario ends, until the lane has waited:
      const now = b.deps.clock!
      let away: number | undefined
      b.fake.devices.fail = ({ path }) => {
        if (!path.endsWith('/attach') || (globalThis as any).laneAway !== true)
          return undefined
        away = away ?? now()
        return now() - away < 5000
          ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'gone' }
          : undefined
      }
      const answer = await b.lane()
      const lines = b.deps.lines.join('\n')
      assert.equal(answer.status, status, lines)
      assert.ok(b.deps.lines.includes(said), lines)
      assert.ok(now() - away! >= 5000, lines)
      assert.equal(laneJson(answer).stack?.kept, status === 'failed', lines)
      assert.equal(b.fake.devices.leases.size, 0)
    }
  })

  it('goes on when it cannot tell whether its lease has ended', async () => {
    const b = await bench({
      scenarios: { one: "async () => { throw new Error('x') }", two: PASS }
    })
    b.fake.devices.fail = ({ path }) =>
      path.endsWith('/renew')
        ? { status: 500, code: 'INTERNAL', message: 'broken' }
        : undefined
    assert.deepEqual(
      laneJson(await b.lane()).scenarios.map(row => row.status),
      ['failed', 'passed']
    )
  })

  it("releases its phone though the first scenario's watch has given up on Mason", async () => {
    const b = await bench({
      scenarios: {
        one: "async ctx => { await ctx.device('phone').hierarchy() }",
        two: PASS
      }
    })
    // One read rides out the whole limit, then Mason is back until the lane's
    // release, which meets an outage longer than the 30 s a watch that gave
    // up rides out:
    let releasing: number | undefined
    const now = b.deps.clock!
    b.fake.devices.fail = ({ method, path }) => {
      const away = { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'gone' }
      if (path.endsWith('/hierarchy')) return away
      if (method !== 'DELETE' || !path.startsWith('leases/')) return undefined
      releasing = releasing ?? now()
      return now() - releasing < 60_000 ? away : undefined
    }
    const answer = await b.lane()
    assert.deepEqual(
      laneJson(answer).scenarios.map(row => row.status),
      ['harness-error', 'passed'],
      b.deps.lines.join('\n')
    )
    assert.ok(now() - releasing! >= 60_000)
    assert.equal(b.fake.devices.leases.size, 0, b.deps.lines.join('\n'))
  })

  it("releases its own lost lease by label, and no other run's of the same lane", async () => {
    const b = await bench()
    const others = ['ios-app', 'android-app'].map((surface, index) => ({
      id: `lease-${index + 7}@lab`,
      device: ANDROID,
      holder: 'key:mine',
      label: `edge-e2e lane-things-${surface}-20261204-120000-zzzz`,
      ttlSec: 60,
      state: 'active' as const
    }))
    let label = ''
    const inner = b.fake.answer
    b.fake.answer = async request => {
      const answer = await inner(request)
      if (
        request.method !== 'POST' ||
        !request.url.pathname.endsWith('/leases')
      )
        return answer
      label = JSON.parse(request.body!.toString('utf8')).holder
      for (const lease of others) b.fake.devices.leases.set(lease.id, lease)
      // A person's lease that carries the lane's own label:
      b.fake.devices.leases.set('lease-6@lab', {
        ...others[0],
        id: 'lease-6@lab',
        holder: 'account:7',
        label
      })
      // The grant is made, but its answer never reaches the lane:
      return LOST_GRANT
    }
    // --run-dir names the directory, never the label:
    const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-lane-'))
    const answer = await b.lane({ runDir })
    assert.equal(answer.status, 'harness-error')
    assert.match(
      label,
      /^edge-e2e lane-things-ios-app-20261204-120000-[0-9a-f]{4}$/
    )
    assert.deepEqual([...b.fake.devices.leases.keys()].sort(), [
      'lease-6@lab',
      'lease-7@lab',
      'lease-8@lab'
    ])
    assert.equal(count(b.events, 'lease'), 1)
  })

  it('writes lane.json as it goes, with no status until it ends and no secret', async () => {
    remember('hunter2-hunter2')
    const seen: LaneResult[] = []
    const b = await bench({
      scenarios: {
        one: PASS,
        two: "async () => { throw new Error('saw hunter2-hunter2') }"
      }
    })
    const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-lane-'))
    const read = (): string => readFileSync(join(runDir, LANE_JSON), 'utf8')
    const { build } = b.deps
    b.deps.build = async (...args) => {
      seen.push(JSON.parse(read()))
      return await build(...args)
    }
    const control = b.deps.control(STACK)
    b.deps.control = () => ({
      ...control,
      restoreWorld: async world => {
        seen.push(JSON.parse(read()))
        return await control.restoreWorld(world)
      }
    })
    await b.lane({ runDir })
    assert.deepEqual(
      seen.map(json => [
        json.status,
        json.exitCode,
        json.stack?.id,
        json.scenarios.map(row => row.status)
      ]),
      [
        [undefined, undefined, undefined, [undefined, undefined]],
        [undefined, undefined, STACK_ID, [undefined, undefined]],
        [undefined, undefined, STACK_ID, ['passed', undefined]]
      ]
    )
    // From the first write, so a lane that dies at any time can be released:
    assert.ok(seen.every(json => json.label === seen[0].label))
    assert.match(seen[0].label, /^edge-e2e lane-things-ios-app-/)
    const text = read()
    assert.equal(JSON.parse(text).status, 'failed')
    assert.ok(!text.includes('hunter2'), text)
    assert.ok(!text.includes(STACK.control.token), text)
  })

  it('says a stack it could not take down, and marks it kept', async () => {
    const b = await bench()
    b.deps.stackDown = async () => {
      throw new Error('machine stuck')
    }
    const answer = await b.lane()
    assert.equal(answer.status, 'passed')
    assert.equal(laneJson(answer).stack?.kept, true)
    assert.ok(
      b.deps.lines.includes(`could not take down ${STACK_ID}: machine stuck`)
    )
  })

  it('is no success when lane.json cannot be written at its end', async () => {
    for (const [scenario, status] of [
      [PASS, 'harness-error'],
      ["async () => { throw new Error('no such row') }", 'failed']
    ] as const) {
      const b = await bench({ scenarios: { one: scenario } })
      const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-lane-'))
      // The phone goes back after the scenario's own write, before the last:
      const { answer: inner } = b.fake
      b.fake.answer = async request => {
        const { method, url } = request
        if (method === 'DELETE' && url.pathname.includes('/leases/'))
          chmodSync(runDir, 0o500)
        return await inner(request)
      }
      const answer = await b.lane({ runDir })
      chmodSync(runDir, 0o700)
      assert.equal(answer.status, status)
      assert.equal(answer.exitCode, EXIT_CODES[status])
      const why = `could not write ${join(runDir, LANE_JSON)}: `
      assert.ok((answer.reason ?? '').startsWith(why), answer.reason)
      assert.ok(b.deps.lines.some(line => line.startsWith(why)))
      const json = laneJson(answer)
      assert.equal(json.status, undefined)
      // The scenario's own write went through:
      assert.notEqual(json.scenarios[0].status, undefined)
    }
  })

  it('answers a harness error when its directory cannot be made', async () => {
    const b = await bench()
    const runDir = join(b.checkout, 'package.json', 'lane')
    const answer = await b.lane({ runDir })
    assert.equal(answer.status, 'harness-error')
    assert.deepEqual(b.events, [])
    assert.ok(b.deps.lines.some(line => line.startsWith('could not write ')))
  })
})

/** What a fake lane process leaves: its lane.json's fields, or none of it. */
interface LaneEnd {
  status?: RunStatus
  kept?: boolean
  /** Writes no lane.json at all. */
  silent?: boolean
  /** Writes this instead. */
  text?: string
  /** Its phone's lease label. */
  label?: string
  /** It died, or was refused, before it had a stack. */
  stackless?: boolean
  /** The class of the phone it had. */
  phone?: string
}

interface LanesBench {
  fake: ReturnType<typeof fakeMason>
  lines: string[]
  /** `image`, `start <lane>`, `end <lane>` and `down <stack>`, in order. */
  events: string[]
  /** The most lanes that ran at once, in all and by class. */
  most: Record<string, number>
  args: string[][]
  dirs: Record<string, string>
  checkout: string
  deps: LanesDeps
  lanes: (options?: Partial<LanesOptions>) => Promise<LanesAnswer>
  json: (lane: string) => LaneResult
}

/**
 * Lanes `names`, of one scenario each on an injected process. A lane whose
 * name starts with `plus` needs an ios-phone-plus.
 */
async function lanesBench(
  names: string[],
  ends: (lane: string) => LaneEnd = () => ({ status: 'passed' })
): Promise<LanesBench> {
  const id = (name: string): string => `cat/${name}`
  const b = await bench({
    specs: Object.fromEntries(
      names.map(name => [
        id(name),
        name.startsWith('plus')
          ? specOf(id(name), { one: PASS }).replace(
              "phone('ios-phone')",
              "phone('ios-phone-plus')"
            )
          : specOf(id(name), { one: PASS })
      ])
    )
  })
  writeFileSync(
    join(b.checkout, 'e2e', 'lanes.json'),
    JSON.stringify({
      lanes: names.map((name, index) => ({
        ...LANE,
        id: `LANE${index + 1}`,
        name,
        ...(name.startsWith('plus') ? { iosClass: 'ios-phone-plus' } : {}),
        scenarios: [`${id(name)}#one`]
      }))
    })
  )
  const events: string[] = []
  const most: Record<string, number> = {}
  const now: Record<string, number> = {}
  const args: string[][] = []
  const dirs: Record<string, string> = {}
  const count = (key: string, by: number): void => {
    now[key] = (now[key] ?? 0) + by
    most[key] = Math.max(most[key] ?? 0, now[key])
  }
  const deps: LanesDeps = {
    ...b.deps,
    stackDown: async stack => {
      events.push(`down ${stack}`)
    },
    stackImage: async () => {
      // A moment, so a lane started beside it would be seen:
      await new Promise(resolve => setTimeout(resolve, 5))
      events.push('image')
    },
    laneProcess: async (given, line) => {
      args.push(given)
      const lane = given[2]
      const laneDir = given[given.indexOf('--run-dir') + 1]
      dirs[lane] = laneDir
      const cls = lane.startsWith('plus') ? 'plus' : 'phone'
      events.push(`start ${lane}`)
      count('all', 1)
      count(cls, 1)
      line('hello')
      await new Promise(resolve => setTimeout(resolve, 5))
      const {
        status,
        kept = false,
        silent,
        text,
        label,
        stackless,
        phone
      } = ends(lane)
      if (silent !== true) {
        mkdirSync(laneDir, { recursive: true })
        writeFileSync(
          join(laneDir, LANE_JSON),
          text ??
            JSON.stringify({
              lane,
              label,
              status,
              phone:
                phone == null ? undefined : { id: 'phone-1@lab', class: phone },
              stack:
                stackless === true
                  ? undefined
                  : {
                      id: `stack-${lane}`,
                      name: 'p01',
                      kept,
                      expiresAt: EXPIRES
                    },
              minutes: 3.5,
              scenarios: []
            })
        )
      }
      events.push(`end ${lane}`)
      count('all', -1)
      count(cls, -1)
      return status == null ? 9 : EXIT_CODES[status]
    }
  }
  return {
    fake: b.fake,
    lines: b.deps.lines,
    events,
    most,
    args,
    dirs,
    checkout: b.checkout,
    deps,
    lanes: async (options = {}) =>
      await runLanes(deps, {
        lanes: names,
        surface: 'ios-app',
        checkout: b.checkout,
        ...options
      }),
    json: lane => JSON.parse(readFileSync(join(dirs[lane], LANE_JSON), 'utf8'))
  }
}

const starts = (b: LanesBench): string[] =>
  b.events.filter(event => event.startsWith('start')).map(e => e.slice(6))

describe('a lane that takes funds', () => {
  const FUND = `await ctx.accounts.freshAccount(); await ctx.accounts.fund('litecoin', '100000')`
  const SCENARIO = `async ctx => { ${FUND} }`

  const fundedLane = async (
    scenarios: Record<string, string>
  ): Promise<{
    b: Bench
    funds: ReturnType<typeof fundedBench>
    signals: ReturnType<typeof fakeSignals>
    run: (more?: object) => Promise<LaneAnswer>
  }> => {
    const b = await bench({
      ...{ scenarios, extra: 'cli: true, funds: true,' },
      lane: { funds: true }
    })
    const funds = fundedBench()
    giveFunds(b.deps, funds)
    const signals = fakeSignals()
    b.deps.signals = signals
    const run = async (more: object = {}): Promise<LaneAnswer> =>
      await drive(
        funds,
        runLane(b.deps, {
          ...{ lane: 'things', surface: 'ios-app', checkout: b.checkout },
          ...more
        })
      )
    return { b, funds, signals, run }
  }
  const FOUR = { a: SCENARIO, b: SCENARIO, c: SCENARIO, d: SCENARIO }

  it('brings its folders home in one round, once lane.json is final and nothing is held', async () => {
    const { b, funds, signals, run } = await fundedLane(FOUR)
    let seen: LaneResult | undefined
    let files = 0
    const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-funded-lane-'))
    funds.pool.onRecover = async () => {
      if (seen == null) files = funds.objects().length
      seen ??= JSON.parse(readFileSync(join(runDir, LANE_JSON), 'utf8'))
      assert.equal(b.fake.devices.leases.size, 0)
      assert.equal(count(b.events, `stack down ${STACK_ID}`), 1)
      assert.ok([...signals.handlers.values()].every(({ size }) => size === 0))
      assert.ok(b.deps.lines.some(line => /scanned .* 0 hits/.test(line)))
      assert.ok(b.deps.lines.some(line => /^lane .*: passed$/.test(line)))
      return undefined
    }
    funds.pool.otherwise = {
      outcome: 'recovered',
      sent: [
        {
          ...{ currency: 'litecoin', nativeAmount: '99990', txid: 'home1' },
          ...{ feeNative: '10', feeUsd: 0.5 }
        }
      ]
    }
    const answer = await run({ runDir })
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    assert.equal(seen?.status, 'passed')
    // As many keys, each asked for once, as there are wallets:
    assert.equal(files, 8)
    assert.equal(funds.pool.recovers.length, 4)
    assert.ok(funds.pool.recovers.every(({ keys }) => keys.length === 1))
    assert.equal(
      funds.objects().filter(name => name.startsWith('open')).length,
      0
    )
    const { scenarios } = laneJson(answer)
    assert.equal(new Set(scenarios.map(row => row.fundsFolder)).size, 4)
    for (const { runDir = '' } of scenarios) {
      const { costUsd } = JSON.parse(
        readFileSync(join(runDir, 'result.json'), 'utf8')
      )
      assert.equal(costUsd, 0.51)
    }
    // One client, asked for its budget once:
    assert.equal(count(b.events, 'funds'), 1)
    checkNoKeys(funds)
  })

  it('starts a scenario before the last one gave its lease back', async () => {
    const LEASE = `async ctx => { await ctx.accounts.freshAccount(); await ctx.accounts.lease('litecoin') }`
    const { funds, run } = await fundedLane({ a: LEASE, b: LEASE })
    funds.answers.release = async () => {
      assert.equal(funds.asked.leases.length, 2)
      return []
    }
    const answer = await run()
    assert.equal(answer.status, 'passed')
    assert.deepEqual(funds.asked.begun, ['lease-1', 'lease-2'])
    assert.equal(funds.asked.released.length, 2)
  })

  it('runs once a UTC day on a surface, before any build, but for a release candidate', async () => {
    const { b, funds, run } = await fundedLane({ a: SCENARIO })
    funds.ranToday.push({ lane: 'things', surface: 'ios-app' })
    const answer = await run()
    assert.equal(answer.status, 'blocked')
    assert.match(answer.reason ?? '', /^things already ran on ios-app today/)
    assert.match(answer.reason ?? '', /--release-candidate runs it all the/)
    assert.equal(count(b.events, 'build'), 0)
    assert.equal((await run({ surface: 'android-app' })).status, 'passed')
    assert.equal((await run({ releaseCandidate: true })).status, 'passed')
  })

  it('leaves a final lane.json and folders that a sweep finishes, when it dies on the way home', async () => {
    const { funds, run } = await fundedLane({ a: SCENARIO, b: SCENARIO })
    funds.pool.onRecover = async () => {
      funds.dieAfter(0)
      throw new Error('The process died')
    }
    const answer = await run()
    assert.equal(funds.revive(), true)
    const { status, scenarios } = laneJson(answer)
    assert.equal(status, 'passed')
    funds.pool.onRecover = undefined
    funds.pool.otherwise = { outcome: 'recovered' }
    const folders = await Promise.all(
      scenarios.map(async row => await funds.load(row.fundsFolder ?? ''))
    )
    const settled = await funds.clock.run(
      settleFolders(funds.deps, folders, {
        ...{ keepKeys: false, patienceMs: 60_000, repeats: true, isSweep: true }
      })
    )
    assert.deepEqual(
      settled.map(({ state }) => state),
      ['swept', 'swept']
    )
  })

  it('leaves its folders to its caller with leaveFunds', async () => {
    const { funds, run } = await fundedLane({ a: SCENARIO })
    const answer = await run({ leaveFunds: true })
    assert.equal(answer.status, 'passed')
    assert.equal(funds.pool.recovers.length, 0)
    const [row] = laneJson(answer).scenarios
    assert.equal(funds.keysOf(row.fundsFolder ?? '').length, 1)
  })

  it('is a harness error when a key is in a file after the way home', async () => {
    const { funds, run } = await fundedLane({ a: SCENARIO })
    const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-funded-lane-'))
    funds.pool.onRecover = async ({ keys }) => {
      const text = JSON.stringify(keys[0].privateKeys)
      writeFileSync(join(runDir, 'late.txt'), text)
      return undefined
    }
    const answer = await run({ runDir })
    assert.equal(answer.exitCode, 3)
    const { status, exitCode, reason } = laneJson(answer)
    assert.deepEqual([status, exitCode], ['harness-error', 3])
    assert.match(reason ?? '', /a one-run key is in late\.txt/)
  })

  it('says once that a key had leaked before the way home as well', async () => {
    const { funds, run } = await fundedLane({
      a: `async ctx => { ${FUND}; globalThis.edgeE2eLeak() }`
    })
    const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-funded-lane-'))
    ;(globalThis as any).edgeE2eLeak = () => {
      const [{ keys }] = funds.peers.at(-1)!.wallets.values()
      writeFileSync(join(runDir, 'early.txt'), JSON.stringify(keys))
    }
    const answer = await run({ runDir })
    assert.equal(answer.status, 'harness-error')
    assert.equal(answer.reason?.match(/a one-run key is in/g)?.length, 1)
  })

  it('contains a stray error until the way home is over', async () => {
    const { b, funds, run } = await fundedLane({ a: SCENARIO })
    const events = new EventEmitter()
    b.deps.containment = new Containment({ proc: events as any })
    const heard: number[] = []
    funds.pool.onRecover = async () => {
      heard.push(events.listenerCount('unhandledRejection'))
      return undefined
    }
    assert.equal((await run()).status, 'passed')
    assert.deepEqual(heard, [1])
    assert.equal(events.listenerCount('unhandledRejection'), 0)
  })

  it('begins the return of its leases after a signal in a scenario', async () => {
    const { funds, signals, run } = await fundedLane({
      a: `async ctx => {
        await ctx.accounts.freshAccount()
        await ctx.accounts.lease('litecoin')
        globalThis.edgeE2eSignals.send('SIGINT')
      }`
    })
    ;(globalThis as any).edgeE2eSignals = signals
    let atExit: string[] = []
    const seen = signals.exited.then(() => {
      atExit = [...funds.asked.begun]
    })
    await run()
    await seen
    assert.deepEqual(atExit, ['lease-1'])
    assert.deepEqual(funds.asked.begun, ['lease-1'])
  })

  it('waits after a signal for a key on its way into the escrow', async () => {
    const { funds, signals, run } = await fundedLane({ a: SCENARIO })
    const { fund } = funds.client
    funds.client.fund = async (ask, goOn) => {
      const paid = await fund(ask, goOn)
      const peer = funds.peers.at(-1)
      peer?.receive(peer.addWallet('wallet:dogecoin'), 'dogecoin', '5', 'in1')
      return paid
    }
    const { putObject } = funds.s3
    funds.s3.putObject = async (...args) => {
      if (args[2].includes('/dogecoin/')) {
        signals.send('SIGINT')
        // In steps, so that the rest of the clean-up would be over first:
        for (let i = 0; i < 9000; ++i) await funds.deps.sleep(1)
      }
      await putObject(...args)
    }
    let atExit: string[] = []
    const seen = signals.exited.then(() => {
      atExit = funds.objects().filter(name => name.includes('/dogecoin/'))
    })
    await run()
    await seen
    assert.equal(atExit.length, 1)
  })

  it('has nothing paid or lent any more after a signal in a scenario', async () => {
    for (const isLease of [true, false]) {
      const { funds, signals, run } = await fundedLane({
        a: `async ctx => {
          const { accounts } = ctx
          await accounts.freshAccount()
          await accounts.lease('litecoin')
          await accounts.${
            isLease ? "lease('litecoin')" : "fund('litecoin', '100000')"
          }.catch(() => {})
          await accounts.fund('litecoin', '200000')
        }`
      })
      // The signal comes while the pool works on the second call:
      let calls = 0
      const late = async (): Promise<void> => {
        if (++calls !== (isLease ? 2 : 1)) return
        signals.send('SIGINT')
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      const { lease, fund } = funds.client
      if (isLease) {
        funds.client.lease = async ask => {
          await late()
          return await lease(ask)
        }
      } else {
        funds.client.fund = async ask => {
          await late()
          return await fund(ask)
        }
      }
      // Meanwhile the lane's clean-up waits for the first wallet's return:
      funds.answers.beginRelease = async leaseId => {
        if (leaseId !== 'lease-1') return
        await new Promise(resolve => setTimeout(resolve, 1000))
      }
      let atExit: unknown
      const { exit } = signals
      signals.exit = code => {
        const [name] = funds.objects()
        const { leases, funds: paid } = funds.runOf(name.split('/')[1])
        atExit = {
          begun: [...funds.asked.begun].sort(),
          leases: leases.map(({ leaseId }) => leaseId),
          asked: funds.asked.funds.map(({ nativeAmount }) => nativeAmount),
          paid: paid.map(({ state }) => state)
        }
        exit(code)
      }
      await run()
      await signals.exited
      assert.deepEqual(
        atExit,
        isLease
          ? {
              begun: ['lease-1', 'lease-2'],
              leases: ['lease-1', 'lease-2'],
              asked: [],
              paid: []
            }
          : {
              begun: ['lease-1'],
              leases: ['lease-1'],
              asked: ['100000'],
              paid: ['paid']
            }
      )
    }
  })

  /** Lanes that have ended, each with folders of its own. */
  const fundedLanes = async (
    names: string[],
    each: number,
    dead: string[] = [],
    failed: string[] = []
  ): Promise<{
    b: LanesBench
    funds: ReturnType<typeof fundedBench>
    folders: string[]
    run: (options?: Partial<LanesOptions>) => Promise<LanesAnswer>
  }> => {
    const endOf = (lane: string): RunStatus | undefined =>
      dead.includes(lane)
        ? undefined
        : failed.includes(lane)
        ? 'failed'
        : 'passed'
    const b = await lanesBench([...names, 'plain'], lane => ({
      status: endOf(lane),
      text: texts.get(lane)
    }))
    const funds = fundedBench()
    const texts = new Map<string, string>()
    const folders: string[] = []
    const { deps } = b
    for (const lane of names) {
      const scenarios: LaneResult['scenarios'] = []
      for (let i = 0; i < each; ++i) {
        const { name } = await funds.makeFolder({ lane })
        const runDir = mkdtempSync(join(tmpdir(), 'edge-e2e-lanes-run-'))
        writeFileSync(join(runDir, 'result.json'), '{"costUsd":1}')
        scenarios.push({ id: `x#${i}`, minutes: 1, runDir, fundsFolder: name })
        folders.push(name)
      }
      const status = endOf(lane)
      texts.set(lane, JSON.stringify({ lane, status, scenarios }))
    }
    const specOfLane = (name: string): string => `cat/${name}`
    const path = join(b.checkout, 'e2e', 'lanes.json')
    const { lanes } = JSON.parse(readFileSync(path, 'utf8'))
    for (const lane of lanes) {
      if (lane.name === 'plain') continue
      lane.funds = true
      writeFileSync(
        join(b.checkout, 'e2e', 'tests', `${specOfLane(lane.name)}.e2e.ts`),
        specOf(specOfLane(lane.name), { one: PASS }, 'cli: true, funds: true,')
      )
    }
    writeFileSync(path, JSON.stringify({ lanes }))
    deps.now = funds.clock.now
    deps.sleep = funds.deps.sleep
    deps.funds = async () => ({ pool: funds.client, escrow: funds.escrow })
    return {
      ...{ b, funds, folders },
      run: async options => await drive(funds, b.lanes(options))
    }
  }

  it('lanes run brings all folders home at its end, at most four at a time', async () => {
    const { b, funds, folders, run } = await fundedLanes(['one', 'two'], 8)
    funds.pool.onRecover = async () => {
      assert.ok(b.events.includes('end plain'))
      assert.ok(b.lines.includes('lanes: passed'))
      return undefined
    }
    funds.pool.minutes = 5
    const answer = await run({ parallel: 1, releaseCandidate: true })
    assert.equal(answer.status, 'passed', b.lines.join('\n'))
    assert.equal(folders.length, 16)
    assert.equal(funds.pool.most.recover, 4)
    assert.equal(
      funds.objects().filter(name => name.startsWith('open')).length,
      0
    )
    for (const args of b.args) {
      const isPlain = args[2] === 'plain'
      assert.equal(args.includes('--leave-funds'), !isPlain)
      assert.equal(args.includes('--release-candidate'), !isPlain)
    }
  })

  it('listens for no signal on the way home, and an interrupted lanes run has none', async () => {
    const { b, funds, folders, run } = await fundedLanes(['one'], 1)
    const interrupts = new EventEmitter()
    b.deps.interrupts = interrupts
    funds.pool.onRecover = async () => {
      assert.equal(interrupts.listenerCount('SIGINT'), 0)
      assert.equal(b.json('one').status, 'passed')
      return undefined
    }
    assert.equal((await run()).status, 'passed')
    assert.equal(funds.pool.recovers.length, 1)

    const other = await fundedLanes(['one'], 1)
    const signals = new EventEmitter()
    const { laneProcess } = other.b.deps
    Object.assign(other.b.deps, {
      interrupts: signals,
      laneProcess: async (...args: Parameters<typeof laneProcess>) => {
        const code = await laneProcess(...args)
        signals.emit('SIGINT')
        return code
      }
    })
    await other.run()
    assert.equal(other.funds.pool.recovers.length, 0)
    assert.equal(other.funds.keysOf(other.folders[0]).length, 1)
    assert.equal(folders.length, 1)
  })

  it('leaves the folders of a lane that died, and of all when the pool cannot be opened', async () => {
    const { funds, folders, run } = await fundedLanes(['one', 'two'], 1, [
      'two'
    ])
    assert.equal((await run()).status, 'harness-error')
    assert.deepEqual(
      funds.pool.recovers.map(({ folder }) => folder),
      [folders[0]]
    )
    const other = await fundedLanes(['one'], 1)
    other.b.deps.funds = async () => {
      throw new Blocked('no such secret')
    }
    assert.equal((await other.run()).status, 'passed')
    assert.ok(
      other.b.lines.includes(`funds: ${other.folders[0]}: stays under open/`)
    )
  })

  it('lanes run is a harness error when a key is in a lane after the way home', async () => {
    const { b, funds, run } = await fundedLanes(['one'], 1)
    funds.pool.onRecover = async ({ keys }) => {
      const text = JSON.stringify(keys[0].privateKeys)
      writeFileSync(join(b.dirs.one, 'late.txt'), text)
      return undefined
    }
    const answer = await run()
    assert.equal(answer.exitCode, 3)
    assert.equal(b.json('one').status, 'harness-error')
    assert.match(b.json('one').reason ?? '', /late\.txt/)
  })

  it('lanes run searches every lane also when a file of one cannot be written', async () => {
    const { b, funds, folders, run } = await fundedLanes(['one', 'two'], 1)
    funds.pool.onRecover = async ({ folder, keys }) => {
      if (folder !== folders[1]) return undefined
      const [{ runDir = '' }] = b.json('one').scenarios
      mkdirSync(join(runDir, 'result.json.part'))
      mkdirSync(join(b.dirs.two, 'lane.json.part'))
      const text = JSON.stringify(keys[0].privateKeys)
      writeFileSync(join(b.dirs.two, 'late.txt'), text)
      return undefined
    }
    const answer = await run()
    assert.equal(answer.exitCode, 3)
    assert.equal(b.json('one').status, 'passed')
    for (const line of [
      /^could not add the way home's cost: /,
      /^two: harness-error: .*late\.txt/,
      /^could not write lane\.json: /
    ]) {
      assert.ok(
        b.lines.some(text => line.test(text)),
        `${String(line)}\n${b.lines.join('\n')}`
      )
    }
  })

  it('lanes run is a harness error when leases were not asked back', async () => {
    const { b, funds, folders, run } = await fundedLanes(['one', 'two'], 1)
    // The limit of the way home goes by the bench's clock, too:
    Object.assign(b.deps, { after: funds.clock.after.bind(funds.clock) })
    funds.answers.release = async () => {
      await funds.deps.sleep(40 * 60_000)
      return []
    }
    // The first folder's have all 52 places, and the other's get none:
    for (const [i, name] of folders.entries()) {
      const folder = await funds.load(name)
      await folder.note(run => {
        for (let n = 0; n < (i === 0 ? 52 : 3); ++n) {
          run.leases.push({ leaseId: `lease-${i}-${n}`, chain: 'litecoin' })
        }
      })
    }
    const answer = await run()
    assert.equal(answer.exitCode, 3)
    assert.equal(funds.asked.released.length, 52)
    const late = ['one', 'two'].filter(
      lane => b.json(lane).status === 'harness-error'
    )
    assert.equal(late.length, 1)
    assert.match(
      b.json(late[0]).reason ?? '',
      /^3 of 55 leases were not asked back: a command asks for 52 at once/
    )
  })

  it('leaves a lane that failed as it was when its leases got no turn', async () => {
    const { b, funds, folders, run } = await fundedLanes(
      ...[['one'], 1, [], ['one']]
    )
    Object.assign(b.deps, { after: funds.clock.after.bind(funds.clock) })
    funds.answers.release = async () => {
      await funds.deps.sleep(40 * 60_000)
      return []
    }
    const folder = await funds.load(folders[0])
    await folder.note(run => {
      for (let n = 0; n < 53; ++n) {
        run.leases.push({ leaseId: `lease-${n}`, chain: 'litecoin' })
      }
    })
    assert.equal((await run()).status, 'failed')
    assert.equal(b.json('one').status, 'failed')
    assert.ok(b.lines.some(line => line.includes('1 of 53 leases were not')))
  })
})

describe('a lane on a secret world', () => {
  const WORLD = 'secret-lane'
  /** A scenario that signs in to an account, and then does `then`. */
  const as = (role: string, then = ''): string =>
    `async ctx => { ctx.account('${role}'); ${then} }`
  const FAIL = "throw new Error('no such wallet')"
  const DOWN = new NonceUnread('no RPC server of ethereum could be read')
  const CAPTURED = '2026-12-01T10:00:00.000Z'

  const OTHER = 'secret-other'

  interface SecretBench extends Bench {
    cli: ReturnType<typeof fakeHistoryCli>
    files: ReturnType<typeof secretFiles>
    /** Each world restored, with the files sent. */
    sent: unknown[][]
    /** When each count was read, by the lane's clock. */
    rpcAt: number[]
  }
  /** Another world's files, whose accounts are other accounts whatever their roles. */
  const otherFiles = (
    world: string,
    roles: Record<string, string[]>
  ): WorldFiles => {
    const files = secretFiles(world, roles)
    for (const account of files.accounts.accounts) {
      account.username = `${account.username} of ${world}`
      for (const wallet of account.wallets) {
        wallet.id = `${wallet.id}-${world}`
        const address = wallet.receiveAddress ?? ''
        wallet.receiveAddress = address.startsWith('0x')
          ? `0xab${address.slice(4)}`
          : `${address}2`
      }
    }
    return files
  }
  const secretBench = async (
    options: {
      scenarios?: Record<string, string>
      roles?: Record<string, string[]>
      histories?: Record<string, FakeHistory>
      /**
       * Role, or `<world>/<role>`, → how many its EVM wallet has sent, or why
       * nobody can say.
       */
      sent?: Record<string, number | Error>
      extra?: string
      /** More worlds that every scenario has, by their roles. */
      worlds?: Record<string, Record<string, string[]>>
      /** Specs of their own, each `[id, scenarios, fixtures]`, in the lane's order. */
      specs?: Array<[string, Record<string, string>, string[]]>
    } = {}
  ): Promise<SecretBench> => {
    const extraOf = (fixtures: string[]): string =>
      `world: 'secret', fixtures: ${JSON.stringify(fixtures)}, cli: true, ${
        options.extra ?? ''
      }`
    const fixtures = [WORLD, ...Object.keys(options.worlds ?? {})]
    const b = await bench(
      options.specs == null
        ? {
            scenarios: options.scenarios ?? {
              one: as('user'),
              two: as('user')
            },
            lane: { world: 'secret' },
            extra: extraOf(fixtures)
          }
        : {
            specs: Object.fromEntries(
              options.specs.map(([id, scenarios, worlds]) => [
                id,
                specOf(id, scenarios, extraOf(worlds))
              ])
            ),
            lane: {
              world: 'secret',
              scenarios: options.specs.flatMap(([id, scenarios]) =>
                Object.keys(scenarios).map(name => `${id}#${name}`)
              )
            }
          }
    )
    // Captured before the lane's clock starts:
    const files = secretFiles(WORLD, options.roles)
    const all = [
      files,
      ...Object.entries(options.worlds ?? {}).map(([world, roles]) =>
        otherFiles(world, roles)
      )
    ]
    for (const one of all) {
      one.accounts.capturedAt = CAPTURED
      writeSecretWorld(b.checkout, one, { capturedAt: CAPTURED })
    }
    const { deps, events } = b
    const cli = fakeHistoryCli(
      files,
      options.histories ?? {},
      deps.clock!,
      async command => {
        events.push(`cli ${command}`)
      }
    )
    const sent = recordRestores(deps, STACK)
    deps.edgeCli = async () => cli.cli
    deps.secretWorld = async (_checkout, world) => {
      events.push(`fetch ${world}`)
      const found = all.find(one => one.accounts.world === world)!
      remember(
        found.accounts.accounts.flatMap(({ username, password }) => [
          username,
          password
        ])
      )
      return found
    }
    const rpcAt: number[] = []
    deps.nonces = () => ({
      nonce: async (_pluginId, address) => {
        events.push('rpc')
        rpcAt.push(deps.clock!())
        const [world, role] = all.flatMap(({ accounts }) =>
          accounts.accounts
            .filter(({ wallets }) =>
              wallets.some(wallet => wallet.receiveAddress === address)
            )
            .map(({ role }) => [accounts.world, role])
        )[0]
        const count =
          options.sent?.[`${world}/${role}`] ?? options.sent?.[role] ?? 0
        if (count instanceof Error) throw count
        return NONCE + count
      }
    })
    return { ...b, cli, files, sent, rpcAt }
  }
  /** The check's own CLI session, which writes down no answer. */
  const checks = (b: SecretBench): number =>
    b.cli.opened.filter(({ answers }) => answers === false).length
  const answersOf = (json: LaneResult): string[] =>
    (json.unspent ?? []).map(
      ({ role, type, answer, sent }) =>
        `${role} ${type.replace('wallet:', '')} ${answer}${
          sent == null ? '' : ` ${sent}`
        }`
    )
  const resultOf = (json: LaneResult, index: number): any =>
    JSON.parse(
      readFileSync(join(json.scenarios[index].runDir!, 'result.json'), 'utf8')
    )

  it('fetches it once, restores it from memory, and checks it with the app stopped, the phone gone and the stack up', async () => {
    const b = await secretBench()
    let killedAt = 0
    b.fake.devices.fail = ({ path }) => {
      if (path.endsWith('/killApp')) killedAt = b.deps.clock!()
      return undefined
    }
    const answer = await b.lane()
    // A minute after the app last stopped, so a send of its has been mined:
    assert.equal(b.rpcAt.length, 1)
    assert.ok(
      b.rpcAt[0] - killedAt >= EVM_SETTLE_MS,
      String(b.rpcAt[0] - killedAt)
    )
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    assert.equal(b.events[0], `fetch ${WORLD}`)
    assert.equal(count(b.events, `fetch ${WORLD}`), 1)
    // Once for each scenario, and once more for the check:
    assert.equal(count(b.events, `restore ${WORLD}`), 3)
    const end = b.events.slice(b.events.lastIndexOf('link'))
    assert.deepEqual(
      end.filter(event => event !== 'rpc'),
      [
        'link',
        'kill',
        'kill',
        'clear',
        'release',
        `restore ${WORLD}`,
        'cli login-with-password',
        'cli currency-wallets',
        'cli get-transactions',
        'cli logout',
        `stack down ${STACK_ID}`
      ]
    )
    assert.equal(count(end, 'rpc'), 1)
    assert.ok(end.indexOf('rpc') > end.indexOf('release'))
    assert.equal(checks(b), 1)
    const json = laneJson(answer)
    assert.deepEqual(answersOf(json), [
      'user bitcoin unspent',
      'user ethereum unspent'
    ])
    assert.equal(
      b.cli.opened.at(-1)?.runDir,
      join(answer.laneDir, `unspent-${WORLD}`)
    )
    // No credential, address or count is in a file of the lane or a request:
    const texts = [
      JSON.stringify(b.sent),
      b.deps.lines.join('\n'),
      ...textsUnder(answer.laneDir)
    ]
    assert.ok(b.sent.every(([, files]) => files != null))
    for (const secret of privateTexts(b.files))
      for (const text of texts) assert.ok(!text.includes(secret), text)
  })

  it('makes a harness error of each scenario of an account that spent, whatever it was, and of no other', async () => {
    const b = await secretBench({
      roles: {
        coin: ['bitcoin'],
        token: ['bitcoin'],
        evm: ['ethereum'],
        incoming: ['bitcoin'],
        before: ['bitcoin', 'ethereum']
      },
      scenarios: {
        coin: as('coin', FAIL),
        token: as('token'),
        evm: as('evm'),
        incoming: as('incoming'),
        before: as('before'),
        none: "async () => 'passed'"
      },
      histories: {
        coin: SPENT,
        token: {
          enabledTokenIds: ['tok'],
          transactions: [{ txid: 'b', isSend: true, tokenId: 'tok' }]
        },
        incoming: { transactions: [{ txid: 'c', isSend: false }] },
        before: {
          transactions: [
            { txid: 'd', isSend: true, date: '2026-12-01T07:00:00.000Z' }
          ]
        }
      },
      sent: { evm: 3 }
    })
    const answer = await b.lane()
    assert.equal(answer.status, 'harness-error')
    assert.equal(answer.exitCode, 3)
    const json = laneJson(answer)
    assert.equal(json.status, 'harness-error')
    assert.match(String(json.reason), /^world .*spent, 1 .*; .*spent, 3 /)
    const line = (role: string, type: string, sent: number): string =>
      `world ${WORLD}: ${role}'s ${role} ${type} (wallet:${type}): spent, ${sent} transaction(s) sent since the capture`
    const spends = [
      line('coin', 'bitcoin', 1),
      line('token', 'bitcoin', 1),
      line('evm', 'ethereum', 3)
    ]
    assert.deepEqual(
      json.scenarios.map(row => [row.status, row.reason]),
      [
        ['harness-error', `${spends[0]} (was failed: no such wallet)`],
        ['harness-error', `${spends[1]} (was passed)`],
        ['harness-error', `${spends[2]} (was passed)`],
        ['passed', undefined],
        ['passed', undefined],
        ['passed', undefined]
      ]
    )
    // Each scenario's own record says the same, and keeps the rest:
    for (const [index, row] of json.scenarios.entries()) {
      const own = resultOf(json, index)
      assert.deepEqual([own.status, own.reason], [row.status, row.reason])
      assert.equal(own.runner.devices.phone.id, IOS)
    }
    for (const spend of spends) assert.ok(b.deps.lines.includes(spend), spend)
    // The one that had failed keeps no stack: it is no longer the app's failure.
    assert.equal(json.stack?.kept, false)
    assert.equal(b.events.at(-1), `stack down ${STACK_ID}`)
  })

  it('names the wallet that was spent from beside a key that may still show', async () => {
    const b = await secretBench({
      roles: { user: ['ethereum'] },
      scenarios: {
        one: "async () => { globalThis.edgeE2eEvents.push('key shows'); return 'passed' }"
      },
      sent: { user: 1 },
      extra: 'showsKeys: true,'
    })
    Object.assign(globalThis, { edgeE2eEvents: b.events })
    // Both tries to put the key away fail, and the stop before the check works:
    let kills = 0
    b.fake.devices.fail = ({ path }) =>
      path.endsWith('/killApp') &&
      b.events.includes('key shows') &&
      ++kills <= 2
        ? { status: 500, code: 'DEVICE_ERROR', message: 'gone' }
        : undefined
    const { reason = '', status } = laneJson(await b.lane())
    assert.equal(status, 'harness-error')
    assert.match(
      reason,
      /^\S+ may still show a key or a seed; world .*: spent, 1 /
    )
  })

  it('makes a harness error of a lane whose world was spent from or left unread by an account no scenario asked for', async () => {
    const cases: Array<{
      name: string
      scenarios?: Record<string, string>
      history?: FakeHistory
      sent?: number | Error
      /** The other account's answers. */
      answers: string[]
      statuses: RunStatus[]
      lane: RunStatus
      exitCode: number
    }> = [
      {
        name: 'spent, by its count',
        sent: 1,
        answers: ['bitcoin unspent', 'ethereum spent 1'],
        statuses: ['passed', 'passed'],
        lane: 'harness-error',
        exitCode: 3
      },
      {
        name: 'spent, by its history, and no scenario asked for any account',
        scenarios: { one: "async () => 'passed'" },
        history: SPENT,
        answers: ['bitcoin spent 1', 'ethereum unspent'],
        statuses: ['passed'],
        lane: 'harness-error',
        exitCode: 3
      },
      {
        name: 'unread',
        history: NEVER_SYNCS,
        answers: ['bitcoin unread', 'ethereum unspent'],
        statuses: ['passed', 'passed'],
        lane: 'harness-error',
        exitCode: 3
      },
      {
        name: 'could not check',
        sent: DOWN,
        answers: ['bitcoin unspent', 'ethereum could not check'],
        statuses: ['passed', 'passed'],
        lane: 'passed',
        exitCode: 0
      },
      {
        name: 'spent, beside a scenario that failed',
        scenarios: { one: as('quiet', FAIL), none: "async () => 'passed'" },
        sent: 1,
        answers: ['bitcoin unspent', 'ethereum spent 1'],
        statuses: ['failed', 'passed'],
        lane: 'failed',
        exitCode: 1
      }
    ]
    for (const c of cases) {
      const b = await secretBench({
        roles: { quiet: ['bitcoin'], other: ['bitcoin', 'ethereum'] },
        scenarios: c.scenarios ?? {
          one: as('quiet'),
          none: "async () => 'passed'"
        },
        histories: c.history == null ? {} : { other: c.history },
        sent: c.sent == null ? {} : { other: c.sent }
      })
      const answer = await b.lane()
      const json = laneJson(answer)
      assert.deepEqual(
        answersOf(json),
        ['quiet bitcoin unspent', ...c.answers.map(text => `other ${text}`)],
        c.name
      )
      assert.deepEqual(
        json.scenarios.map(({ status }) => status),
        c.statuses,
        c.name
      )
      assert.deepEqual(
        [answer.status, answer.exitCode, json.status, json.exitCode],
        [c.lane, c.exitCode, c.lane, c.exitCode],
        c.name
      )
      // The lane says which wallet, unless a scenario's failure outranks it:
      const why = c.lane === 'harness-error' ? /^world .*: other's / : /^$/
      assert.match(json.reason ?? '', why, c.name)
      assert.equal(json.stack?.kept, c.lane === 'failed', c.name)
    }
  })

  it("holds a world's spend against its own scenarios, when another world has the same role", async () => {
    const b = await secretBench({
      roles: { user: ['ethereum'] },
      worlds: { [OTHER]: { user: ['ethereum'] } },
      specs: [
        ['cat/mine', { one: as('user') }, [WORLD]],
        ['cat/other', { two: as('user') }, [OTHER]]
      ],
      sent: { [`${OTHER}/user`]: 1 }
    })
    const answer = await b.lane()
    const json = laneJson(answer)
    assert.deepEqual(answersOf(json), [
      'user ethereum unspent',
      'user ethereum spent 1'
    ])
    assert.deepEqual(
      json.scenarios.map(({ status }) => status),
      ['passed', 'harness-error'],
      b.deps.lines.join('\n')
    )
    assert.equal(answer.status, 'harness-error')
    // Each fetched once, and checked once:
    for (const world of [WORLD, OTHER])
      assert.equal(count(b.events, `fetch ${world}`), 1, world)
    assert.equal(count(b.events, 'rpc'), 2)
  })

  it('keeps the stack of a lane that failed on accounts that spent nothing', async () => {
    const b = await secretBench({ scenarios: { one: as('user', FAIL) } })
    const answer = await b.lane()
    assert.equal(answer.status, 'failed')
    assert.equal(laneJson(answer).stack?.kept, true)
    assert.equal(checks(b), 1)
  })

  it('counts a scenario with no record of its accounts as having used them all', async () => {
    const b = await secretBench({
      roles: { quiet: ['bitcoin'], evm: ['ethereum'] },
      scenarios: { one: as('quiet') },
      sent: { evm: 1 },
      extra: 'keepsNoRoles: true,'
    })
    const answer = await b.lane()
    assert.deepEqual(answersOf(laneJson(answer)), [
      'quiet bitcoin unspent',
      'evm ethereum spent 1'
    ])
    assert.equal(answer.status, 'harness-error')
  })

  it('holds an unread history wallet against its passed scenarios, and an EVM wallet that could not check against none', async () => {
    const cases: Array<{
      name: string
      history?: FakeHistory
      sent?: number | Error
      answers: string[]
      /** The statuses after a scenario that passed and one that failed. */
      statuses: RunStatus[]
    }> = [
      {
        name: 'an unread history wallet',
        history: NEVER_SYNCS,
        answers: ['bitcoin unread', 'ethereum unspent'],
        statuses: ['harness-error', 'failed']
      },
      {
        name: 'an EVM wallet that could not check',
        sent: DOWN,
        answers: ['bitcoin unspent', 'ethereum could not check'],
        statuses: ['passed', 'failed']
      },
      {
        name: 'one of each',
        history: NEVER_SYNCS,
        sent: DOWN,
        answers: ['bitcoin unread', 'ethereum could not check'],
        statuses: ['harness-error', 'failed']
      },
      {
        name: 'a spend beside one that could not check',
        history: SPENT,
        sent: DOWN,
        answers: ['bitcoin spent 1', 'ethereum could not check'],
        statuses: ['harness-error', 'harness-error']
      },
      {
        name: 'a spend beside an unread one',
        history: NEVER_SYNCS,
        sent: 1,
        answers: ['bitcoin unread', 'ethereum spent 1'],
        statuses: ['harness-error', 'harness-error']
      }
    ]
    for (const { name, history, sent, answers, statuses } of cases) {
      const b = await secretBench({
        roles: { mine: ['bitcoin', 'ethereum'], other: ['bitcoin'] },
        scenarios: {
          passes: as('mine'),
          fails: as('mine', FAIL),
          other: as('other')
        },
        histories: history == null ? {} : { mine: history },
        sent: sent == null ? {} : { mine: sent }
      })
      const answer = await b.lane()
      const json = laneJson(answer)
      assert.deepEqual(
        answersOf(json),
        [...answers.map(text => `mine ${text}`), 'other bitcoin unspent'],
        name
      )
      assert.deepEqual(
        json.scenarios.map(row => row.status),
        [...statuses, 'passed'],
        name
      )
      for (const text of answers.filter(text => !text.endsWith('unspent'))) {
        const [type, ...said] = text.split(' ')
        assert.ok(
          b.deps.lines.some(line =>
            line.startsWith(
              `world ${WORLD}: mine's mine ${type} (wallet:${type}): ${said
                .join(' ')
                .replace(/ \d+$/, '')}, `
            )
          ),
          `${name}\n${b.deps.lines.join('\n')}`
        )
      }
    }
  })

  it('uninstalls the app before the release when its clear fails, and checks', async () => {
    const b = await secretBench()
    let clears = 0
    b.fake.devices.fail = ({ path }) =>
      path.endsWith('/clearState') && ++clears > 2
        ? { status: 502, code: 'DEVICE_ERROR', message: 'gone' }
        : undefined
    const answer = await b.lane()
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    const end = b.events.slice(b.events.lastIndexOf('link'))
    assert.deepEqual(end.slice(0, 5), [
      'link',
      'kill',
      'kill',
      'clear',
      'release'
    ])
    assert.equal(b.fake.devices.uninstalls.at(-1)?.appId, 'co.edgesecure.app')
    assert.ok(
      b.deps.lines.some(line =>
        /: clearState co\.edgesecure\.app failed \(.*\), so it is uninstalled$/.test(
          line
        )
      ),
      b.deps.lines.join('\n')
    )
    assert.ok(
      b.deps.lines.some(line => line.endsWith(' uninstalled co.edgesecure.app'))
    )
    assert.equal(checks(b), 1)
  })

  it('uninstalls the app before the release when the attach for its clear fails', async () => {
    const b = await secretBench()
    let kills = 0
    const after: string[] = []
    // The stack links' kills and the two stops work; every attach after the
    // last stop, the clear's, does not:
    b.fake.devices.fail = ({ method, path }) => {
      if (path.endsWith('/killApp')) ++kills
      if (kills < 4) return
      if (method === 'DELETE') after.push(path.replace(/\/.*$/, ''))
      if (method === 'POST' && path.endsWith('/attach'))
        return { status: 500, code: 'DEVICE_ERROR', message: 'no session' }
    }
    const answer = await b.lane()
    const said = b.deps.lines.join('\n')
    assert.equal(answer.status, 'passed', said)
    const end = b.events.slice(b.events.lastIndexOf('link'))
    assert.deepEqual(end.slice(0, 4), ['link', 'kill', 'kill', 'release'])
    // The uninstall, then the release:
    assert.deepEqual(after.slice(0, 2), ['devices', 'leases'], said)
    assert.deepEqual(b.fake.devices.uninstalls.at(-1), {
      device: IOS,
      appId: 'co.edgesecure.app'
    })
    assert.match(
      said,
      /: clearState co\.edgesecure\.app failed \(.*no session.*\), so it is uninstalled\n/
    )
    assert.equal(checks(b), 1)
  })

  it('takes the stack down, not kept, when the scenarios fail and the app cannot be cleared', async () => {
    const b = await secretBench({ scenarios: { one: as('user', FAIL) } })
    let clears = 0
    // The scenario's own clear works; the one before the release, and the
    // uninstall after it, do not:
    b.fake.devices.fail = ({ method, path }) =>
      (path.endsWith('/clearState') && ++clears > 1) ||
      (method === 'DELETE' && path.includes('/apps/') && clears > 1)
        ? { status: 502, code: 'DEVICE_ERROR', message: 'gone' }
        : undefined
    const answer = await b.lane()
    const said = b.deps.lines.join('\n')
    const json = laneJson(answer)
    assert.deepEqual(
      json.scenarios.map(({ status }) => status),
      ['failed'],
      said
    )
    assert.equal(json.stack?.kept, false, said)
    assert.equal(b.events.at(-1), `stack down ${STACK_ID}`)
    assert.ok(!said.includes('is kept for a re-run'), said)
    assert.equal(checks(b), 0)
  })

  it('answers unread for every wallet, and asks nothing, while something may still change the stack', async () => {
    const tap = "await ctx.device('phone').tapOn({ text: 'x' })"
    const cases: Array<{
      why: string
      second: string
      change: (b: SecretBench) => void
      statuses: RunStatus[]
      /** The event just before the release, when it is asserted. */
      beforeRelease?: string
    }> = [
      {
        why: 'the app could not be stopped',
        second: as('user'),
        // Cleared all the same, before the phone goes back:
        beforeRelease: 'clear',
        change: b => {
          let kills = 0
          // The stack link's kills work, and so does the stop between two:
          b.fake.devices.fail = ({ path }) =>
            path.endsWith('/killApp') && ++kills > 3
              ? { status: 502, code: 'DEVICE_ERROR', message: 'gone' }
              : undefined
        },
        statuses: ['harness-error', 'harness-error']
      },
      {
        why: "the app could not be cleared of a secret world's sign-in",
        second: as('user'),
        change: b => {
          let clears = 0
          // Each scenario's own clear works; the one before the release,
          // and the uninstall after it, do not:
          b.fake.devices.fail = ({ method, path }) =>
            (path.endsWith('/clearState') && ++clears > 2) ||
            (method === 'DELETE' && path.includes('/apps/') && clears > 2)
              ? { status: 502, code: 'DEVICE_ERROR', message: 'gone' }
              : undefined
        },
        statuses: ['harness-error', 'harness-error']
      },
      {
        why: "the lane's lease ended, so its app may still run",
        second: as('user', `globalThis.loseLaneLease(); ${tap}`),
        change: b => {
          ;(globalThis as any).loseLaneLease = () => {
            b.fake.devices.leases.clear()
            occupy(b)
          }
        },
        statuses: ['harness-error', 'failed']
      },
      {
        why: 'what a stray error ended may still run',
        second: as('user', `${STRAY}; await new Promise(() => {})`),
        change: b => {
          standInProcess(b)
          b.deps.abandonedWaitMs = 20
        },
        statuses: ['harness-error', 'harness-error']
      },
      {
        why: 'what a stray error ended may still run',
        second: as('user'),
        change: b => {
          standInProcess(b)
          b.deps.abandonedWaitMs = 20
          const { control } = b.deps
          b.deps.control = handle => ({
            ...control(handle),
            restoreWorld: async (...args) => {
              if (b.sent.length === 0)
                return await control(handle).restoreWorld(...args)
              b.sent.push(args)
              setImmediate(() =>
                (globalThis as any).edgeE2eLaneProcess.emit(
                  'unhandledRejection',
                  new Error('stray')
                )
              )
              return await new Promise(() => {})
            }
          })
        },
        statuses: ['harness-error']
      }
    ]
    for (const { why, second, change, statuses, beforeRelease } of cases) {
      const b = await secretBench({
        scenarios: { one: as('user'), two: second }
      })
      change(b)
      const answer = await b.lane()
      const said = b.deps.lines.join('\n')
      const json = laneJson(answer)
      assert.deepEqual(
        json.unspent?.map(({ answer, reason }) => [answer, reason]),
        [
          ['unread', why],
          ['unread', why]
        ],
        said
      )
      assert.deepEqual(
        json.scenarios.flatMap(row => row.status ?? []),
        statuses,
        said
      )
      assert.match(String(json.scenarios[0].reason), /\(was passed\)$/)
      assert.equal(json.status, worstStatus(statuses))
      assert.equal(b.sent.length, 2, said)
      assert.equal(checks(b), 0)
      assert.equal(count(b.events, 'rpc'), 0)
      assert.equal(b.events.at(-1), `stack down ${STACK_ID}`)
      if (beforeRelease != null)
        assert.equal(
          b.events[b.events.lastIndexOf('release') - 1],
          beforeRelease,
          said
        )
    }
  })

  it('checks all the same when the release fails after the app has stopped', async () => {
    const b = await secretBench()
    b.fake.devices.fail = ({ method, path }) =>
      method === 'DELETE' && path.startsWith('leases/')
        ? { status: 500, code: 'DEVICE_ERROR', message: 'gone' }
        : undefined
    const answer = await b.lane()
    assert.ok(
      b.deps.lines.some(line => line.startsWith(`could not release ${IOS}`))
    )
    assert.equal(answer.status, 'passed', b.deps.lines.join('\n'))
    assert.equal(checks(b), 1)
  })

  it('keeps what a check had read when a stray error cuts it off, its session closed before the stack goes', async () => {
    const b = await secretBench({ scenarios: { one: as('user') } })
    standInProcess(b)
    const { sleep } = b.deps
    b.deps.sleep = async ms => {
      if (checks(b) > 0)
        (globalThis as any).edgeE2eLaneProcess.emit(
          'unhandledRejection',
          new Error('stray')
        )
      await sleep(ms)
    }
    // Opened before the wait for the count, so the error comes in the check:
    const { stackDown } = b.deps
    let closedFirst = false
    b.deps.stackDown = async id => {
      closedFirst = b.cli.closed() === b.cli.opened.length
      await stackDown(id)
    }
    const history = b.cli.cli.open
    b.cli.cli.open = options => {
      const session = history(options)
      return options.answers === false
        ? {
            ...session,
            run: async (args, env) => {
              await b.deps.sleep(1)
              return await session.run(args, env)
            }
          }
        : session
    }
    const answer = await b.lane()
    assert.equal(answer.status, 'harness-error', b.deps.lines.join('\n'))
    const json = laneJson(answer)
    // The count was read before the history's first call:
    assert.deepEqual(answersOf(json), [
      'user bitcoin unread',
      'user ethereum unspent'
    ])
    assert.match(
      String(json.unspent?.[0].reason),
      /^the check stopped: an unhandled rejection as the lane ended: stray$/
    )
    assert.ok(closedFirst)
  })

  it('answers unread when the check fails before it starts, and takes the stack down', async () => {
    const b = await secretBench()
    // A stack that answered no key pairs of its own, for the check's session:
    const { stackUp } = b.deps
    b.deps.stackUp = async (...args) => {
      const { apiKeys: _keys, ...up } = await stackUp(...args)
      return up
    }
    const answer = await b.lane()
    const said = b.deps.lines.join('\n')
    const json = laneJson(answer)
    assert.deepEqual(
      answersOf(json),
      ['user bitcoin unread', 'user ethereum unread'],
      said
    )
    for (const { reason } of json.unspent ?? [])
      assert.match(
        String(reason),
        /^the check stopped: the handle given for stack p07 holds no key pairs/,
        said
      )
    assert.equal(answer.status, 'harness-error', said)
    assert.equal(checks(b), 0)
    assert.equal(b.events.at(-1), `stack down ${STACK_ID}`, said)
  })

  it('ends a check that outlasts its cut before the stack goes, keeps its spend, and starts no other world', async () => {
    const b = await secretBench({
      scenarios: { one: as('user') },
      worlds: { [OTHER]: { other: ['ethereum'] } },
      histories: { user: NEVER_SYNCS },
      sent: { user: 1 }
    })
    standInProcess(b)
    b.deps.abandonedWaitMs = 20
    const history = b.cli.cli.open
    b.cli.cli.open = options => {
      const session = history(options)
      if (options.answers !== false) return session
      return {
        ...session,
        // Once the count is in, a call that never answers, and a stray error:
        run: async (args, env) => {
          if (args[0] !== 'currency-wallets' || !b.events.includes('rpc'))
            return await session.run(args, env)
          setImmediate(() =>
            (globalThis as any).edgeE2eLaneProcess.emit(
              'unhandledRejection',
              new Error('stray')
            )
          )
          return await new Promise(() => {})
        },
        abort: () => {
          b.events.push('cli abort')
          session.abort()
        }
      }
    }
    const answer = await b.lane()
    const said = b.deps.lines.join('\n')
    const json = laneJson(answer)
    assert.deepEqual(
      answersOf(json),
      ['user bitcoin unread', 'user ethereum spent 1', 'other ethereum unread'],
      said
    )
    assert.match(String(json.unspent?.[0].reason), /^the check stopped: /)
    assert.equal(
      json.unspent?.[2].reason,
      'what a stray error ended may still run'
    )
    assert.equal(json.scenarios[0].status, 'harness-error')
    assert.equal(answer.status, 'harness-error')
    assert.match(
      said,
      /the check still runs after .*, so its CLI session is ended/
    )
    // Aborted before the stack went, and the other world never restored for a check:
    const aborted = b.events.indexOf('cli abort')
    assert.ok(aborted >= 0, b.events.join('\n'))
    assert.ok(aborted < b.events.indexOf(`stack down ${STACK_ID}`))
    assert.equal(count(b.events, `restore ${OTHER}`), 1)
    assert.equal(count(b.events, 'rpc'), 1)
  })

  it('makes no check when no scenario ran on one', async () => {
    // Stopped before its first scenario, and before it had a phone:
    const early = await secretBench()
    early.deps.build = async () => {
      throw new Blocked('no build')
    }
    const noPhone = await secretBench()
    occupy(noPhone)
    noPhone.deps.config.deviceWaitMinutes = 1
    for (const b of [early, noPhone]) {
      const answer = await b.lane()
      assert.equal(answer.status, 'blocked')
      assert.equal(laneJson(answer).unspent, undefined)
      assert.equal(checks(b), 0)
      assert.equal(count(b.events, 'rpc'), 0)
    }
    const open = await bench()
    const answer = await open.lane()
    assert.equal(laneJson(answer).unspent, undefined)
  })

  it('blocks before it builds on a world it cannot fetch', async () => {
    const b = await secretBench()
    b.deps.secretWorld = async () => {
      throw new Blocked(`the testing Space has no blob of world ${WORLD}`)
    }
    const answer = await b.lane()
    assert.equal(answer.status, 'blocked')
    assert.match(answer.reason ?? '', /has no blob/)
    assert.deepEqual(b.events, [])
  })

  it('says a result.json it cannot rewrite, and still answers', async () => {
    const b = await secretBench({
      scenarios: { one: as('user') },
      sent: { user: 1 }
    })
    const { nonces } = b.deps
    b.deps.nonces = () => {
      const [runDir] = readdirSync(b.deps.config.runsDir)
        .filter(name => name.startsWith('lane-things'))
        .map(name => join(b.deps.config.runsDir, name, 'cat_thing-one'))
      rmSync(runDir, { recursive: true })
      writeFileSync(runDir, 'not a directory')
      return nonces()
    }
    const answer = await b.lane()
    assert.equal(answer.status, 'harness-error')
    assert.ok(
      b.deps.lines.some(line => /^could not write .*result\.json: /.test(line)),
      b.deps.lines.join('\n')
    )
  })
})

describe('lanes run', () => {
  it('runs lanes as lane run commands, in order, after one image build, and ends with a line each', async () => {
    const b = await lanesBench(['a', 'b'])
    const answer = await b.lanes()
    assert.deepEqual(answer, { status: 'passed', exitCode: 0 })
    assert.deepEqual(b.events, [
      'image',
      'start a',
      'end a',
      'start b',
      'end b'
    ])
    assert.match(b.dirs.a, /\/lanes-ios-app-20261204-120000-[0-9a-f]{4}\/a$/)
    assert.deepEqual(b.args[0], [
      'lane',
      'run',
      'a',
      '--surface',
      'ios-app',
      '--run-dir',
      b.dirs.a
    ])
    assert.ok(b.lines.includes('[a] hello'))
    assert.deepEqual(b.lines.slice(-3), [
      `a (LANE1): passed (3.5 min) ${join(b.dirs.a, LANE_JSON)}`,
      `b (LANE2): passed (3.5 min) ${join(b.dirs.b, LANE_JSON)}`,
      'lanes: passed'
    ])
  })

  it('runs as many lanes of a class at once as it has free phones, and lets a full class hold up no other', async () => {
    const b = await lanesBench(['a', 'b', 'c', 'd', 'plusA', 'plusB'])
    const { devices } = b.fake
    devices.addPhone({ id: 'phone-3@lab', platform: 'ios' })
    devices.addPhone({ id: 'phone-4@lab', platform: 'ios', lease: 'lease-9' })
    devices.leases.set('lease-9', {
      id: 'lease-9',
      device: 'phone-4@lab',
      holder: 'key:other',
      label: 'someone',
      ttlSec: 60,
      state: 'active'
    })
    devices.addPhone({ id: 'phone-5@lab', platform: 'ios' })
    b.deps.config.excludeDevices = ['phone-5@lab']
    devices.addPhone({
      id: 'plus-1@lab',
      platform: 'ios',
      capabilities: { class: 'ios-phone-plus', features: [] }
    })
    assert.equal((await b.lanes()).status, 'passed')
    assert.deepEqual(b.most, { all: 3, phone: 2, plus: 1 })
    assert.deepEqual(starts(b).slice(0, 3), ['a', 'b', 'plusA'])
    assert.deepEqual(
      starts(b).filter(lane => !lane.startsWith('plus')),
      ['a', 'b', 'c', 'd']
    )
  })

  it('runs no more than --parallel, and one at a time when no phone is free', async () => {
    const names = ['a', 'b', 'c', 'd']
    const capped = await lanesBench(names)
    for (const n of [3, 4, 5])
      capped.fake.devices.addPhone({ id: `phone-${n}@lab`, platform: 'ios' })
    await capped.lanes({ parallel: 2 })
    assert.equal(capped.most.all, 2)
    assert.deepEqual(starts(capped), names)

    const none = await lanesBench(names)
    none.fake.devices.phones.splice(0)
    // Free, but no lane can lease them:
    for (const n of [3, 4])
      none.fake.devices.addPhone({
        id: `phone-${n}@lab`,
        platform: 'ios',
        model: 'iPhone99,9'
      })
    await none.lanes()
    assert.equal(none.most.all, 1)
    assert.deepEqual(starts(none), names)
    assert.ok(none.lines.includes('0 free ios-phone on 127.0.0.1'))
  })

  it('runs no more lanes of a class once one has waited for a phone in vain and none is free', async () => {
    const NOT_RUN = 'blocked (0 min) not run: no free ios-phone on 127.0.0.1'
    const b = await lanesBench(['a', 'b', 'plusA', 'c', 'plusB'], lane =>
      lane === 'a'
        ? { status: 'blocked' }
        : { status: 'passed', phone: 'ios-phone-plus' }
    )
    b.fake.devices.phones.splice(0)
    b.fake.devices.addPhone({
      id: 'plus-1@lab',
      platform: 'ios',
      capabilities: { class: 'ios-phone-plus', features: [] }
    })
    // Free, but not for these lanes:
    b.fake.devices.addPhone({ id: 'phone-3@lab', platform: 'ios' })
    b.deps.config.excludeDevices = ['phone-3@lab']
    assert.deepEqual(await b.lanes(), { status: 'blocked', exitCode: 2 })
    assert.deepEqual(starts(b), ['a', 'plusA', 'plusB'])
    assert.deepEqual(
      b.lines.slice(-6).map(line => line.replace(/ \S*lane\.json$/, '')),
      [
        'a (LANE1): blocked (3.5 min)',
        `b (LANE2): ${NOT_RUN}`,
        'plusA (LANE3): passed (3.5 min)',
        `c (LANE4): ${NOT_RUN}`,
        'plusB (LANE5): passed (3.5 min)',
        'lanes: blocked'
      ]
    )
  })

  it('goes on with a class after a lane that blocked, while it may still have a phone', async () => {
    const names = ['a', 'b', 'c']
    const first = (end: LaneEnd) => (lane: string) =>
      lane === 'a' ? end : { status: 'passed' as const, phone: 'ios-phone' }
    const occupyAll = (b: LanesBench): void => {
      b.fake.devices.phones[0].ready = false
    }
    // Freed by the time a has given up:
    const freed = await lanesBench(names, lane => {
      if (lane === 'a')
        freed.fake.devices.addPhone({ id: 'phone-3@lab', platform: 'ios' })
      return first({ status: 'blocked' })(lane)
    })
    assert.equal((await freed.lanes()).status, 'blocked')
    assert.deepEqual(starts(freed), names)
    // Both phones free by then are used, though one was at the start:
    assert.ok(freed.lines.includes('1 free ios-phone on 127.0.0.1'))
    assert.equal(freed.most.phone, 2)

    // Blocked before it waited, or with a phone:
    for (const end of [
      { status: 'blocked', stackless: true },
      { status: 'blocked', phone: 'ios-phone' }
    ] as LaneEnd[]) {
      const b = await lanesBench(names, first(end))
      occupyAll(b)
      await b.lanes()
      assert.deepEqual(starts(b), names)
    }

    // The phones cannot be listed again:
    const away = await lanesBench(names, first({ status: 'blocked' }))
    const { laneProcess } = away.deps
    away.deps.laneProcess = async (...given) => {
      away.fake.devices.fail = () => ({
        status: 500,
        code: 'INTERNAL',
        message: 'broken'
      })
      return await laneProcess(...given)
    }
    await away.lanes()
    assert.deepEqual(starts(away), names)
    assert.ok(
      away.lines.some(line =>
        line.startsWith('could not list the phones again: ')
      )
    )
  })

  it("keeps to the places of a class's running lanes once one has waited in vain", async () => {
    const names = ['a', 'b', 'c', 'd']
    const b = await lanesBench(names, lane =>
      lane === 'a'
        ? { status: 'blocked' }
        : { status: 'passed', phone: 'ios-phone' }
    )
    b.fake.devices.addPhone({ id: 'phone-3@lab', platform: 'ios' })
    // b holds the one phone left until after a has given up:
    const { laneProcess } = b.deps
    b.deps.laneProcess = async (args, line, stop) => {
      if (args[2] === 'b') {
        b.fake.devices.phones[0].ready = false
        b.fake.devices.phones[2].ready = false
        await new Promise(resolve => setTimeout(resolve, 40))
        assert.deepEqual(starts(b), ['a'])
      }
      return await laneProcess(args, line, stop)
    }
    await b.lanes()
    assert.deepEqual(starts(b), names)
    assert.equal(b.most.all, 1)
  })

  it('lists the phones after the image is made, through an outage', async () => {
    const b = await lanesBench(['a', 'b'])
    const { stackImage } = b.deps
    b.deps.stackImage = async () => {
      await stackImage()
      b.fake.devices.addPhone({ id: 'phone-3@lab', platform: 'ios' })
    }
    let lost = 0
    b.fake.devices.fail = ({ path }) =>
      path === 'devices' && ++lost < 6
        ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
        : undefined
    assert.equal((await b.lanes()).status, 'passed')
    assert.equal(lost, 6)
    assert.ok(b.lines.includes('2 free ios-phone on 127.0.0.1'))
    assert.equal(b.most.all, 2)
  })

  it('starts no lane when the image cannot be built or the phones cannot be listed', async () => {
    const b = await lanesBench(['a', 'b'])
    b.deps.stackImage = async () => {
      throw new Error('builder died')
    }
    assert.deepEqual(await b.lanes(), { status: 'harness-error', exitCode: 3 })
    assert.ok(b.lines.includes('harness-error: builder died'))
    b.deps.stackImage = async () => {
      throw new Blocked('no region')
    }
    assert.deepEqual(await b.lanes(), { status: 'blocked', exitCode: 2 })
    assert.deepEqual(b.events, [])
    b.deps.stackImage = async () => undefined
    b.deps.devices = () => {
      throw new Blocked('no work key')
    }
    assert.equal((await b.lanes()).status, 'blocked')
    assert.ok(b.lines.includes('blocked: no work key'))
    assert.deepEqual(b.events, [])
  })

  it('keeps the stacks of four failed lanes, and takes the others down before a lane starts in their place', async () => {
    const names = Array.from({ length: 20 }, (_, index) => `l${index + 1}`)
    const b = await lanesBench(names, () => ({ status: 'failed', kept: true }))
    for (const n of [3, 4])
      b.fake.devices.addPhone({ id: `phone-${n}@lab`, platform: 'ios' })
    let held = 0
    const { laneProcess, stackDown } = b.deps
    b.deps.laneProcess = async (...given) => {
      ++held
      assert.ok(held <= 3 + MAX_KEPT_STACKS, `${held} stacks`)
      return await laneProcess(...given)
    }
    b.deps.stackDown = async id => {
      await new Promise(resolve => setTimeout(resolve, 5))
      await stackDown(id)
      --held
    }
    assert.deepEqual(await b.lanes(), { status: 'failed', exitCode: 1 })
    assert.equal(b.most.all, 3)
    assert.equal(held, 4)
    const kept = names.filter(name => b.json(name).stack?.kept === true)
    assert.equal(kept.length, 4)
    for (const name of names)
      assert.equal(
        b.events.includes(`down stack-${name}`),
        !kept.includes(name)
      )
    // The rest of a lane.json is as its lane left it:
    const last = b.json('l20')
    assert.equal(last.status, 'failed')
    assert.equal(last.minutes, 3.5)
    assert.equal(last.stack?.expiresAt, EXPIRES)
  })

  it('says a stack it could not take down, and leaves it kept', async () => {
    const names = ['a', 'b', 'c', 'd', 'e']
    const b = await lanesBench(names, () => ({ status: 'failed', kept: true }))
    b.deps.stackDown = async () => {
      throw new Error('machine stuck')
    }
    assert.equal((await b.lanes()).status, 'failed')
    assert.ok(names.every(name => b.json(name).stack?.kept === true))
    assert.ok(
      b.lines.includes(
        `[e] could not take down stack-e: machine stuck; Mason ends it at ${EXPIRES}`
      )
    )
  })

  it("answers the worst lane's status, and counts a lane that died as a harness error", async () => {
    const worst = await lanesBench(['a', 'b', 'c'], lane => ({
      status: ({ a: 'passed', b: 'blocked', c: 'unbaselined' } as const)[
        lane as 'a'
      ]
    }))
    assert.deepEqual(await worst.lanes(), { status: 'blocked', exitCode: 2 })

    // With no lane.json to say, its minutes are the process's:
    const slow = await lanesBench(['a'], () => ({ silent: true }))
    const { laneProcess, sleep } = slow.deps
    slow.deps.laneProcess = async (...given) => {
      await sleep(90_000)
      return await laneProcess(...given)
    }
    await slow.lanes()
    assert.ok(
      slow.lines.some(line =>
        line.startsWith('a (LANE1): harness-error (1.5 min) ')
      )
    )

    const deaths: Array<[LaneEnd, string]> = [
      [{ silent: true }, ': the file is missing'],
      [{ text: '{"lane' }, ': the file cannot be read: '],
      [{ text: '7' }, ': the file holds no lane'],
      [{ stackless: true }, '']
    ]
    for (const [end, problem] of deaths) {
      const b = await lanesBench(['a', 'b'], lane =>
        lane === 'a' ? end : { status: 'passed' }
      )
      assert.deepEqual(await b.lanes(), {
        status: 'harness-error',
        exitCode: 3
      })
      assert.deepEqual(starts(b), ['a', 'b'])
      const said = `its process ended (exit 9) with no status in ${join(
        b.dirs.a,
        LANE_JSON
      )}${problem}`
      const line = b.lines.find(text => text.includes(said)) ?? ''
      assert.match(
        line,
        /^a \(LANE1\): harness-error \([\d.]+ min\) its process/
      )
      if (!problem.endsWith(': ')) assert.ok(line.endsWith(said), line)
      // Nothing names a stack it may have made:
      assert.ok(
        b.lines.includes(
          '[a] it may have left a stack up: stack status lists yours'
        )
      )
    }

    // One that died with its stack up leaves it to nobody:
    const b = await lanesBench(['a'], () => ({}))
    assert.equal((await b.lanes()).status, 'harness-error')
    assert.equal(b.events.at(-1), 'down stack-a')
  })

  it("releases a dead lane's phone by its own label alone, before another lane starts", async () => {
    // As a lane run of it makes it:
    const own = await bench({ lane: { name: 'a' }, scenarios: { one: PASS } })
    const { label } = laneJson(await own.lane({ lane: 'a' }))
    const b = await lanesBench(['a', 'b'], lane =>
      lane === 'a' ? { label } : { status: 'passed' }
    )
    const { devices } = b.fake
    const lease = (id: string, over: object): void => {
      devices.leases.set(id, {
        id,
        device: IOS,
        holder: 'key:mine',
        label,
        ttlSec: 60,
        state: 'active',
        ...over
      })
    }
    const { laneProcess } = b.deps
    b.deps.laneProcess = async (args, line, stop) => {
      b.events.push(`leases ${[...devices.leases.keys()].join(' ')}`)
      if (args[2] === 'a') {
        lease('lease-1@lab', {})
        devices.phones[0].lease = 'lease-1@lab'
        // Another run of the same lane, and a person under the same label:
        lease('lease-2@lab', {
          device: ANDROID,
          label: 'edge-e2e lane-a-ios-app-20261204-120000-bbbb'
        })
        lease('lease-3@lab', { device: ANDROID, holder: 'account:7' })
        // The first listing of leases meets an outage:
        let lost = 0
        devices.fail = ({ method, path }) =>
          method === 'GET' && path === 'leases' && ++lost < 12
            ? { status: 503, code: 'DAEMON_UNAVAILABLE', message: 'restarting' }
            : undefined
      }
      return await laneProcess(args, line, stop)
    }
    assert.equal((await b.lanes()).status, 'harness-error')
    assert.deepEqual(b.events, [
      'image',
      'leases ',
      'start a',
      'end a',
      'down stack-a',
      'leases lease-2@lab lease-3@lab',
      'start b',
      'end b'
    ])
    assert.ok(
      b.lines.includes(`[a] released ${IOS} (lease lease-1@lab, its lane died)`)
    )
  })

  it('releases nothing for a lane that ended, or by a label that is not its own', async () => {
    for (const [end, label] of [
      // It let its own phone go, or said why not:
      [{ status: 'passed' }, 'edge-e2e lane-a-ios-app-x'],
      [{}, 'edge-e2e lane-b-ios-app-x'],
      [{}, 'someone'],
      [{}, '']
    ] as Array<[LaneEnd, string]>) {
      const b = await lanesBench(['a'], () => ({ ...end, label }))
      b.fake.devices.leases.set('lease-1@lab', {
        id: 'lease-1@lab',
        device: ANDROID,
        holder: 'key:mine',
        label,
        ttlSec: 60,
        state: 'active'
      })
      await b.lanes()
      assert.deepEqual([...b.fake.devices.leases.keys()], ['lease-1@lab'])
    }
  })

  it("lets go of its own lanes' phones and stacks once interrupted, and starts no more", async () => {
    const names = ['a', 'b', 'c']
    const label = 'edge-e2e lane-a-ios-app-20261204-120000-aaaa'
    const b = await lanesBench(names, lane => (lane === 'a' ? { label } : {}))
    const signals = new EventEmitter()
    b.deps.interrupts = signals
    const { laneProcess } = b.deps
    b.deps.laneProcess = async (args, line, stop) => {
      const others = { device: ANDROID, holder: 'key:mine', label: 'mine' }
      for (const [id, over] of Object.entries({
        'lease-1@lab': { device: IOS, label },
        // Another run of the lane, another lane of this key, and a person:
        'lease-2@lab': { label: label.replace('aaaa', 'bbbb') },
        'lease-3@lab': {},
        'lease-4@lab': { label, holder: 'account:7' }
      }))
        b.fake.devices.leases.set(id, {
          id,
          ttlSec: 60,
          state: 'active',
          ...others,
          ...over
        })
      // A Ctrl-C comes twice through npm:
      setImmediate(() => {
        signals.emit('SIGINT', 'SIGINT')
        signals.emit('SIGINT', 'SIGINT')
      })
      await new Promise(resolve => {
        stop.addEventListener('abort', resolve)
      })
      return await laneProcess(args, line, stop)
    }
    assert.deepEqual(await b.lanes(), { status: 'harness-error', exitCode: 3 })
    assert.deepEqual(b.events, ['image', 'start a', 'end a', 'down stack-a'])
    assert.deepEqual(
      [...b.fake.devices.leases.keys()],
      ['lease-2@lab', 'lease-3@lab', 'lease-4@lab']
    )
    assert.equal(b.lines.filter(line => line.startsWith('SIGINT: ')).length, 1)
    assert.deepEqual(b.lines.slice(-3, -1), [
      'b (LANE2): harness-error (0 min) not run: interrupted by SIGINT',
      'c (LANE3): harness-error (0 min) not run: interrupted by SIGINT'
    ])
    for (const event of ['SIGINT', 'SIGTERM'])
      assert.equal(signals.listenerCount(event), 0)
  })

  it('waits only so long for an interrupted lane, and names what it may have left', async () => {
    const b = await lanesBench(['a'])
    const signals = new EventEmitter()
    b.deps.interrupts = signals
    b.deps.interruptedWaitMs = 20
    b.deps.laneProcess = async () => {
      setImmediate(() => signals.emit('SIGTERM', 'SIGTERM'))
      return await new Promise(() => undefined)
    }
    assert.deepEqual(await b.lanes(), { status: 'harness-error', exitCode: 3 })
    assert.match(
      b.lines.at(-2) ?? '',
      /^a \(LANE1\): harness-error interrupted, and may have left its phone leased and its stack up, as named in \S+\/a\/lane\.json$/
    )
    assert.deepEqual(b.events, ['image'])
  })

  /** strayLanes.ts's command line for `call`, and the file of its events. */
  const strayLanes = (call: string): { args: string[]; events: string } => {
    const events = join(
      mkdtempSync(join(tmpdir(), 'edge-e2e-lanes-')),
      'events'
    )
    const script = join(__dirname, 'test', 'strayLanes.ts')
    return { args: ['-r', 'sucrase/register', script, call, events], events }
  }
  const eventsOf = (path: string): string[] =>
    existsSync(path) ? readFileSync(path, 'utf8').split('\n').slice(0, -1) : []

  it("counts a stray error in one lane's end as that call's failure, and goes on with the other lane", async () => {
    const stray = 'an uncaught exception as the lane ended: a handler threw'
    for (const [call, said, did, code, last] of [
      [
        'stackDown',
        `[a] could not take down stack-a: ${stray}`,
        'release lease-a@lab',
        3,
        'lanes: harness-error'
      ],
      [
        'leases',
        `[a] could not release the phone its label holds: ${stray}`,
        'down stack-a',
        3,
        'lanes: harness-error'
      ],
      [
        'close',
        `could not close the Mason client: ${stray}`,
        'down stack-a',
        3,
        'lanes: harness-error'
      ],
      [
        'list',
        `could not list the phones again: ${stray}`,
        'start b',
        2,
        'lanes: blocked'
      ]
    ] as const) {
      const { args, events } = strayLanes(call)
      const ran = await execFile(process.execPath, args)
      const lines = ran.stdout.trim().split('\n')
      assert.equal(ran.code, code, `${ran.stdout}${ran.stderr}`)
      assert.ok(lines.includes(said), ran.stdout)
      assert.ok(eventsOf(events).includes(did), ran.stdout)
      assert.ok(eventsOf(events).includes('end b'), ran.stdout)
      assert.match(lines.at(-2) ?? '', /^b \(LANE2\): passed /)
      assert.equal(lines.at(-1), last)
    }
  })

  it('lets go of every lane after a Ctrl-C that also ended what its output is piped to', async () => {
    for (const [call, ends] of [
      [
        'none',
        [
          'down stack-a',
          'down stack-b',
          'release lease-a@lab',
          'release lease-b@lab'
        ]
      ],
      // A stray error is printed to the same gone reader:
      ['leases', ['down stack-a', 'down stack-b']]
    ] as const) {
      const { args, events } = strayLanes(call)
      // In a process group of its own, as a terminal's command is:
      const shell = spawn(
        'sh',
        [
          '-c',
          '"$0" "$@" 2>&1 | tee /dev/null',
          process.execPath,
          ...args,
          'interrupted'
        ],
        { detached: true, stdio: 'ignore' }
      )
      const until = async (done: () => boolean): Promise<void> => {
        for (let tries = 0; !done() && tries < 600; ++tries)
          await new Promise(resolve => setTimeout(resolve, 50))
        assert.ok(done(), `${call}: ${eventsOf(events).join(', ')}`)
      }
      const has = (text: string) => () => eventsOf(events).includes(text)
      try {
        await until(has('start b'))
        process.kill(-shell.pid!, 'SIGINT')
        await until(() => eventsOf(events).at(-1)?.startsWith('exit') === true)
      } finally {
        try {
          process.kill(-shell.pid!, 'SIGKILL')
        } catch {
          // The group has ended, as it should have.
        }
      }
      for (const end of ends) assert.ok(has(end)(), `${call}: no ${end}`)
      assert.equal(eventsOf(events).at(-1), 'exit 3')
    }
  })

  it(
    'opens one Mason client, with its home in its own directory, and closes it however it ends',
    { timeout: 30_000 },
    async () => {
      const cases: Array<[(b: LanesBench) => void, RunStatus]> = [
        [() => undefined, 'passed'],
        [
          b => {
            b.deps.stackImage = async () => {
              throw new Blocked('no region')
            }
          },
          'blocked'
        ],
        [
          b => {
            const signals = new EventEmitter()
            b.deps.interrupts = signals
            b.deps.interruptedWaitMs = 20
            b.deps.laneProcess = async () => {
              setImmediate(() => signals.emit('SIGHUP', 'SIGHUP'))
              return await new Promise(() => undefined)
            }
          },
          'harness-error'
        ]
      ]
      for (const [breakIt, status] of cases) {
        const b = await lanesBench(['a'])
        breakIt(b)
        const { devices } = b.deps
        const homes: string[] = []
        const closes: Array<Promise<void>> = []
        b.deps.devices = runDir => {
          homes.push(runDir)
          const client = devices(runDir)
          return {
            ...client,
            close: async () => {
              closes.push(client.close())
              await closes[0]
              // One that never answers, for the interrupted lane:
              if (status === 'harness-error') await new Promise(() => undefined)
              throw new Error('socket wedged')
            }
          }
        }
        const masonHome = process.env.MASON_DAEMON_HOME
        assert.equal((await b.lanes()).status, status)
        assert.equal(homes.length, 1)
        assert.match(homes[0], /\/lanes-ios-app-20261204-120000-[0-9a-f]{4}$/)
        // Once the wait for an interrupted lane is over, the close is not waited
        // for, or said:
        assert.equal(closes.length, 1)
        await closes[0]
        assert.equal(process.env.MASON_DAEMON_HOME, masonHome)
        if (status !== 'harness-error')
          assert.ok(
            b.lines.includes('could not close the Mason client: socket wedged')
          )
      }
    }
  )

  it('goes on when a lane.json cannot be rewritten', async () => {
    const names = ['a', 'b', 'c', 'd', 'e']
    const b = await lanesBench(names, () => ({ status: 'failed', kept: true }))
    const { stackDown } = b.deps
    b.deps.stackDown = async id => {
      chmodSync(b.dirs.e, 0o500)
      await stackDown(id)
    }
    assert.deepEqual(await b.lanes(), { status: 'failed', exitCode: 1 })
    chmodSync(b.dirs.e, 0o700)
    assert.equal(b.events.at(-1), 'down stack-e')
    assert.ok(
      b.lines.some(line => line.startsWith('[e] could not write lane.json: '))
    )
    assert.equal(b.json('e').stack?.kept, true)
  })

  it("counts a dead lane's stack that stays up among the four", async () => {
    const names = ['dead', 'a', 'b', 'c', 'd']
    const b = await lanesBench(names, lane =>
      lane === 'dead' ? {} : { status: 'failed', kept: true }
    )
    const { stackDown } = b.deps
    b.deps.stackDown = async id => {
      if (id === 'stack-dead') throw new Error('machine stuck')
      await stackDown(id)
    }
    await b.lanes()
    assert.deepEqual(
      ['a', 'b', 'c', 'd'].map(name => b.json(name).stack?.kept),
      [true, true, true, false]
    )
  })

  it('counts a lane whose process cannot be run as a harness error, and runs the others', async () => {
    const b = await lanesBench(['a', 'b'])
    const { laneProcess } = b.deps
    b.deps.laneProcess = async (args, line, stop) => {
      if (args[2] === 'a') throw new Error('spawn EAGAIN')
      return await laneProcess(args, line, stop)
    }
    assert.deepEqual(await b.lanes(), { status: 'harness-error', exitCode: 3 })
    assert.deepEqual(starts(b), ['b'])
    assert.ok(
      b.lines.some(line =>
        line.startsWith(
          'a (LANE1): harness-error (0 min) its process could not be run (spawn EAGAIN) with no status in '
        )
      )
    )
  })

  it('starts nothing when a lane cannot run, naming every problem', async () => {
    const cases: Array<[Partial<LanesOptions>, RegExp[]]> = [
      [
        { lanes: ['a', 'nope', 'a', 'gone'] },
        [/a is named twice/, /has no lane nope/, /has no lane gone/]
      ],
      [
        { surface: 'web' },
        [/a \(LANE1\) cannot run on web/, /b \(LANE2\) cannot/]
      ]
    ]
    for (const [options, reasons] of cases) {
      const b = await lanesBench(['a', 'b'])
      assert.deepEqual(await b.lanes(options), {
        status: 'blocked',
        exitCode: 2
      })
      for (const reason of reasons) assert.match(b.lines[0], reason)
      assert.deepEqual(b.events, [])
      assert.equal(existsSync(b.deps.config.runsDir), false)
    }

    // A spec that does not load is the harness's fault, named beside the rest:
    const b = await lanesBench(['a'])
    b.deps.load = () => {
      throw new Error('bad syntax')
    }
    assert.equal(
      (await b.lanes({ lanes: ['gone', 'a'] })).status,
      'harness-error'
    )
    assert.match(b.lines[0], /^harness-error: .*has no lane gone/)
    assert.match(b.lines[0], /\ncat\/a: does not load: bad syntax$/)
    assert.deepEqual(b.events, [])
  })
})
