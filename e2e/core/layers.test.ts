/**
 * @jest-environment node
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import {
  type FakeDevice,
  type FakeDeviceOptions,
  makeFakeDevice,
  MP4,
  PNG
} from '../test/fakeDevice'
import tour from '../tests/platform/devices/tour.e2e'
import type { CheckpointOptions, EdgeE2eContext } from './context'
import type { ControlClient } from './control'
import { DeviceError } from './device'
import type { EdgeE2eSpec } from './e2eSpec'
import { goldenKey } from './goldens'
import { type Handoff, HARNESS_VERSION, runScenario } from './harness'
import { exitCodeFor, type RunResult } from './result'

const INFO_HOST = 'info.p01.example.com'
const APP = 'test.edge.ios'

let dir: string
let device: FakeDevice
let accessLog: string
let control: ControlClient

function handoff(over: Partial<Handoff> = {}): Handoff {
  return {
    version: HARNESS_VERSION,
    devices: {
      phone: { id: 'device-1', deviceClass: 'ios-phone', lease: 'lease-1' }
    },
    apps: { 'edge-ios': APP },
    stack: {
      name: 'p01',
      hosts: {
        login: 'https://login.p01.example.com',
        sync: 'https://sync.p01.example.com',
        info: `https://${INFO_HOST}`,
        control: 'https://control.p01.example.com'
      },
      control: { url: 'https://control.p01.example.com', token: 'tok' },
      commits: {}
    },
    composition: {},
    fixtures: { hello: join(dir, 'hello') },
    goldens: { dir: join(dir, 'pinned'), stage: 'paul_e2eHarness' },
    runDir: join(dir, 'run'),
    ...over
  }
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
    { control }
  )
}

/** Writes the pinned image the runner would have fetched for a key. */
function pin(key: string): string {
  const path = join(dir, 'pinned', `${key}.png`)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, PNG)
  return path
}

const KEY = goldenKey('platform/devices/probe', 'go', 'here', 'ios-phone')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'layers-test-'))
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
})

describe('the golden layer', () => {
  it('passes at and below maxDifferingPercent, with the mask and the candidate', async () => {
    const reference = pin(KEY)
    fake({ compares: [99.9] })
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
    pin(goldenKey('platform/devices/probe', 'go', 'there', 'ios-phone'))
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
      { control }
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
  })

  it('is unbaselined with no pin, or when Mason answers BASELINE_MISSING', async () => {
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
      { control }
    )
    expect(noDir.status).toBe('unbaselined')

    pin(KEY)
    fake({ compares: ['BASELINE_MISSING'] })
    const missing = await checkpoint({ golden: {} })
    expect(missing.status).toBe('unbaselined')
    expect(missing.reason).toBe('unbaselined: here')
  })

  it('fails a size change or a step with no numbers, naming why', async () => {
    pin(KEY)
    fake({ compares: ['SIZE_MISMATCH'] })
    const resized = await checkpoint({ golden: {} })
    expect(resized.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      reason: 'SIZE_MISMATCH'
    })

    fake({ compares: [{ fail: 'mask element balance not found' }] })
    const masked = await checkpoint({ golden: { mask: [{ id: 'balance' }] } })
    expect(masked.status).toBe('failed')
    expect(masked.checkpoints[0].layers.golden).toMatchObject({
      verdict: 'failed',
      reason: 'mask element balance not found'
    })
    expect(masked.checkpoints[0].problems).toEqual([
      `golden ${KEY}: mask element balance not found`
    ])
  })

  it('is a harness error when Mason itself fails the compare', async () => {
    pin(KEY)
    fake({ faults: { assertScreenshot: 'PEER_UNAVAILABLE' } })
    const result = await checkpoint({ golden: {} })
    expect(result).toMatchObject({
      status: 'harness-error',
      reason: 'assertScreenshot: PEER_UNAVAILABLE'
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
      { control }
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

  it('starts the stream before fn, waits for both and writes the bytes', async () => {
    const result = await media(async ctx => {
      await ctx.streamScreen('phone', 'live', { seconds: 5 }, async () => {
        await ctx.device('phone').tapOn({ text: 'Home' })
      })
    })
    expect(result.status).toBe('passed')
    expect(device.steps()).toEqual(['stream', 'tapOn Home'])
    expect(device.log[0].params).toEqual({ seconds: 5 })
    expect(readFileSync(join(dir, 'run', 'live.mp4'))).toEqual(Buffer.from(MP4))

    fake()
    const thrown = await media(async ctx => {
      await ctx.streamScreen('phone', 'live', { seconds: 5 }, async () => {
        await ctx.device('phone').tapOn({ text: 'Gone' })
      })
    })
    expect(thrown.status).toBe('failed')
    expect(existsSync(join(dir, 'run', 'live.mp4'))).toBe(true)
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
  for (const platform of ['ios', 'android'] as const) {
    it(`uses every device tool, in order, on a recording ${platform} fake`, async () => {
      const appId = platform === 'ios' ? APP : 'test.edge.android'
      device = makeFakeDevice({
        screen: [
          'Welcome to\nFinancial Freedom',
          'Already have an account? Sign in',
          'Username',
          'Password'
        ],
        bounds: { x: 0, y: 0, width: 500, height: 1000 },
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
                  lease: 'lease-2'
                }
              },
              apps: { 'edge-android': appId }
            }),
        { mason: { attach: async () => device } },
        { control }
      )
      // No pins yet: the goldens wait for the gate's accept run.
      expect(result).toMatchObject({
        status: 'unbaselined',
        reason: 'unbaselined: wallets-listed, settings-scrolled'
      })
      const used = new Set(device.log.map(c => c.command))
      for (const tool of [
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
      const order = [
        'tapOn Already have an account? Sign in',
        'tapOn Username',
        'tapOn Password',
        'pressKey Enter',
        'tapOn Assets',
        'assertNotVisible Already have an account? Sign in',
        'assertWithAI A wallet list shows two wallets, My Bitcoin and My Ethereum, and no error message',
        'startRecording tour-swipe',
        'stopRecording tour-swipe',
        'stream',
        'tapOn sideMenuButton',
        'tapOn Settings',
        'scrollUntilVisible Clear Logs',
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
      const swipes = device.log.filter(c => c.command === 'swipe')
      expect(swipes.map(c => c.params)).toEqual([
        { start: '60%, 50%', end: '40%, 50%', duration: 400 },
        { start: '40%, 50%', end: '60%, 50%', duration: 400 }
      ])
      expect(result.checkpoints.map(c => [c.id, c.status])).toEqual([
        ['wallets-listed', 'unbaselined'],
        ['wallet-row-actions', 'passed'],
        ['settings-scrolled', 'unbaselined'],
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
})
