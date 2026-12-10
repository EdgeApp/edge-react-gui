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

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import {
  type FakeDevice,
  type FakeDeviceOptions,
  makeFakeDevice,
  MP4,
  PNG
} from '../test/fakeDevice'
import {
  INFO_HOST,
  makeE2eDir,
  makeHandoff,
  writeGolden,
  writePin
} from '../test/handoff'
import tour from '../tests/platform/devices/tour.e2e'
import type { CheckpointOptions, EdgeE2eContext } from './context'
import type { ControlClient } from './control'
import { DeviceError } from './device'
import type { EdgeE2eSpec } from './e2eSpec'
import { goldenKey } from './goldens'
import { type Handoff, runScenario } from './harness'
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
    { mason: { attach: async () => device } },
    { control, e2eDir }
  )
}

/** Commits a key's pin and hands its image, as the runner would have fetched it. */
function pin(key: string): string {
  writePin(e2eDir, key, PNG)
  return writeGolden(join(dir, 'pinned'), key, PNG)
}

const KEY = goldenKey(
  'platform/devices/probe',
  'go',
  'here',
  'ios-phone',
  'ios',
  26
)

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
  control = {
    health: async () => ({ active: true, units: {} }),
    restoreWorld: async () => ({ restored: {} }),
    find: async () => [],
    createApiKey: async () => {},
    deleteApiKey: async () => {},
    serverLog: async (unit, since = 0) => {
      const from = since === 'end' ? accessLog.length : since
      return { unit, from, to: accessLog.length, text: accessLog.slice(from) }
    }
  }
})
afterEach(() => {
  jest.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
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

  it('passes on any error that is not a step failure, unchanged', async () => {
    const reset = Object.assign(new Error('socket hang up'), {
      code: 'ECONNRESET'
    })
    for (const [error, status] of [
      [reset, 'harness-error'],
      [new DeviceError('PEER_UNAVAILABLE', 'hub gone'), 'harness-error'],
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
      { mason: { attach: async () => device } },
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
  it('passes at and below maxDifferingPercent, with the mask and the candidate', async () => {
    const reference = pin(KEY)
    fake({ screen: ['Home', 'balance'], compares: [99.9] })
    const mask = [{ id: 'balance' }]
    const result = await checkpoint({ golden: { mask } })
    expect(result.status).toBe('passed')
    const call = device.log.find(c => c.command === 'assertScreenshot')
    expect(call?.params).toEqual({
      path: reference,
      mask,
      requireBaseline: true,
      captureOut: `goldens/${KEY}.png`,
      thresholdPercentage: 99.9
    })
    expect(result.checkpoints[0].layers.golden).toMatchObject({
      key: KEY,
      verdict: 'passed',
      maxDifferingPercent: 0.1,
      candidate: `goldens/${KEY}.png`
    })
    expect(result.checkpoints[0].layers.golden?.differingPercent).toBeCloseTo(
      0.1
    )
    // Fetched by its outputs name, never by Mason's host path:
    expect(device.steps()).toContain(
      `artifact outputs/3f2a91c0/goldens/${KEY}.png`
    )
    expect(readFileSync(join(dir, 'run', 'goldens', `${KEY}.png`))).toEqual(
      Buffer.from(MP4)
    )
  })

  it('fails above it, at the end of the run, after the next checkpoint ran', async () => {
    pin(KEY)
    pin(
      goldenKey('platform/devices/probe', 'go', 'there', 'ios-phone', 'ios', 26)
    )
    fake({ compares: [99.5, 100] })
    const result = await runScenario(
      spec(async ctx => {
        accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
        await ctx.checkpoint('here', {
          golden: { maxDifferingPercent: 0.3, reason: 'a clock' }
        })
        await ctx.checkpoint('there', { golden: {} })
      }),
      'go',
      handoff(),
      { mason: { attach: async () => device } },
      { control, e2eDir }
    )
    expect(result.status).toBe('failed')
    expect(exitCodeFor(result.status)).toBe(1)
    expect(result.reason).toBe('failed: here')
    expect(result.checkpoints.map(c => c.status)).toEqual(['failed', 'passed'])
    expect(result.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      maxDifferingPercent: 0.3,
      reason: 'screenshot mismatch'
    })
    expect(result.checkpoints[0].layers.golden?.differingPercent).toBeCloseTo(
      0.5
    )
    // The candidate an accept needs most, fetched from the failed step:
    expect(device.steps()).toContain(
      `artifact outputs/3f2a91c0/goldens/${KEY}.png`
    )
    expect(readFileSync(join(dir, 'run', 'goldens', `${KEY}.png`))).toEqual(
      Buffer.from(MP4)
    )
  })

  it('is unbaselined with no pin, without asking Mason', async () => {
    const unpinned = await checkpoint({ golden: {} })
    expect(unpinned.status).toBe('unbaselined')
    expect(exitCodeFor(unpinned.status)).toBe(4)
    expect(unpinned.checkpoints[0].layers.golden?.verdict).toBe('unbaselined')
    expect(device.steps()).not.toContain('assertScreenshot')
    // The checkpoint's own screenshot is the candidate:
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
      { mason: { attach: async () => device } },
      { control, e2eDir }
    )
    expect(noDir.status).toBe('unbaselined')
    expect(device.log.map(c => c.command)).not.toContain('assertScreenshot')
  })

  it("keys the golden by the role's OS major, each major its own pin", async () => {
    const ios27 = goldenKey(
      'platform/devices/probe',
      'go',
      'here',
      'ios-phone',
      'ios',
      27
    )
    const onIos = async (osMajor: number): Promise<RunResult> => {
      fake()
      const base = handoff().devices.phone
      return await runScenario(
        spec(async ctx => {
          accessLog += `{"request":{"host":"${INFO_HOST}"}}\n`
          await ctx.checkpoint('here', { golden: {} })
        }),
        'go',
        handoff({ devices: { phone: { ...base, osMajor } } }),
        { mason: { attach: async () => device } },
        { control, e2eDir }
      )
    }

    // An iOS 27 phone with only the iOS 26 pin is a new golden, not a mismatch:
    const ios26Image = pin(KEY)
    const unbaselined = await onIos(27)
    expect(unbaselined.status).toBe('unbaselined')
    expect(unbaselined.checkpoints[0].layers.golden).toMatchObject({
      key: ios27,
      verdict: 'unbaselined'
    })
    expect(device.log.map(c => c.command)).not.toContain('assertScreenshot')

    // With both pinned, the same spec reads a different pin on each major:
    writePin(e2eDir, ios27, Buffer.from('an iOS 27 golden'))
    const ios27Image = writeGolden(
      join(dir, 'pinned'),
      ios27,
      Buffer.from('an iOS 27 golden')
    )
    const references: Record<number, unknown> = {}
    for (const major of [26, 27]) {
      const result = await onIos(major)
      expect([major, result.status]).toEqual([major, 'passed'])
      expect(result.checkpoints[0].layers.golden?.key).toBe(
        major === 26 ? KEY : ios27
      )
      references[major] = device.log.find(
        c => c.command === 'assertScreenshot'
      )?.params
    }
    expect(references[26]).toMatchObject({ path: ios26Image })
    expect(references[27]).toMatchObject({ path: ios27Image })
  })

  it('is a harness error when Mason has no baseline for a pinned key', async () => {
    pin(KEY)
    fake({ compares: ['BASELINE_MISSING'] })
    const missing = await checkpoint({ golden: {} })
    expect(missing).toMatchObject({
      status: 'harness-error',
      reason: `golden ${KEY} is pinned but Mason has no baseline for it`
    })
    expect(device.log.map(c => c.command)).toContain('assertScreenshot')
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

  it('fails a size change or a step with no numbers, naming why', async () => {
    pin(KEY)
    fake({ compares: ['SIZE_MISMATCH'] })
    const resized = await checkpoint({ golden: {} })
    expect(resized.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      reason: 'SIZE_MISMATCH'
    })

    // The fake fails the step as Mason does, the mask's element off screen:
    fake()
    const masked = await checkpoint({ golden: { mask: [{ id: 'balance' }] } })
    expect(masked.status).toBe('failed')
    expect(masked.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      reason: 'mask element balance not found'
    })
    expect(masked.checkpoints[0].problems).toEqual([
      `golden ${KEY}: mask element balance not found`
    ])
    // A step that kept no capture leaves the checkpoint's own screenshot:
    expect(device.steps().some(step => step.startsWith('artifact'))).toBe(false)
    expect(readFileSync(join(dir, 'run', 'goldens', `${KEY}.png`))).toEqual(
      Buffer.from(PNG)
    )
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
      { mason: { attach: async () => device } },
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

  it('keeps the verdict when the capture cannot be fetched, with no candidate', async () => {
    pin(KEY)
    fake({ faults: { artifact: 'PEER_UNAVAILABLE' } })
    const passed = await checkpoint({ golden: {} })
    expect(passed.status).toBe('passed')
    expect(passed.checkpoints[0].layers.golden).toMatchObject({
      key: KEY,
      verdict: 'passed',
      candidateMissing: 'artifact: PEER_UNAVAILABLE'
    })
    expect(passed.checkpoints[0].layers.golden?.candidate).toBeUndefined()

    pin(KEY)
    fake({ compares: [90], faults: { artifact: 'PEER_UNAVAILABLE' } })
    const failed = await checkpoint({ golden: {} })
    expect(failed.status).toBe('failed')
    expect(failed.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      candidateMissing: 'artifact: PEER_UNAVAILABLE'
    })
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

  it('is a harness error when Mason itself fails the compare', async () => {
    pin(KEY)
    fake({ faults: { assertScreenshot: 'PEER_UNAVAILABLE' } })
    const result = await checkpoint({ golden: {} })
    expect(result).toMatchObject({
      status: 'harness-error',
      reason: `Checkpoint here, golden ${KEY}: assertScreenshot: PEER_UNAVAILABLE`
    })
    // result.json names the checkpoint that stopped, and why:
    expect(result.checkpoints[0]).toMatchObject({
      id: 'here',
      status: 'failed',
      layers: {
        golden: {
          key: KEY,
          verdict: 'failed',
          reason: 'assertScreenshot: PEER_UNAVAILABLE'
        }
      }
    })
  })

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
    device.assertWithAI = async () => ({ data: { verdict: 'maybe' } })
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
      reason: 'Checkpoint here, AI check: assertWithAI: PEER_UNAVAILABLE'
    })
    expect(faulted.checkpoints[0]).toMatchObject({
      status: 'failed',
      problems: ['AI check stopped: assertWithAI: PEER_UNAVAILABLE']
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
    return await runScenario(
      spec(go),
      'go',
      handoff(),
      { mason: { attach: async () => device } },
      { control, e2eDir }
    )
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
        throw new DeviceError('COMMAND_FAILED', 'row is not visible')
      })
    })
    expect(thrown).toMatchObject({
      status: 'failed',
      reason: 'row is not visible'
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
          throw new DeviceError('COMMAND_FAILED', 'row is not visible')
        })
      })
      expect(result).toMatchObject({
        status: 'failed',
        reason: 'row is not visible'
      })
      expect(result.media[0].verdict).toBe('not-available')
      reasons.push(result.media[0].reason)
    }
    expect(reasons).toEqual([
      'stopRecording: PEER_UNAVAILABLE',
      'artifact: CAPTURE_UNAVAILABLE'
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
        reason: `stopRecording: ${code}`
      })
    }

    fake({ faults: { stopRecording: 'PEER_UNAVAILABLE' } })
    const fault = await media(async ctx => {
      await ctx.recordScreen('phone', 'clip', async () => {})
    })
    expect(fault).toMatchObject({
      status: 'harness-error',
      reason: 'stopRecording: PEER_UNAVAILABLE'
    })
  })

  it('fetches the recording by its name when the stop gives no path', async () => {
    device.stopRecording = async () => ({ data: { bytes: 4 } })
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
        throw new DeviceError('COMMAND_FAILED', 'thrown at once')
      })
    }).finally(() => {
      done = true
    })
    await settle()
    expect(done).toBe(false)
    device.releaseStream()
    expect(await running).toMatchObject({
      status: 'failed',
      reason: 'thrown at once'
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
      reason: 'Gone is not visible'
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
      reason: 'Gone is not visible'
    })
    expect(result.media).toEqual([
      {
        name: 'live',
        role: 'phone',
        kind: 'stream',
        verdict: 'not-available',
        reason: 'stream: PEER_UNAVAILABLE'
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
        await ctx.device('phone').back({})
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
        reason: 'no capture'
      },
      {
        name: 'live',
        role: 'phone',
        kind: 'stream',
        verdict: 'not-available',
        reason: 'no capture'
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
      reason: 'stream: PEER_UNAVAILABLE'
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
  const TOUR_GOLDENS = ['welcome', 'settings-scrolled']

  for (const platform of ['ios', 'android'] as const) {
    for (const mode of ['unpinned', 'pinned', 'default e2e dir'] as const) {
      const pinned = mode === 'pinned'
      it(`uses every device tool, in order, on a recording ${platform} fake, ${mode}`, async () => {
        const appId = platform === 'ios' ? APP : 'test.edge.android'
        const deviceClass = platform === 'ios' ? 'ios-phone' : 'android-phone'
        const keys = TOUR_GOLDENS.map(id =>
          goldenKey(
            'platform/devices/tour',
            'tour',
            id,
            deviceClass,
            platform,
            platform === 'ios' ? 26 : 16
          )
        )
        const images = pinned ? keys.map(pin) : []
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
          aiVerdicts: ['pass', 'pass']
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
                    os: 'android',
                    osMajor: 16
                  }
                },
                apps: { 'edge-android': appId }
              }),
          { mason: { attach: async () => device } },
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
                `platform/devices/tour#tour/${id}-${deviceClass}-${
                  platform === 'ios' ? 'ios26' : 'android16'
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
                reason: 'unbaselined: welcome, settings-scrolled'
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
          ...(pinned ? ['assertScreenshot'] : []),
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
        expect(used.has('assertScreenshot')).toBe(pinned)
        const order = [
          `killApp ${appId}`,
          `launchApp ${appId}`,
          ...(pinned ? [`assertScreenshot ${images[0]}`] : []),
          'tapOn Already have an account? Sign in',
          'tapOn usernameFormField.textInput',
          'inputText fixture-user',
          'tapOn passwordFormField.textInput',
          'inputText fixture-pass',
          'pressKey Enter',
          'tapOn Assets',
          'assertNotVisible Already have an account? Sign in',
          'assertWithAI A wallet list shows two wallets, My Bitcoin and My Ethereum, and no error message',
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
          ...(pinned ? [`assertScreenshot ${images[1]}`] : []),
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
        // The tour's tolerance reaches Mason, in order, with no masks:
        const compares = device.log.filter(
          c => c.command === 'assertScreenshot'
        )
        expect(compares.map(c => c.params)).toEqual(
          pinned
            ? [
                {
                  path: images[0],
                  requireBaseline: true,
                  captureOut: `goldens/${keys[0]}.png`,
                  thresholdPercentage: 99.5
                },
                {
                  path: images[1],
                  requireBaseline: true,
                  captureOut: `goldens/${keys[1]}.png`,
                  thresholdPercentage: 99.5
                }
              ]
            : []
        )
        const golden = pinned ? 'passed' : 'unbaselined'
        expect(result.checkpoints.map(c => [c.id, c.status])).toEqual([
          ['welcome', golden],
          ['wallets-listed', 'passed'],
          ['wallet-row-actions', 'passed'],
          ['settings-scrolled', golden],
          ['back-home', 'passed']
        ])
        expect(result.media.map(m => [m.name, m.verdict])).toEqual([
          ['tour-swipe', 'saved'],
          ['tour-stream', 'saved']
        ])
        for (const file of ['tour-swipe.mp4', 'tour-stream.mp4']) {
          expect(existsSync(join(dir, 'run', file))).toBe(true)
        }
      })
    }
  }
})
