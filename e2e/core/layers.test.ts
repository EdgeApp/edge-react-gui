/**
 * @jest-environment node
 */
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MasonError } from '@edge.app/mason'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import { P3_PROFILE, withProfile } from '../test/colourPng'
import { HELLO_CLI_ANSWERS, makeFakeCli } from '../test/fakeCli'
import { fakeServerLog, makeFakeControl } from '../test/fakeControl'
import {
  commandFailure,
  type FakeDevice,
  type FakeDeviceOptions,
  makeFakeDevice,
  MP4,
  PNG,
  stepResult
} from '../test/fakeDevice'
import {
  INFO_HOST,
  makeE2eDir,
  makeHandoff,
  makeLive,
  writeGolden,
  writePin
} from '../test/handoff'
import tour from '../tests/platform/devices/tour.e2e'
import { ASKED_AGAIN } from './assertGone'
import type { CheckpointOptions, EdgeE2eContext } from './context'
import type { ControlClient } from './control'
import type { EdgeDevice } from './device'
import type { EdgeE2eSpec } from './e2eSpec'
import { type GoldenDevice, goldenKey } from './goldens'
import { type Handoff, runScenario } from './harness'
import { type Box, decodePng, encodePng, type Image } from './imageMask'
import { BlockedError, exitCodeFor, type RunResult } from './result'

const APP = 'test.edge.ios'

let dir: string
let e2eDir: string
let device: FakeDevice
let accessLog: string
let control: ControlClient

function handoff(over: Partial<Handoff> = {}): Handoff {
  return makeHandoff(dir, {
    goldens: { dir: join(dir, 'pinned'), stage: 'paul_e2eHarness' },
    ...over
  })
}

/** A one-phone spec whose one scenario is `go`. */
function spec(go: (ctx: EdgeE2eContext) => Promise<void>): EdgeE2eSpec {
  return {
    id: 'platform/devices/probe',
    title: 'probe',
    kind: 'e2e',
    covers: [],
    surfaces: {
      'ios-app': {
        devices: [
          { role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }
        ]
      }
    },
    stack: 'isolated',
    world: 'fixture',
    fixtures: ['hello'],
    apps: ['edge-ios'],
    minutes: 1,
    scenarios: { go }
  }
}

function fake(opts: FakeDeviceOptions = {}): void {
  device = makeFakeDevice({ screen: ['Home'], foreground: APP, ...opts })
}

/** Runs one checkpoint, after a launch that reached the stack. */
async function checkpoint(
  opts: CheckpointOptions,
  id = 'here'
): Promise<RunResult> {
  return await runScenario(
    spec(async ctx => {
      accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
      await ctx.checkpoint(id, opts)
    }),
    'go',
    handoff(),
    makeLive(device),
    { control, e2eDir }
  )
}

/** Commits a key's pin and hands its image, as the runner would have fetched it. */
function pin(key: string, image: Uint8Array = PNG): string {
  writePin(e2eDir, key, image)
  return writeGolden(join(dir, 'pinned'), key, image)
}

interface Paint {
  box: Box
  rgb: [number, number, number]
}

/** A grey screen as a PNG, each box painted its colour. */
function screenImage(paint: Paint[] = [], width = 100, height = 200): Buffer {
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; ++i) data.set([128, 128, 128, 255], i * 4)
  for (const { box, rgb } of paint) {
    for (let y = box.y; y < box.y + box.height; ++y) {
      for (let x = box.x; x < box.x + box.width; ++x) {
        data.set([...rgb, 255], (y * width + x) * 4)
      }
    }
  }
  return encodePng({ width, height, data })
}

/** One pixel's RGBA. */
function pixel(image: Image, x: number, y: number): number[] {
  const at = (y * image.width + x) * 4
  return [...image.data.subarray(at, at + 4)]
}

/** The handoff's phone, at the size `screenImage` draws. */
const IPHONE: GoldenDevice = {
  deviceClass: 'ios-phone',
  model: 'iPhone15',
  width: 100,
  height: 200,
  os: 'ios',
  osMajor: 26
}

const KEY = goldenKey('platform/devices/probe', 'go', 'here', IPHONE)

beforeEach(() => {
  jest.useRealTimers()
  dir = mkdtempSync(join(tmpdir(), 'layers-test-'))
  e2eDir = makeE2eDir(dir)
  mkdirSync(join(dir, 'hello'))
  writeFileSync(
    join(dir, 'hello', 'accounts.json'),
    JSON.stringify({
      world: 'hello',
      accounts: [
        {
          role: 'user',
          username: 'fixture-user',
          password: 'fixture-pass',
          pin: '1111',
          ipValidation: 'bypass',
          loginId: 'eA==',
          loginIds: ['eA=='],
          repos: [],
          wallets: []
        }
      ]
    })
  )
  accessLog = ''
  fake()
  control = makeFakeControl({ serverLog: fakeServerLog(() => accessLog) })
})
afterEach(() => {
  jest.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

describe('expectError', () => {
  const NO_NETWORK = 'No Internet connection'
  const DROPDOWN = [`Alert! ${NO_NETWORK}`, 'Report Error']

  it('passes with the dropdown it names, which any other checkpoint fails on', async () => {
    fake({ screen: ['Home', ...DROPDOWN] })
    const named = await checkpoint({
      expectError: NO_NETWORK,
      expect: [{ text: 'Home' }]
    })
    expect(named.status).toBe('passed')
    expect(await checkpoint({})).toMatchObject({
      status: 'failed',
      reason: 'Checkpoint here: error text on screen: "Report Error"'
    })
  })

  it('fails without it, and with another', async () => {
    expect(await checkpoint({ expectError: NO_NETWORK })).toMatchObject({
      status: 'failed',
      reason: `Checkpoint here: no error dropdown says "${NO_NETWORK}"`
    })
    fake({ screen: [...DROPDOWN, 'Alert! Timed out'] })
    expect(await checkpoint({ expectError: NO_NETWORK })).toMatchObject({
      status: 'failed',
      reason: 'Checkpoint here: another error dropdown: "Alert! Timed out"'
    })
  })

  it('is judged the same when it is only allowed, and not missed', async () => {
    const allowed = { allowError: NO_NETWORK }
    expect((await checkpoint(allowed)).status).toBe('passed')
    fake({ screen: DROPDOWN })
    expect((await checkpoint(allowed)).status).toBe('passed')
    fake({ screen: ['Alert! Timed out', 'Report Error'] })
    expect((await checkpoint(allowed)).reason).toMatch(
      /another error dropdown: "Alert! Timed out"/
    )
    // With no dropdown up, nothing is forgiven:
    fake({ screen: ['Report Error'] })
    expect((await checkpoint(allowed)).reason).toBe(
      'Checkpoint here: error text on screen: "Report Error"'
    )
    const both = await checkpoint({ ...allowed, expectError: NO_NETWORK })
    expect(both.reason).toMatch(/expected or allowed, not both/)
  })

  it('still needs the app in front', async () => {
    fake({ screen: DROPDOWN, foreground: 'com.other.app' })
    const result = await checkpoint({ expectError: NO_NETWORK })
    expect(result.reason).toMatch(/the app is not in front/)
  })

  it('is refused on a system screen, and when it names nothing', async () => {
    const system = await checkpoint({
      expectError: NO_NETWORK,
      systemScreen: true
    })
    expect(system.status).toBe('harness-error')
    const empty = await checkpoint({ expectError: ' ' })
    expect(empty.reason).toMatch(/expectError names no error/)
  })
})

describe('ctx.network', () => {
  const CUT = async (ctx: EdgeE2eContext): Promise<void> => {
    await ctx.network('phone').cut()
    await ctx.network().restore()
  }

  it("hands a phone to the runner's side, for a spec that declares it", async () => {
    const calls: string[] = []
    const network = {
      shape: async (role: string) => {
        calls.push(`shape ${role}`)
      },
      restore: async (role: string) => {
        calls.push(`restore ${role}`)
      },
      reached: () => {}
    }
    const run = async (declares: boolean): Promise<RunResult> =>
      await runScenario(
        { ...spec(CUT), network: declares },
        'go',
        handoff(),
        { ...makeLive(device), network },
        { control, e2eDir }
      )
    expect((await run(true)).status).toBe('passed')
    expect(calls).toEqual(['shape phone', 'restore phone'])
    expect(await run(false)).toMatchObject({
      status: 'harness-error',
      reason: "ctx.network needs the spec's network: true"
    })
  })
})

describe('ctx.browser', () => {
  it('drives the leased browser, for a spec that declares it', async () => {
    const calls: unknown[] = []
    const browser = {
      openLink: async (value: unknown) => {
        calls.push(value)
      }
    } as unknown as EdgeDevice
    const page = 'https://dapp.example.test/'
    const open = async (ctx: EdgeE2eContext): Promise<void> => {
      await ctx.browser.open(page)
    }
    const run = async (declares: boolean): Promise<RunResult> =>
      await runScenario(
        { ...spec(open), browser: declares },
        'go',
        handoff(),
        { ...makeLive(device), browser },
        { control, e2eDir }
      )
    expect((await run(true)).status).toBe('passed')
    expect(calls).toEqual([{ link: page }])
    expect(await run(false)).toMatchObject({
      status: 'harness-error',
      reason: "ctx.browser needs the spec's browser: true"
    })
  })
})

describe('expect', () => {
  it('maps absent to assertNotVisible', async () => {
    const result = await checkpoint({
      expect: [{ text: 'Home' }, { id: 'signIn', absent: true }]
    })
    expect(result.status).toBe('passed')
    expect(device.steps()).toContain('assertVisible Home')
    expect(device.steps()).toContain('assertNotVisible signIn')

    fake({ screen: ['Home', 'signIn'] })
    const shown = await checkpoint({
      expect: [{ id: 'signIn', absent: true }]
    })
    expect(shown).toMatchObject({
      status: 'failed',
      reason: 'Checkpoint here: visible: {"id":"signIn"}'
    })
  })

  it('asks once more when an absent element was seen to the end of the wait', async () => {
    const { assertNotVisible } = device
    let asked = 0
    device.assertNotVisible = async (...args) => {
      if (++asked === 1) throw commandFailure('element is visible')
      return await assertNotVisible(...args)
    }
    const logs: string[] = []
    const result = await runScenario(
      spec(async ctx => {
        accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
        await ctx.checkpoint('here', {
          expect: [{ id: 'signIn', absent: true }]
        })
      }),
      'go',
      handoff(),
      makeLive(device),
      { control, e2eDir, log: line => logs.push(line) }
    )
    expect(result.status).toBe('passed')
    expect(asked).toBe(2)
    expect(logs).toContain(ASKED_AGAIN)
  })

  it('passes on any error that is not a step failure, unchanged', async () => {
    const reset = Object.assign(new Error('socket hang up'), {
      code: 'ECONNRESET'
    })
    for (const [error, status] of [
      [reset, 'harness-error'],
      [MasonError.of('PEER_UNAVAILABLE', 'hub gone'), 'harness-error'],
      [new BlockedError('no camera'), 'blocked']
    ] as const) {
      fake()
      device.assertVisible = async () => {
        throw error
      }
      const result = await checkpoint({ expect: [{ text: 'Home' }] })
      expect(result).toMatchObject({ status, reason: error.message })
      // Never recorded as the app's "not visible":
      expect(result.checkpoints).toEqual([])
    }
  })
})

describe('what counts against the app', () => {
  it("is a harness error when a step's connection resets", async () => {
    device.tapOn = async () => {
      throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    }
    const result = await runScenario(
      spec(async ctx => {
        await ctx.device('phone').tapOn({ text: 'Home' })
      }),
      'go',
      handoff(),
      makeLive(device),
      { control, e2eDir }
    )
    expect(result).toMatchObject({
      status: 'harness-error',
      reason: 'read ECONNRESET'
    })
    expect(exitCodeFor(result.status)).toBe(3)
  })
})

describe('the golden layer', () => {
  // A 100x200 iPhone screen: its status bar is the top ceil(200 * 0.06) = 12
  // rows, so 100 * 188 = 18800 pixels are compared, and 0.1% of them is 18.8.
  const KEPT = 100 * (200 - 12)

  it('passes at and below maxDifferingPercent, the status bar left out, keeping the candidate and the diff', async () => {
    pin(KEY, screenImage())
    const capture = screenImage([
      // Another clock and battery:
      { box: { x: 0, y: 0, width: 100, height: 12 }, rgb: [255, 255, 255] },
      // 18 pixels of the app, at most 0.1%:
      { box: { x: 10, y: 50, width: 18, height: 1 }, rgb: [255, 0, 0] }
    ])
    fake({ screenshots: [capture] })
    const result = await checkpoint({ golden: {} })
    expect(result.status).toBe('passed')
    expect(result.checkpoints[0].layers.golden).toEqual({
      key: KEY,
      verdict: 'passed',
      differingPercent: (18 / KEPT) * 100,
      differingPixels: 18,
      keptPixels: KEPT,
      maxDifferingPercent: 0.1,
      candidate: `goldens/${KEY}.png`,
      diff: `goldens/${KEY}-diff.png`
    })
    // Mason's assertScreenshot is not asked until it takes region masks:
    expect(device.steps()).not.toContain('assertScreenshot')
    // The candidate is the screenshot as captured, status bar and all:
    expect(readFileSync(join(dir, 'run', 'goldens', `${KEY}.png`))).toEqual(
      Buffer.from(capture)
    )
    // The diff is the masked capture: the status bar black, the
    // differences magenta:
    const diff = decodePng(
      readFileSync(join(dir, 'run', 'goldens', `${KEY}-diff.png`))
    )
    expect(pixel(diff, 50, 5)).toEqual([0, 0, 0, 255])
    expect(pixel(diff, 10, 50)).toEqual([255, 0, 255, 255])
    expect(pixel(diff, 50, 100)).toEqual([128, 128, 128, 255])
  })

  describe('on a phone that saves Display P3', () => {
    const box = { x: 10, y: 50, width: 40, height: 40 }
    /** hCaptcha's teal in each space: the same colour in other numbers. */
    const teal = screenImage([{ box, rgb: [0, 131, 143] }])
    const tealP3 = screenImage([{ box, rgb: [57, 129, 141] }])

    it.each([
      ['a P3 capture and an sRGB pin', teal, withProfile(tealP3)],
      ['an sRGB capture and a P3 pin', withProfile(tealP3), teal],
      ['two P3 images', withProfile(tealP3), withProfile(tealP3)]
    ])('passes %s of one colour', async (_, pinned, capture) => {
      pin(KEY, pinned)
      fake({ screenshots: [capture] })
      const result = await checkpoint({ golden: {} })
      expect(result.status).toBe('passed')
      expect(result.checkpoints[0].layers.golden).toMatchObject({
        differingPixels: 0
      })
      // An accept pins the phone's own bytes, profile and all:
      expect(readFileSync(join(dir, 'run', 'goldens', `${KEY}.png`))).toEqual(
        capture
      )
    })

    it('fails a P3 capture of another colour, and draws the diff in sRGB', async () => {
      pin(KEY, teal)
      const other = { x: 60, y: 50, width: 10, height: 10 }
      const capture = withProfile(
        screenImage([
          { box, rgb: [57, 129, 141] },
          { box: other, rgb: [141, 57, 129] }
        ])
      )
      fake({ screenshots: [capture] })
      const result = await checkpoint({ golden: {} })
      expect(result.status).toBe('failed')
      expect(result.checkpoints[0].layers.golden).toMatchObject({
        verdict: 'failed',
        differingPixels: 100,
        differingPercent: (100 / KEPT) * 100
      })
      const diff = decodePng(
        readFileSync(join(dir, 'run', 'goldens', `${KEY}-diff.png`))
      )
      expect(pixel(diff, 60, 50)).toEqual([255, 0, 255, 255])
      // The teal as sRGB numbers it, not as the phone saved it:
      expect(pixel(diff, 10, 50)[0]).toBeLessThanOrEqual(2)
    })

    it('fails the same numbers in two spaces, which are two colours', async () => {
      pin(KEY, tealP3)
      fake({ screenshots: [withProfile(tealP3)] })
      const result = await checkpoint({ golden: {} })
      expect(result.checkpoints[0].layers.golden).toMatchObject({
        verdict: 'failed',
        differingPixels: 40 * 40
      })
    })

    it.each([
      ['with a golden', true],
      ['with none, so that no accept pins it', false]
    ])(
      'blocks on a capture in a profile it does not know, %s',
      async (_, pinned) => {
        const capture = withProfile(teal, P3_PROFILE.subarray(0, 140), 'Odd')
        if (pinned) pin(KEY, teal)
        fake({ screenshots: [capture] })
        const result = await checkpoint({ golden: {} })
        const reason = expect.stringMatching(
          /comparing the screenshot: its colour profile "Odd" cannot be read/
        )
        expect(result).toMatchObject({ status: 'blocked', reason })
        expect(result.checkpoints[0].layers.golden).toMatchObject({
          key: KEY,
          verdict: 'failed',
          reason
        })
        expect(readFileSync(join(dir, 'run', 'goldens', `${KEY}.png`))).toEqual(
          capture
        )
      }
    )

    it('is a harness error on a pinned image in such a profile', async () => {
      pin(KEY, withProfile(teal, P3_PROFILE.subarray(0, 140), 'Odd'))
      fake({ screenshots: [teal] })
      expect(await checkpoint({ golden: {} })).toMatchObject({
        status: 'harness-error',
        reason: expect.stringMatching(
          /decoding the pinned image: its colour profile "Odd" cannot be read/
        )
      })
    })
  })

  it('fails above it, at the end of the run, after the next checkpoint ran', async () => {
    pin(KEY, screenImage())
    pin(
      goldenKey('platform/devices/probe', 'go', 'there', IPHONE),
      screenImage()
    )
    fake({
      screenshots: [
        screenImage([
          { box: { x: 0, y: 100, width: 10, height: 10 }, rgb: [0, 0, 255] }
        ]),
        screenImage()
      ]
    })
    const result = await runScenario(
      spec(async ctx => {
        accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
        await ctx.checkpoint('here', {
          golden: { maxDifferingPercent: 0.3, reason: 'a shimmer' }
        })
        await ctx.checkpoint('there', { golden: {} })
      }),
      'go',
      handoff(),
      makeLive(device),
      { control, e2eDir }
    )
    expect(result.status).toBe('failed')
    expect(exitCodeFor(result.status)).toBe(1)
    expect(result.reason).toBe('failed: here')
    expect(result.checkpoints.map(c => c.status)).toEqual(['failed', 'passed'])
    expect(result.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      differingPixels: 100,
      maxDifferingPercent: 0.3,
      reason: `100 of ${KEPT} compared pixels differ`
    })
    expect(result.checkpoints[0].layers.golden?.differingPercent).toBeCloseTo(
      (100 / KEPT) * 100
    )
    expect(result.checkpoints[0].problems).toEqual([
      `golden ${KEY}: 100 of ${KEPT} compared pixels differ`
    ])
    // The candidate an accept needs most is kept on a failure too:
    expect(existsSync(join(dir, 'run', 'goldens', `${KEY}.png`))).toBe(true)
  })

  it("counts a pixel as differing only beyond Mason's colour tolerance", async () => {
    pin(KEY, screenImage())
    // A tenth of the largest RGB distance is about 44; 25 on each channel
    // is 43.3, and 26 is 45.0:
    fake({
      screenshots: [
        screenImage([
          { box: { x: 0, y: 50, width: 100, height: 1 }, rgb: [153, 153, 153] }
        ]),
        screenImage([
          { box: { x: 0, y: 50, width: 100, height: 1 }, rgb: [154, 154, 154] }
        ])
      ]
    })
    const within = await checkpoint({ golden: {} })
    expect(within.checkpoints[0].layers.golden?.differingPixels).toBe(0)
    const beyond = await checkpoint({ golden: {} })
    expect(beyond.checkpoints[0].layers.golden?.differingPixels).toBe(100)
  })

  it('compares only what the regions keep, less the excluded boxes and the mask elements', async () => {
    pin(KEY, screenImage())
    const changed = (extra: Paint[] = []): Uint8Array =>
      screenImage([
        // Above the include box: not compared.
        { box: { x: 0, y: 20, width: 100, height: 30 }, rgb: [255, 0, 0] },
        // Inside it, under the exclude box: not compared.
        { box: { x: 0, y: 120, width: 20, height: 20 }, rgb: [255, 0, 0] },
        // Inside it, under the balance element (25,75 to 40,80 in points, a
        // 50x100-point screen): not compared.
        { box: { x: 50, y: 150, width: 30, height: 10 }, rgb: [255, 0, 0] },
        ...extra
      ])
    const golden = {
      regions: [
        { exclude: { x: 0, y: 120, width: 20, height: 20 } },
        { include: { x: 0, y: 100, width: 100, height: 100 } }
      ],
      mask: [{ id: 'balance' }]
    }
    const onScreen = {
      screen: ['Home', 'balance'],
      bounds: { x: 0, y: 0, width: 50, height: 100 },
      boundsOf: { balance: { x: 25, y: 75, width: 15, height: 5 } }
    }
    const kept = 100 * 100 - 20 * 20 - 30 * 10

    fake({ ...onScreen, screenshots: [changed()] })
    const passed = await checkpoint({ golden })
    expect(passed.status).toBe('passed')
    expect(passed.checkpoints[0].layers.golden).toMatchObject({
      differingPixels: 0,
      keptPixels: kept
    })

    fake({
      ...onScreen,
      screenshots: [
        changed([
          { box: { x: 90, y: 190, width: 5, height: 5 }, rgb: [0, 255, 0] }
        ])
      ]
    })
    const failed = await checkpoint({ golden })
    expect(failed.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      differingPixels: 25,
      keptPixels: kept
    })
  })

  it('scales a mask element by the extent of a hierarchy with no screen bounds', async () => {
    pin(KEY, screenImage())
    // The elements reach 20x80 points, so the 100x200 image is 5 by 2.5
    // pixels a point, and balance (0,40 to 20,80) is the image's lower half:
    fake({
      screen: ['Home', 'balance'],
      boundsOf: { balance: { x: 0, y: 40, width: 20, height: 40 } },
      screenshots: [
        screenImage([
          { box: { x: 0, y: 100, width: 100, height: 100 }, rgb: [255, 0, 0] }
        ])
      ]
    })
    const result = await checkpoint({ golden: { mask: [{ id: 'balance' }] } })
    expect(result.status).toBe('passed')
    expect(result.checkpoints[0].layers.golden).toMatchObject({
      differingPixels: 0,
      keptPixels: 100 * (100 - 12)
    })
  })

  it('compares the boxes given in points at their scaled pixels', async () => {
    pin(KEY, screenImage())
    // A 50x100-point screen, so the image has 2 pixels a point: the box is
    // 40,100 to 80,160 in pixels.
    const golden = {
      pointRegions: [{ include: { x: 20, y: 50, width: 20, height: 30 } }]
    }
    const bounds = { x: 0, y: 0, width: 50, height: 100 }
    const red = (box: Box): Uint8Array =>
      screenImage([{ box, rgb: [255, 0, 0] }])

    fake({
      bounds,
      screenshots: [red({ x: 70, y: 150, width: 5, height: 5 })]
    })
    const inside = await checkpoint({ golden })
    expect(inside.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      differingPixels: 25,
      keptPixels: 40 * 60
    })

    // Inside the box's own numbers, 20,50 to 40,80, but outside its pixels:
    fake({ bounds, screenshots: [red({ x: 22, y: 60, width: 5, height: 5 })] })
    const outside = await checkpoint({ golden })
    expect(outside.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'passed',
      differingPixels: 0,
      keptPixels: 40 * 60
    })
  })

  it('leaves out a box in points beside pixel regions and a mask', async () => {
    pin(KEY, screenImage())
    fake({
      screen: ['Home', 'balance'],
      bounds: { x: 0, y: 0, width: 50, height: 100 },
      boundsOf: { balance: { x: 25, y: 75, width: 15, height: 5 } },
      screenshots: [
        screenImage([
          // Under the point exclude, 0,120 to 20,140 in pixels:
          { box: { x: 0, y: 120, width: 20, height: 20 }, rgb: [255, 0, 0] },
          // Under the mask, 50,150 to 80,160:
          { box: { x: 50, y: 150, width: 30, height: 10 }, rgb: [255, 0, 0] }
        ])
      ]
    })
    const result = await checkpoint({
      golden: {
        regions: [{ include: { x: 0, y: 100, width: 100, height: 100 } }],
        pointRegions: [{ exclude: { x: 0, y: 60, width: 10, height: 10 } }],
        mask: [{ id: 'balance' }]
      }
    })
    expect(result.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'passed',
      differingPixels: 0,
      keptPixels: 100 * 100 - 20 * 20 - 30 * 10
    })
  })

  it('scales a box in points by the extent of a hierarchy with no screen bounds', async () => {
    pin(KEY, screenImage())
    // The elements reach 20x80 points: 5 by 2.5 pixels a point.
    fake({
      screen: ['Home', 'balance'],
      boundsOf: { balance: { x: 0, y: 40, width: 20, height: 40 } },
      screenshots: [
        screenImage([
          { box: { x: 0, y: 100, width: 100, height: 100 }, rgb: [255, 0, 0] }
        ])
      ]
    })
    const result = await checkpoint({
      golden: {
        pointRegions: [{ include: { x: 0, y: 20, width: 20, height: 20 } }]
      }
    })
    expect(result.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'passed',
      differingPixels: 0,
      keptPixels: 100 * 50
    })
  })

  it("is a harness error, naming the checkpoint, when the device fails a mask's hierarchy", async () => {
    pin(KEY, screenImage())
    fake({ screen: ['Home', 'balance'], screenshots: [screenImage()] })
    // The invariants' hierarchy is read; the mask's is the device's fault:
    const read = device.hierarchy
    let reads = 0
    device.hierarchy = async () => {
      if (++reads > 1) throw MasonError.of('PEER_UNAVAILABLE', 'hub gone')
      return await read()
    }
    const result = await checkpoint({ golden: { mask: [{ id: 'balance' }] } })
    expect(result).toMatchObject({
      status: 'harness-error',
      reason: `Checkpoint here, golden ${KEY}: hub gone (PEER_UNAVAILABLE)`
    })
    expect(result.checkpoints[0]).toMatchObject({
      id: 'here',
      status: 'failed',
      layers: {
        golden: {
          key: KEY,
          verdict: 'failed',
          reason: 'hub gone (PEER_UNAVAILABLE)'
        }
      }
    })
  })

  it('is unbaselined with no pin, keeping the screenshot as the candidate', async () => {
    const unpinned = await checkpoint({ golden: {} })
    expect(unpinned.status).toBe('unbaselined')
    expect(exitCodeFor(unpinned.status)).toBe(4)
    expect(unpinned.checkpoints[0].layers.golden?.verdict).toBe('unbaselined')
    expect(readFileSync(join(dir, 'run', 'goldens', `${KEY}.png`))).toEqual(
      Buffer.from(PNG)
    )

    const noDir = await runScenario(
      spec(async ctx => {
        accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
        await ctx.checkpoint('here', { golden: {} })
      }),
      'go',
      handoff({ goldens: undefined }),
      makeLive(device),
      { control, e2eDir }
    )
    expect(noDir.status).toBe('unbaselined')
  })

  it("names the other devices' goldens beside an unbaselined candidate, those of its OS first", async () => {
    const probe = (over: Partial<GoldenDevice>): string =>
      goldenKey('platform/devices/probe', 'go', 'here', {
        ...IPHONE,
        ...over
      })
    const golden = async (): Promise<unknown> => {
      const result = await checkpoint({ golden: {} })
      expect(result).toMatchObject({
        status: 'unbaselined',
        reason: 'unbaselined: here'
      })
      return result.checkpoints[0].layers.golden
    }
    const none = { key: KEY, verdict: 'unbaselined', references: [] }
    // Another checkpoint's golden is no reference, nor is another scenario's
    // or another spec's for a checkpoint of the same name:
    pin(goldenKey('platform/devices/probe', 'go', 'there', IPHONE))
    pin(goldenKey('platform/devices/probe', 'stop', 'here', IPHONE))
    pin(goldenKey('platform/devices/other', 'go', 'here', IPHONE))
    expect(await golden()).toMatchObject(none)

    // Only the other OS has one, and no stage held its image:
    const pixel6 = probe({
      deviceClass: 'android-phone',
      model: 'Pixel6Pro',
      os: 'android',
      osMajor: 17
    })
    writePin(e2eDir, pixel6, PNG)
    expect(await golden()).toMatchObject({
      ...none,
      references: [{ key: pixel6 }]
    })

    // One class, two sizes: each its own key, the one the other's reference.
    const larger = probe({ width: 120, height: 260 })
    expect(larger).not.toBe(KEY)
    pin(larger)
    const unhanded = probe({ model: 'iPhone16' })
    writePin(e2eDir, unhanded, PNG)
    expect(await golden()).toMatchObject({
      ...none,
      references: [{ key: larger, image: `../pinned/${larger}.png` }]
    })
  })

  it("is unbaselined on a Galaxy S23 beside a Pixel 6 Pro's golden, never a mismatch", async () => {
    // Both screens at a tenth of their size, which PNGs draw quickly:
    const pixel: GoldenDevice = {
      deviceClass: 'android-phone',
      model: 'Pixel6Pro',
      width: 144,
      height: 312,
      os: 'android',
      osMajor: 17
    }
    const s23 = { ...pixel, model: 'GalaxyS23', width: 108, height: 234 }
    const keyOn = (id: string, on: GoldenDevice): string =>
      goldenKey('platform/devices/probe', 'go', id, on)
    // As the tour compares a whole screen, and a CAPTCHA spec one box of it:
    const goldens = {
      whole: {},
      widget: {
        pointRegions: [{ include: { x: 10, y: 20, width: 20, height: 6 } }]
      }
    }
    const ids = ['whole', 'widget'] as const
    for (const id of ids) pin(keyOn(id, pixel))
    fake({
      foreground: 'test.edge.android',
      screenshot: screenImage([], s23.width, s23.height)
    })
    const probe = spec(async ctx => {
      accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
      for (const id of ids) await ctx.checkpoint(id, { golden: goldens[id] })
    })
    const result = await runScenario(
      {
        ...probe,
        surfaces: {
          'android-app': {
            devices: [
              {
                role: 'phone',
                needs: { class: 'android-phone' },
                simulator: 'never'
              }
            ]
          }
        },
        apps: ['edge-android']
      },
      'go',
      handoff({
        devices: {
          phone: {
            id: 'device-2',
            deviceClass: 'android-phone',
            lease: 'lease-2',
            model: 'GalaxyS23',
            os: 'android',
            osMajor: 17,
            attach: {}
          }
        }
      }),
      makeLive(device),
      { control, e2eDir }
    )
    expect(result).toMatchObject({
      status: 'unbaselined',
      reason: 'unbaselined: whole, widget'
    })
    expect(result.checkpoints.map(row => row.layers.golden)).toEqual(
      ids.map(id => ({
        key: keyOn(id, s23),
        verdict: 'unbaselined',
        maxDifferingPercent: 0.1,
        candidate: `goldens/${keyOn(id, s23)}.png`,
        references: [
          {
            key: keyOn(id, pixel),
            image: `../pinned/${keyOn(id, pixel)}.png`
          }
        ]
      }))
    )
  })

  it("keys the golden by the role's OS major, each major its own pin", async () => {
    const ios27 = goldenKey('platform/devices/probe', 'go', 'here', {
      ...IPHONE,
      osMajor: 27
    })
    const ios26Image = screenImage()
    const ios27Image = screenImage([
      { box: { x: 0, y: 60, width: 100, height: 40 }, rgb: [0, 0, 255] }
    ])
    const onIos = async (
      osMajor: number,
      capture: Uint8Array
    ): Promise<RunResult> => {
      fake({ screenshots: [capture] })
      const base = handoff().devices.phone
      return await runScenario(
        spec(async ctx => {
          accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
          await ctx.checkpoint('here', { golden: {} })
        }),
        'go',
        handoff({ devices: { phone: { ...base, osMajor } } }),
        makeLive(device),
        { control, e2eDir }
      )
    }

    // An iOS 27 phone with only the iOS 26 pin is a new golden, not a mismatch:
    pin(KEY, ios26Image)
    const unbaselined = await onIos(27, ios27Image)
    expect(unbaselined.status).toBe('unbaselined')
    expect(unbaselined.checkpoints[0].layers.golden).toMatchObject({
      key: ios27,
      verdict: 'unbaselined'
    })

    // With both pinned, each major is compared with its own image:
    pin(ios27, ios27Image)
    for (const [major, capture, status] of [
      [26, ios26Image, 'passed'],
      [27, ios27Image, 'passed'],
      [27, ios26Image, 'failed']
    ] as const) {
      const result = await onIos(major, capture)
      expect([major, result.status]).toEqual([major, status])
      expect(result.checkpoints[0].layers.golden?.key).toBe(
        major === 26 ? KEY : ios27
      )
    }
  })

  it('is a harness error when the pinned image is no PNG, and blocked when the screenshot is not', async () => {
    pin(KEY, Buffer.from('not a png'))
    fake({ screenshots: [screenImage()] })
    const badPin = await checkpoint({ golden: {} })
    expect(badPin.status).toBe('harness-error')
    expect(badPin.reason).toContain(`golden ${KEY}: decoding the pinned image:`)

    pin(KEY, screenImage())
    fake({ screenshot: Buffer.from('not a png') })
    const badCapture = await checkpoint({ golden: {} })
    expect(badCapture.status).toBe('blocked')
    expect(badCapture.reason).toContain(
      'Checkpoint here: golden: decoding the screenshot, whose size its key names:'
    )
    // result.json names the checkpoint that stopped, and why:
    expect(badCapture.checkpoints[0]).toMatchObject({
      id: 'here',
      status: 'failed',
      problems: [expect.stringContaining('decoding the screenshot')]
    })
  })

  it('names the checkpoint the golden stopped in result.json', async () => {
    writePin(e2eDir, KEY, PNG)
    const unhanded = await checkpoint({ golden: {} })
    expect(unhanded.status).toBe('blocked')
    const written = JSON.parse(
      readFileSync(join(dir, 'run', 'result.json'), 'utf8')
    ) as RunResult
    expect(written.checkpoints).toMatchObject([
      {
        id: 'here',
        status: 'failed',
        layers: {
          golden: {
            key: KEY,
            verdict: 'failed',
            reason: `golden ${KEY} is pinned but the runner handed no image`
          }
        }
      }
    ])
  })

  it('fails a golden whose masks leave nothing to compare', async () => {
    pin(KEY, screenImage())
    fake({ screenshots: [screenImage()] })
    const result = await checkpoint({
      golden: { regions: [{ include: { x: 0, y: 0, width: 100, height: 12 } }] }
    })
    expect(result.status).toBe('failed')
    expect(result.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      reason: 'the masks leave no pixel to compare'
    })
  })

  it('fails a pin whose image is not of the size its key names, or a mask element off screen, naming why', async () => {
    pin(KEY, screenImage([], 100, 100))
    fake({ screenshots: [screenImage()] })
    const resized = await checkpoint({ golden: {} })
    expect(resized.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      reason: 'the screenshot is 100x200, the golden 100x100'
    })

    pin(KEY, screenImage())
    fake({ screenshots: [screenImage()] })
    const masked = await checkpoint({ golden: { mask: [{ id: 'balance' }] } })
    expect(masked.status).toBe('failed')
    expect(masked.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      reason: 'mask element {"id":"balance"} not found'
    })
    expect(masked.checkpoints[0].problems).toEqual([
      `golden ${KEY}: mask element {"id":"balance"} not found`
    ])
  })

  it('is decided by the committed pin, never by the images handed', async () => {
    // A pin with no image, or no goldens at all, blocks the run:
    writePin(e2eDir, KEY, PNG)
    const unhanded = await checkpoint({ golden: {} })
    expect(unhanded).toMatchObject({
      status: 'blocked',
      reason: `golden ${KEY} is pinned but the runner handed no image`
    })
    expect(exitCodeFor(unhanded.status)).toBe(2)
    const noGoldens = await runScenario(
      spec(async ctx => {
        accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
        await ctx.checkpoint('here', { golden: {} })
      }),
      'go',
      handoff({ goldens: undefined }),
      makeLive(device),
      { control, e2eDir }
    )
    expect(noGoldens.status).toBe('blocked')

    // An image that is not the pinned one is the runner's fault:
    writeGolden(join(dir, 'pinned'), KEY, MP4)
    fake()
    const swapped = await checkpoint({ golden: {} })
    expect(swapped.status).toBe('harness-error')
    expect(swapped.reason).toContain(
      `golden ${KEY}: the runner's image is not the pinned one`
    )
    expect(device.steps()).not.toContain('assertScreenshot')

    // A handed image that cannot be read is the harness's, by key and path:
    const image = join(dir, 'pinned', `${KEY}.png`)
    rmSync(image)
    mkdirSync(image)
    const unreadable = await checkpoint({ golden: {} })
    expect(unreadable.status).toBe('harness-error')
    expect(unreadable.reason).toContain(
      `golden ${KEY}: reading the runner's image ${image}:`
    )

    // A pin that is no hash, or no goldens.json, is the harness's:
    writeFileSync(join(e2eDir, 'goldens', 'edge', `${KEY}.sha256`), 'x')
    const badPin = await checkpoint({ golden: {} })
    expect(badPin.status).toBe('harness-error')
    expect(badPin.reason).toContain(`Reading the pin of golden ${KEY}`)
    rmSync(join(e2eDir, 'goldens.json'))
    const noSuite = await checkpoint({ golden: {} })
    expect(noSuite.status).toBe('harness-error')
    expect(noSuite.reason).toContain(`Reading the pin of golden ${KEY}`)
    expect(noSuite.reason).toContain('goldens.json cannot be read')
  })

  it('refuses an optional expectation, which could never fail', async () => {
    const result = await checkpoint({
      expect: [{ text: 'Home', optional: true }]
    })
    expect(result).toMatchObject({
      status: 'harness-error',
      reason: 'Checkpoint here: an expect entry is optional'
    })
  })

  it.each(['regions', 'pointRegions'])(
    'refuses a box of %s with no area',
    async field => {
      const result = await checkpoint({
        golden: { [field]: [{ exclude: { x: 0, y: 0, width: 0, height: 10 } }] }
      })
      expect(result).toMatchObject({
        status: 'harness-error',
        reason:
          'Checkpoint here: a golden region {"exclude":{"x":0,"y":0,"width":0,"height":10}} has no area'
      })
    }
  )

  it('refuses a tolerance it could never judge', async () => {
    const loose = await checkpoint({ golden: { maxDifferingPercent: 0.5 } })
    expect(loose).toMatchObject({
      status: 'harness-error',
      reason: 'Checkpoint here: maxDifferingPercent above 0.1 needs a reason'
    })
    const tooLoose = await checkpoint({
      golden: { maxDifferingPercent: 2, reason: 'everything moves' }
    })
    expect(tooLoose.reason).toBe(
      'Checkpoint here: maxDifferingPercent must be 0 to 1'
    )
  })
})

describe('the AI layer', () => {
  it('maps pass, unsure and fail, and passes the budget through', async () => {
    fake({ aiVerdicts: ['pass'] })
    const passed = await checkpoint({ compare: 'ai', prompt: 'A home screen' })
    expect(passed.status).toBe('passed')
    expect(device.log.find(c => c.command === 'assertWithAI')?.params).toEqual({
      assertion: 'A home screen',
      budgetUsd: 0.25
    })
    expect(passed.checkpoints[0].layers.ai).toEqual({
      prompt: 'A home screen',
      verdict: 'passed',
      answer: 'pass',
      confidence: 0.9,
      model: 'claude-haiku-5-5',
      observed: 'observed for A home screen',
      costUsd: 0.002
    })

    fake({ aiVerdicts: ['unsure'] })
    const unsure = await checkpoint({
      compare: 'ai',
      prompt: 'A home screen',
      budgetUsd: 0.05
    })
    expect(unsure.status).toBe('needs-review')
    expect(exitCodeFor(unsure.status)).toBe(4)
    expect(device.log.find(c => c.command === 'assertWithAI')?.params).toEqual({
      assertion: 'A home screen',
      budgetUsd: 0.05
    })

    fake({ aiVerdicts: ['fail'] })
    const failed = await checkpoint({ compare: 'ai', prompt: 'A home screen' })
    expect(failed.status).toBe('failed')
    expect(failed.checkpoints[0].problems).toEqual([
      'AI check failed: observed for A home screen'
    ])
  })

  it('is a harness error without a prompt or without a verdict', async () => {
    const bare = await checkpoint({ compare: 'ai' })
    expect(bare).toMatchObject({
      status: 'harness-error',
      reason: "Checkpoint here: compare 'ai' needs a prompt"
    })
    device.assertWithAI = async () =>
      stepResult('assertWithAI', { data: { verdict: 'maybe' } })
    const odd = await checkpoint({ compare: 'ai', prompt: 'x' })
    expect(odd.status).toBe('harness-error')
    expect(odd.reason).toMatch(/^assertWithAI gave no verdict/)
    expect(odd.checkpoints[0].status).toBe('failed')
    expect(odd.checkpoints[0].problems[0]).toMatch(
      /^AI check stopped: assertWithAI gave no verdict/
    )

    fake({ faults: { assertWithAI: 'PEER_UNAVAILABLE' } })
    const faulted = await checkpoint({ compare: 'ai', prompt: 'x' })
    expect(faulted).toMatchObject({
      status: 'harness-error',
      reason:
        'Checkpoint here, AI check: assertWithAI: refused (PEER_UNAVAILABLE)'
    })
    expect(faulted.checkpoints[0]).toMatchObject({
      status: 'failed',
      problems: ['AI check stopped: assertWithAI: refused (PEER_UNAVAILABLE)']
    })
  })

  it('ranks a failure over unbaselined over needs-review', async () => {
    fake({ aiVerdicts: ['unsure'] })
    const both = await checkpoint({
      golden: {},
      compare: 'ai',
      prompt: 'A home screen'
    })
    expect(both.status).toBe('unbaselined')
  })
})

describe('media', () => {
  async function media(
    go: (ctx: EdgeE2eContext) => Promise<void>
  ): Promise<RunResult> {
    return await runScenario(spec(go), 'go', handoff(), makeLive(device), {
      control,
      e2eDir
    })
  }

  it('records around fn, even when fn throws, and fetches the file', async () => {
    const result = await media(async ctx => {
      await ctx.recordScreen('phone', 'clip', async () => {
        await ctx.device('phone').swipe({ direction: 'LEFT' })
      })
    })
    expect(result.status).toBe('passed')
    expect(device.steps()).toEqual([
      'startRecording clip',
      'swipe LEFT',
      'stopRecording clip',
      'artifact recordings/clip.mp4'
    ])
    expect(readFileSync(join(dir, 'run', 'clip.mp4'))).toEqual(Buffer.from(MP4))
    expect(result.media).toEqual([
      {
        name: 'clip',
        role: 'phone',
        kind: 'recording',
        verdict: 'saved',
        file: 'clip.mp4'
      }
    ])

    fake()
    const thrown = await media(async ctx => {
      await ctx.recordScreen('phone', 'clip', async () => {
        throw MasonError.of('COMMAND_FAILED', 'row is not visible')
      })
    })
    expect(thrown).toMatchObject({
      status: 'failed',
      reason: 'row is not visible (COMMAND_FAILED)'
    })
    expect(device.steps()).toContain('stopRecording clip')
    expect(existsSync(join(dir, 'run', 'clip.mp4'))).toBe(true)
  })

  it("keeps fn's failure when the stop or the fetch fails too", async () => {
    const reasons: Array<string | undefined> = []
    const faultsInTurn: Array<Record<string, string>> = [
      { stopRecording: 'PEER_UNAVAILABLE' },
      { artifact: 'CAPTURE_UNAVAILABLE' }
    ]
    for (const faults of faultsInTurn) {
      fake({ faults })
      const result = await media(async ctx => {
        await ctx.recordScreen('phone', 'clip', async () => {
          throw MasonError.of('COMMAND_FAILED', 'row is not visible')
        })
      })
      expect(result).toMatchObject({
        status: 'failed',
        reason: 'row is not visible (COMMAND_FAILED)'
      })
      expect(result.media[0].verdict).toBe('not-available')
      reasons.push(result.media[0].reason)
    }
    expect(reasons).toEqual([
      'stopRecording: refused (PEER_UNAVAILABLE)',
      'artifact: refused (CAPTURE_UNAVAILABLE)'
    ])
  })

  it('after a good fn, records a refused stop and fails on a faulted one', async () => {
    for (const code of [
      'CAPTURE_UNAVAILABLE',
      'UNSUPPORTED',
      'COMMAND_FAILED'
    ]) {
      fake({ faults: { stopRecording: code } })
      const result = await media(async ctx => {
        await ctx.recordScreen('phone', 'clip', async () => {})
      })
      expect([code, result.status]).toEqual([code, 'passed'])
      expect(result.media[0]).toMatchObject({
        verdict: 'not-available',
        reason: `stopRecording: refused (${code})`
      })
    }

    fake({ faults: { stopRecording: 'PEER_UNAVAILABLE' } })
    const fault = await media(async ctx => {
      await ctx.recordScreen('phone', 'clip', async () => {})
    })
    expect(fault).toMatchObject({
      status: 'harness-error',
      reason: 'stopRecording: refused (PEER_UNAVAILABLE)'
    })
  })

  it('fails on a recording answered with a bare 501, which is no refusal of the phone', async () => {
    device.startRecording = async () => {
      throw MasonError.fromResponse(501, '<html>gateway</html>')
    }
    const result = await media(async ctx => {
      await ctx.recordScreen('phone', 'clip', async () => {})
    })
    expect(result.status).toBe('harness-error')
  })

  it('fetches the recording by its name when the stop gives no path', async () => {
    device.stopRecording = async () =>
      stepResult('stopRecording', { data: { bytes: 4 } })
    const result = await media(async ctx => {
      await ctx.recordScreen('phone', 'clip', async () => {})
    })
    expect(result.status).toBe('passed')
    expect(device.steps()).toEqual([
      'startRecording clip',
      'artifact recordings/clip.mp4'
    ])
  })

  /** Lets every pending callback and promise run. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 50; ++i) {
      await new Promise(resolve => setImmediate(resolve))
    }
  }

  it('runs fn while the stream reads, and waits for both', async () => {
    fake({ holdStream: true })
    let done = false
    const running = media(async ctx => {
      await ctx.streamScreen('phone', 'live', { seconds: 5 }, async () => {
        await ctx.device('phone').tapOn({ text: 'Home' })
      })
    }).finally(() => {
      done = true
    })
    await settle()
    // fn's tap ran while the stream was still pending, and nothing ended:
    expect(device.steps()).toEqual(['stream', 'tapOn Home'])
    expect(device.log[0].params).toEqual({ seconds: 5 })
    expect(done).toBe(false)
    device.releaseStream()
    const result = await running
    expect(result.status).toBe('passed')
    expect(readFileSync(join(dir, 'run', 'live.mp4'))).toEqual(Buffer.from(MP4))

    fake({ holdStream: true })
    done = false
    const thrown = media(async ctx => {
      await ctx.streamScreen('phone', 'live', { seconds: 5 }, async () => {
        await ctx.device('phone').tapOn({ text: 'Gone' })
      })
    }).finally(() => {
      done = true
    })
    await settle()
    // fn failed at once, and the stream is still awaited:
    expect(done).toBe(false)
    device.releaseStream()
    expect((await thrown).status).toBe('failed')
    expect(existsSync(join(dir, 'run', 'live.mp4'))).toBe(true)
  })

  it('awaits the stream when fn throws before it returns a promise', async () => {
    fake({ holdStream: true })
    let done = false
    const running = media(async ctx => {
      await ctx.streamScreen('phone', 'live', { seconds: 5 }, () => {
        throw MasonError.of('COMMAND_FAILED', 'thrown at once')
      })
    }).finally(() => {
      done = true
    })
    await settle()
    expect(done).toBe(false)
    device.releaseStream()
    expect(await running).toMatchObject({
      status: 'failed',
      reason: 'thrown at once (COMMAND_FAILED)'
    })
    expect(existsSync(join(dir, 'run', 'live.mp4'))).toBe(true)
  })

  it("keeps fn's failure when saving the stream fails too", async () => {
    // A folder where the file goes makes the save fail:
    mkdirSync(join(dir, 'run', 'live.mp4'), { recursive: true })
    const failed = await media(async ctx => {
      await ctx.streamScreen('phone', 'live', { seconds: 1 }, async () => {
        await ctx.device('phone').tapOn({ text: 'Gone' })
      })
    })
    expect(failed).toMatchObject({
      status: 'failed',
      reason: 'Gone is not visible (COMMAND_FAILED)'
    })
    expect(failed.media[0]).toMatchObject({ verdict: 'not-available' })
    expect(failed.media[0].reason).toMatch(/^Saving live\.mp4: /)

    // After a good fn, the save's failure is the harness's:
    fake()
    const unsaved = await media(async ctx => {
      await ctx.streamScreen('phone', 'live', { seconds: 1 }, async () => {})
    })
    expect(unsaved.status).toBe('harness-error')
    expect(unsaved.reason).toMatch(/^Saving live\.mp4: /)
  })

  it("keeps the stream's reason when both it and fn fail", async () => {
    fake({ faults: { stream: 'PEER_UNAVAILABLE' } })
    const result = await media(async ctx => {
      await ctx.streamScreen('phone', 'live', { seconds: 1 }, async () => {
        await ctx.device('phone').tapOn({ text: 'Gone' })
      })
    })
    expect(result).toMatchObject({
      status: 'failed',
      reason: 'Gone is not visible (COMMAND_FAILED)'
    })
    expect(result.media).toEqual([
      {
        name: 'live',
        role: 'phone',
        kind: 'stream',
        verdict: 'not-available',
        reason: 'stream: refused (PEER_UNAVAILABLE)'
      }
    ])
  })

  it('records a refused capture as not available and fails nothing', async () => {
    fake({
      refuseRecording: 'COMMAND_FAILED',
      refuseStream: 'CAPTURE_UNAVAILABLE'
    })
    const result = await media(async ctx => {
      await ctx.recordScreen('phone', 'clip', async () => {
        await ctx.device('phone').back()
      })
      await ctx.streamScreen('phone', 'live', { seconds: 1 }, async () => {})
    })
    expect(result.status).toBe('passed')
    expect(device.steps()).toEqual(['startRecording clip', 'back', 'stream'])
    expect(result.media).toEqual([
      {
        name: 'clip',
        role: 'phone',
        kind: 'recording',
        verdict: 'not-available',
        reason: 'no capture (COMMAND_FAILED)'
      },
      {
        name: 'live',
        role: 'phone',
        kind: 'stream',
        verdict: 'not-available',
        reason: 'no capture (CAPTURE_UNAVAILABLE)'
      }
    ])
  })

  it('is a harness error for a device fault, a bad name or a reused one', async () => {
    fake({ faults: { stream: 'PEER_UNAVAILABLE' } })
    const fault = await media(async ctx => {
      await ctx.streamScreen('phone', 'live', { seconds: 1 }, async () => {})
    })
    expect(fault).toMatchObject({
      status: 'harness-error',
      reason: 'stream: refused (PEER_UNAVAILABLE)'
    })

    fake()
    const slash = await media(async ctx => {
      await ctx.recordScreen('phone', 'a/b', async () => {})
    })
    expect(slash.reason).toBe(
      'Media name "a/b" must be letters, digits, _ or -'
    )
    const twice = await media(async ctx => {
      await ctx.recordScreen('phone', 'a', async () => {})
      await ctx.streamScreen('phone', 'a', { seconds: 1 }, async () => {})
    })
    expect(twice.reason).toBe('Media a is used twice in this scenario')
    const still = await media(async ctx => {
      await ctx.streamScreen('phone', 'b', { seconds: 0 }, async () => {})
    })
    expect(still.reason).toBe('Stream b needs a positive seconds')
  })
})

describe('the tour', () => {
  const TOUR_GOLDENS = ['settings-scrolled']

  /** A fake iPhone that signs in and lists the hello world's wallets. */
  const tourDevice = (): FakeDevice => {
    const fakeDevice = makeFakeDevice({
      screen: [
        'Welcome to\nFinancial Freedom',
        'Already have an account? Sign in',
        'Username',
        'usernameFormField.textInput',
        'Password',
        'passwordFormField.textInput'
      ],
      bounds: { x: 0, y: 0, width: 500, height: 1000 },
      foreground: APP,
      aiVerdicts: ['pass', 'pass'],
      screenshot: screenImage()
    })
    const launch = fakeDevice.launchApp
    fakeDevice.launchApp = async params => {
      accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
      return await launch(params)
    }
    const press = fakeDevice.pressKey
    fakeDevice.pressKey = async params => {
      const out = await press(params)
      fakeDevice.screen.splice(
        0,
        fakeDevice.screen.length,
        'Assets',
        'My Bitcoin',
        'My Ethereum'
      )
      return out
    }
    return fakeDevice
  }

  it("fails after the first checkpoint when the CLI does not list the world's wallets", async () => {
    device = tourDevice()
    const { cli, calls } = makeFakeCli({
      ...HELLO_CLI_ANSWERS,
      'currency-wallets': { currencyWallets: [{ name: 'My Bitcoin' }] }
    })
    const result = await runScenario(
      tour,
      'tour',
      handoff(),
      { ...makeLive(device), cli },
      { control, e2eDir }
    )
    expect(result).toMatchObject({
      status: 'failed',
      reason: 'edge-cli lists ["My Bitcoin"], without My Ethereum'
    })
    // The app was checked first, on its own requests to the stack:
    expect(result.checkpoints?.map((c: { id: string }) => c.id)).toEqual([
      'wallets-listed'
    ])
    expect(calls.map(call => call.args[0])).toEqual([
      'engine-config',
      'login-with-password',
      'wait-for-all-wallets',
      'currency-wallets'
    ])
  })

  for (const platform of ['ios', 'android'] as const) {
    for (const mode of ['unpinned', 'pinned', 'default e2e dir'] as const) {
      const pinned = mode === 'pinned'
      it(`uses every device tool, in order, on a recording ${platform} fake, ${mode}`, async () => {
        const appId = platform === 'ios' ? APP : 'test.edge.android'
        const keys = TOUR_GOLDENS.map(id =>
          goldenKey(
            'platform/devices/tour',
            'tour',
            id,
            platform === 'ios'
              ? IPHONE
              : {
                  ...IPHONE,
                  deviceClass: 'android-phone',
                  model: 'Pixel6Pro',
                  os: 'android',
                  osMajor: 16
                }
          )
        )
        if (pinned) for (const key of keys) pin(key, screenImage())
        const pinsRead = jest.spyOn(fs, 'existsSync')
        device = makeFakeDevice({
          screen: [
            'Welcome to\nFinancial Freedom',
            'Already have an account? Sign in',
            'Username',
            'usernameFormField.textInput',
            'Password',
            'passwordFormField.textInput'
          ],
          bounds: { x: 0, y: 0, width: 500, height: 1000 },
          // My Bitcoin's row three quarters down the screen:
          boundsOf: {
            'walletListRow.My Bitcoin.BTC': {
              x: 0,
              y: 700,
              width: 500,
              height: 100
            }
          },
          foreground: appId,
          aiVerdicts: ['pass', 'pass'],
          screenshot: screenImage()
        })
        const launch = device.launchApp
        device.launchApp = async params => {
          accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
          return await launch(params)
        }
        const press = device.pressKey
        device.pressKey = async params => {
          const out = await press(params)
          device.screen.splice(
            0,
            device.screen.length,
            'Assets',
            'My Bitcoin',
            'My Ethereum',
            'walletListRow.My Bitcoin.BTC',
            'walletListRow.My Bitcoin.BTC.send',
            'walletListRow.My Bitcoin.BTC.send.menu',
            'walletListRow.My Ethereum.ETH',
            'sideMenuButton',
            'Close drawer',
            'Settings',
            'Clear Logs',
            'chevronBack'
          )
          return out
        }
        const tourCli = makeFakeCli()
        const result = await runScenario(
          tour,
          'tour',
          platform === 'ios'
            ? handoff()
            : handoff({
                devices: {
                  phone: {
                    id: 'device-2',
                    deviceClass: 'android-phone',
                    lease: 'lease-2',
                    model: 'Pixel6Pro',
                    os: 'android',
                    osMajor: 16,
                    attach: {}
                  }
                },
                apps: { 'edge-android': appId }
              }),
          { ...makeLive(device), cli: tourCli.cli },
          // The runner passes no e2eDir, so the pins come from this checkout:
          mode === 'default e2e dir' ? { control } : { control, e2eDir }
        )
        if (mode === 'default e2e dir') {
          // harness.ts's join(__dirname, '..'), this checkout's e2e/: each
          // golden checkpoint looks there for its OS-major pin.
          const read = pinsRead.mock.calls
            .map(([path]) => String(path))
            .filter(path => path.endsWith('.sha256'))
          const committed = (key: string): string =>
            join(__dirname, '..', 'goldens', 'edge', `${key}.sha256`)
          pinsRead.mockRestore()
          const first = keys.findIndex(key => fs.existsSync(committed(key)))
          if (first >= 0) {
            // A committed pin with no image handed is refused at once; the
            // goldens before it, with no pin, were read and left unbaselined:
            expect(read).toEqual(keys.slice(0, first + 1).map(committed))
            expect(result.status).toBe('blocked')
            expect(result.reason).toContain(keys[first])
            return
          }
          expect(read).toEqual(
            keys.map(key =>
              join(__dirname, '..', 'goldens', 'edge', `${key}.sha256`)
            )
          )
          expect(keys).toEqual(
            TOUR_GOLDENS.map(
              id =>
                `platform/devices/tour#tour/${id}-${
                  platform === 'ios'
                    ? 'ios-phone-iPhone15-100x200-ios26'
                    : 'android-phone-Pixel6Pro-100x200-android16'
                }`
            )
          )
        }
        // Without pins the goldens wait for an accept run:
        expect(result).toMatchObject(
          pinned
            ? { status: 'passed' }
            : {
                status: 'unbaselined',
                reason: 'unbaselined: settings-scrolled'
              }
        )
        const used = new Set(device.log.map(c => c.command))
        for (const tool of [
          'killApp',
          'launchApp',
          'tapOn',
          'inputText',
          'pressKey',
          'swipe',
          'scroll',
          'scrollUntilVisible',
          'assertVisible',
          'assertNotVisible',
          'assertWithAI',
          'startRecording',
          'stopRecording',
          'waitForAnimationToEnd',
          // An iPhone's driver has no back; the header's chevron goes back there:
          ...(platform === 'android' ? ['back'] : []),
          'screenshot',
          'hierarchy',
          'foregroundApp',
          'artifact',
          'stream'
        ]) {
          expect([tool, used.has(tool)]).toEqual([tool, true])
        }
        expect(used.has('back')).toBe(platform === 'android')
        expect(used.has('assertScreenshot')).toBe(false)
        const order = [
          `killApp ${appId}`,
          `launchApp ${appId}`,
          'tapOn Already have an account? Sign in',
          'tapOn usernameFormField.textInput',
          'inputText fixture-user',
          'tapOn passwordFormField.textInput',
          'inputText fixture-pass',
          'pressKey Enter',
          'tapOn Assets',
          'assertNotVisible Already have an account? Sign in',
          'assertWithAI A wallet list with a Bitcoin wallet named My Bitcoin and an Ethereum wallet below it, and no error message; notification cards may cover part of the list',
          'startRecording tour-swipe',
          'swipe',
          'assertVisible walletListRow.My Bitcoin.BTC.send',
          'assertVisible walletListRow.My Bitcoin.BTC.send.menu',
          'swipe',
          'waitForAnimationToEnd',
          'stopRecording tour-swipe',
          'stream',
          'tapOn sideMenuButton',
          'assertVisible Close drawer',
          'tapOn Settings',
          'scrollUntilVisible Clear Logs',
          'scroll DOWN',
          'scroll DOWN',
          'waitForAnimationToEnd',
          'scroll UP',
          platform === 'android' ? 'back' : 'tapOn chevronBack',
          'assertWithAI The wallet list is on screen again'
        ]
        const steps = device.steps()
        let at = -1
        for (const step of order) {
          const next = steps.indexOf(step, at + 1)
          expect([step, next > at]).toEqual([step, true])
          at = next
        }
        // Each field got its own value, typed into its own input:
        expect(device.inputs).toEqual([
          { field: 'usernameFormField.textInput', text: 'fixture-user' },
          { field: 'passwordFormField.textInput', text: 'fixture-pass' }
        ])
        // Across the row's centre, 750, from 80% to 40% of its width:
        const swipes = device.log.filter(c => c.command === 'swipe')
        expect(swipes.map(c => c.params)).toEqual([
          { startX: 400, startY: 750, endX: 200, endY: 750, duration: 400 },
          { startX: 200, startY: 750, endX: 400, endY: 750, duration: 400 }
        ])
        // The tour's one golden is compared here at the default tolerance,
        // its status bar left out:
        expect(
          result.checkpoints.find(c => c.id === 'settings-scrolled')?.layers
            .golden
        ).toMatchObject(
          pinned
            ? {
                key: keys[0],
                verdict: 'passed',
                differingPixels: 0,
                maxDifferingPercent: 0.1
              }
            : { key: keys[0], verdict: 'unbaselined' }
        )
        const golden = pinned ? 'passed' : 'unbaselined'
        expect(result.checkpoints.map(c => [c.id, c.status])).toEqual([
          ['wallets-listed', 'passed'],
          ['wallet-row-actions', 'passed'],
          ['settings-scrolled', golden],
          ['back-home', 'passed']
        ])
        expect(result.media.map(m => [m.name, m.verdict])).toEqual([
          ['tour-swipe', 'saved'],
          ['tour-stream', 'saved']
        ])
        // After the app's first checkpoint, the CLI checks its plugins are
        // on, signs in as the world's account, its password in a variable,
        // lists its wallets and signs out:
        expect(tourCli.calls).toEqual([
          { args: ['engine-config'], env: {} },
          {
            args: ['login-with-password', '--username=fixture-user'],
            env: { EDGE_CLI_PASSWORD: 'fixture-pass' }
          },
          { args: ['wait-for-all-wallets'], env: {} },
          { args: ['currency-wallets'], env: {} },
          { args: ['logout'], env: {} }
        ])
        for (const file of ['tour-swipe.mp4', 'tour-stream.mp4']) {
          expect(existsSync(join(dir, 'run', file))).toBe(true)
        }
      })
    }
  }
})
