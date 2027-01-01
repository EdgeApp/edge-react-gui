/**
 * @jest-environment node
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MasonError } from '@edge.app/mason'
import type { TapOnParams } from '@edge.app/mason-types/testing'
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { signInWithPassword } from '../rigs/login'
import { tapFirm, tapOneOf, whole } from '../rigs/tap'
import { closeRow, openRowActions } from '../rigs/walletList'
import { readWorld } from '../stack/world'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import { SPEND_COMMANDS } from './cliCalls'
import { type EdgeE2eContext, makeContext, STANDING_WALLET } from './context'
import { findInHierarchy, hierarchyTexts } from './device'
import { appInFront, errorTexts, pointedAt } from './invariants'
import { lintText, lintTree } from './lint'
import { BlockedError, HarnessError } from './result'
import { lintSteps } from './stepLint'
import {
  findSpecFiles,
  specIdFor,
  validateSpec,
  validateTree
} from './validate'
import { isSecretWorld, type WorldSpec } from './worlds'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'parts-test-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('invariants', () => {
  const screen = {
    text: 'Assets',
    children: [{ text: 'Error: network down' }, { text: 'Oops! Something' }]
  }

  it('finds error texts, and none on a clean screen', () => {
    expect(errorTexts(screen)).toEqual([
      'Error: network down',
      'Oops! Something'
    ])
    expect(errorTexts({ children: [{ text: 'My Bitcoin' }] })).toEqual([])
    expect(errorTexts({ text: 'Errors are rare' })).toEqual([])
  })

  it('knows when the app is in front', () => {
    expect(appInFront(screen, undefined, 'test.app')).toBe(true)
    expect(appInFront({ children: [{ id: 'x' }] }, undefined, 'test.app')).toBe(
      false
    )
    // Asked, the device's answer decides, whatever the screen shows:
    expect(appInFront(screen, 'test.launcher', 'test.app')).toBe(false)
    expect(appInFront({}, 'test.app', 'test.app')).toBe(true)
  })

  it("finds the app's request to a stack host in Caddy's JSON access log", () => {
    const urls = [
      'https://login.p01.example.com',
      'https://info.p01.example.com',
      'https://sync.p01.example.com'
    ]
    expect(
      pointedAt('{"request":{"host":"login.p01.example.com"}}\n', urls)
    ).toBe(true)
    // Node's requests are the harness's or the CLI engine's, never the app's:
    for (const agent of [
      'node-fetch/1.0 (+https://github.com/bitinn/node-fetch)',
      'node',
      'undici'
    ]) {
      expect(
        pointedAt(
          `{"request":{"host":"login.p01.example.com","headers":{"User-Agent":["${agent}"]}}}\n`,
          urls
        )
      ).toBe(false)
    }
    expect(
      pointedAt(
        '{"request":{"host":"sync.p01.example.com","headers":{"User-Agent":["okhttp/4.12.0"]}}}\n',
        urls
      )
    ).toBe(true)
    // A line that is not Caddy's JSON names no request:
    expect(pointedAt('GET login.p01.example.com /v2/login\n', urls)).toBe(false)
    // A cleared app's first traffic is info, before any sign-in:
    expect(
      pointedAt('{"request":{"host":"info.p01.example.com"}}\n', urls)
    ).toBe(true)
    expect(
      pointedAt('{"request":{"host":"login.p02.example.com"}}\n', urls)
    ).toBe(false)
    expect(pointedAt('', urls)).toBe(false)
  })
})

describe('device helpers', () => {
  it('walks the hierarchy', () => {
    const tree = {
      children: [
        {
          text: 'a',
          children: [
            { id: 'deep', bounds: { x: 0, y: 0, width: 2, height: 2 } }
          ]
        },
        { text: 'b' }
      ]
    }
    expect(hierarchyTexts(tree)).toEqual(['a', 'b'])
    expect(findInHierarchy(tree, { id: 'deep' })?.bounds?.width).toBe(2)
    expect(findInHierarchy(tree, { text: 'b' })).toEqual({ text: 'b' })
    expect(findInHierarchy(tree, { text: 'nope' })).toBeUndefined()
  })
})

describe('makeContext', () => {
  const ios = makeFakeDevice()
  const android = makeFakeDevice()
  const parts = {
    devices: {
      left: { device: ios, deviceClass: 'ios-phone' as const },
      right: { device: android, deviceClass: 'android-phone' as const }
    },
    apps: { 'edge-ios': 'test.ios' },
    accounts: [
      {
        role: 'user',
        username: 'u',
        password: 'p',
        pin: '1',
        ipValidation: 'bypass' as const,
        loginId: 'eA==',
        loginIds: [],
        repos: [],
        wallets: []
      }
    ],
    stack: {
      name: 'p01',
      hosts: { login: 'l', sync: 's', info: 'i', control: 'c' },
      control: {} as any
    },
    declaredSecrets: ['partner', 'absent'],
    secrets: { partner: 'secret-value' },
    checkpoint: async () => {},
    recordScreen: async () => {},
    streamScreen: async () => {},
    runDir: '/run',
    log: () => {}
  }

  it('answers declared secrets only', () => {
    const ctx = makeContext(parts)
    expect(ctx.secret('partner')).toBe('secret-value')
    expect(() => ctx.secret('other')).toThrow(
      new HarnessError("Secret other is not in the spec's secrets")
    )
    expect(() => ctx.secret('absent')).toThrow(
      new BlockedError('No secret absent')
    )
    expect(ctx.runDir).toBe('/run')
  })

  it('finds devices, platforms, apps and accounts by role', () => {
    const ctx = makeContext(parts)
    expect(ctx.device('left')).toBe(ios)
    expect(ctx.platform('right')).toBe('android')
    expect(ctx.app('left')).toBe('test.ios')
    expect(ctx.app('edge-ios')).toBe('test.ios')
    expect(ctx.account('user').username).toBe('u')
    expect(() => ctx.device()).toThrow(
      'Name the device role: this scenario has left, right'
    )
    expect(() => ctx.device('middle')).toThrow(HarnessError)
    expect(() => ctx.app('right')).toThrow(BlockedError)
    expect(() => ctx.account('admin')).toThrow(HarnessError)
    expect(() => ctx.device()).toThrow(HarnessError)
    expect(() => ctx.app('right')).toThrow('No app id for edge-android')
    expect(() => ctx.account('admin')).toThrow(
      'No world account with role admin'
    )
  })

  it('takes the only device when no role is named', () => {
    const ctx = makeContext({ ...parts, devices: { only: parts.devices.left } })
    expect(ctx.device()).toBe(ios)
    expect(ctx.platform()).toBe('ios')
  })

  it('answers the composition, or none', () => {
    expect(makeContext(parts).composition).toEqual({})
    const composition = { 'edge-exchange-plugins': 'abc123' }
    expect(makeContext({ ...parts, composition }).composition).toBe(composition)
  })

  describe('ctx.standingKeys', () => {
    const standing = {
      walletId: 'standing-1',
      name: STANDING_WALLET,
      transactions: 7
    }
    const withCli = (): {
      ctx: EdgeE2eContext
      ran: string[]
      asked: string[]
    } => {
      const ran: string[] = []
      const asked: string[] = []
      const ctx = makeContext({
        ...parts,
        cli: {
          run: async args => {
            ran.push(args[0])
            return { code: 0, stdout: '', stderr: '' }
          }
        },
        standingKeys: async walletType => {
          asked.push(walletType)
          return standing
        }
      })
      return { ctx, ran, asked }
    }

    it('passes the type on and answers what the runner answered', async () => {
      const { ctx, asked } = withCli()
      expect(await ctx.standingKeys('wallet:litecoin')).toBe(standing)
      expect(asked).toEqual(['wallet:litecoin'])
    })

    it('needs cli: true, and a runner member', async () => {
      await expect(
        makeContext({
          ...parts,
          standingKeys: async () => standing
        }).standingKeys('wallet:bitcoin')
      ).rejects.toThrow(
        new HarnessError("ctx.standingKeys needs the spec's cli: true")
      )
      await expect(
        makeContext({
          ...parts,
          cli: { run: async () => ({ code: 0, stdout: '', stderr: '' }) }
        }).standingKeys('wallet:bitcoin')
      ).rejects.toThrow(new HarnessError('The runner gave no standing keys'))
    })

    it('leaves ctx.cli passing a spend on until it is called', async () => {
      const { ctx, ran } = withCli()
      await ctx.cli(['spend', '--wallet-id=w'])
      expect(ran).toEqual(['spend'])
    })

    it('has ctx.cli refuse every spending command once it is called, and pass the rest', async () => {
      const { ctx, ran } = withCli()
      await ctx.standingKeys('wallet:bitcoin')
      for (const command of SPEND_COMMANDS) {
        await expect(ctx.cli([command, '--wallet-id=w'])).rejects.toThrow(
          new HarnessError(
            `ctx.cli: ${command} spends, and nothing is sent from a standing wallet`
          )
        )
      }
      await ctx.cli(['save-tx-metadata', '--wallet-id=w'])
      expect(ran).toEqual(['save-tx-metadata'])
    })

    it('refuses spending from the moment it is called, before it answers', async () => {
      let answer = (): void => {}
      const ran: string[] = []
      const ctx = makeContext({
        ...parts,
        cli: {
          run: async args => {
            ran.push(args[0])
            return { code: 0, stdout: '', stderr: '' }
          }
        },
        standingKeys: async () =>
          await new Promise(resolve => {
            answer = () => {
              resolve(standing)
            }
          })
      })
      const taking = ctx.standingKeys('wallet:bitcoin')
      await expect(ctx.cli(['spend-max'])).rejects.toThrow(HarnessError)
      answer()
      await taking
      expect(ran).toEqual([])
    })
  })
})

describe('tapFirm', () => {
  it('retries once, then taps the centre of the element', async () => {
    const twice = makeFakeDevice({ screen: ['Go'], tapFailures: { Go: 1 } })
    await tapFirm(twice, { text: 'Go' })
    expect(twice.steps()).toEqual(['tapOn Go', 'tapOn Go'])

    const stuck = makeFakeDevice({
      elements: [
        { id: 'field', bounds: { x: 10, y: 20, width: 100, height: 41 } }
      ],
      tapFailures: { field: 2 }
    })
    await tapFirm(stuck, { id: 'field' })
    expect(stuck.steps()).toEqual([
      'tapOn field',
      'tapOn field',
      'hierarchy',
      'tapOn 60, 41'
    ])
  })

  it('finds a whole-label text in the hierarchy by its inner text', async () => {
    const bounds = { x: 10, y: 20, width: 100, height: 41 }
    const key = (text: string): { text: string; bounds: typeof bounds } => ({
      text,
      bounds
    })
    const stuck = makeFakeDevice({
      elements: [key('3')],
      tapFailures: { '^3$': 2 }
    })
    await tapFirm(stuck, { text: '^3$' })
    expect(stuck.steps()).toEqual([
      'tapOn ^3$',
      'tapOn ^3$',
      'hierarchy',
      'tapOn 60, 41'
    ])

    // Any other regular expression is no text the hierarchy can hold:
    const pattern = makeFakeDevice({
      elements: [key('3'), key('3.')],
      tapFailures: { '^3.$': 2 }
    })
    await expect(tapFirm(pattern, { text: '^3.$' })).rejects.toThrow(
      'tap on ^3.$ changed nothing'
    )
  })

  it('gives no fallback to a relational selector', async () => {
    const sheet = makeFakeDevice({
      elements: [
        { text: 'Cancel', bounds: { x: 0, y: 0, width: 10, height: 10 } }
      ],
      tapFailures: { Cancel: 2 }
    })
    await expect(
      tapFirm(sheet, { text: 'Cancel', below: { text: 'Some sheet' } })
    ).rejects.toThrow('tap on Cancel changed nothing')
    expect(sheet.steps()).toEqual(['tapOn Cancel', 'tapOn Cancel'])
  })

  it('gives up when the hierarchy has no such element', async () => {
    const missing = makeFakeDevice({ tapFailures: { ghost: 2 } })
    await expect(tapFirm(missing, { text: 'ghost' })).rejects.toThrow(
      'tap on ghost changed nothing'
    )
  })

  it('falls back for an id that carries its own timeout', async () => {
    const stuck = makeFakeDevice({
      elements: [
        { id: 'field', bounds: { x: 10, y: 20, width: 100, height: 41 } }
      ],
      tapFailures: { field: 2 }
    })
    await tapFirm(stuck, { id: 'field', timeout: 5000 })
    expect(stuck.steps()).toEqual([
      'tapOn field',
      'tapOn field',
      'hierarchy',
      'tapOn 60, 41'
    ])
  })

  it('never sends a tap again after a device fault', async () => {
    for (const fails of [0, 1]) {
      const faulty = makeFakeDevice({ screen: ['Go'] })
      let taps = 0
      faulty.tapOn = async () => {
        if (taps++ < fails) throw MasonError.of('COMMAND_FAILED', 'missed')
        throw MasonError.of('PEER_UNAVAILABLE', 'hub gone')
      }
      await expect(tapFirm(faulty, { text: 'Go' })).rejects.toThrow('hub gone')
      expect([fails, taps]).toEqual([fails, fails + 1])
      expect(faulty.steps()).toEqual([])
    }
  })
})

describe('tapOneOf', () => {
  it('taps by text first and moves to the id only when the text is not found', async () => {
    const byText = makeFakeDevice({ screen: ['Sign in'] })
    await tapOneOf(byText, [{ text: 'Sign in' }, { id: 'signIn' }])
    expect(byText.steps()).toEqual(['tapOn Sign in'])

    const byId = makeFakeDevice({ elements: [{ id: 'signIn' }] })
    await tapOneOf(byId, [{ text: 'Sign in' }, { id: 'signIn' }])
    expect(byId.steps()).toEqual([
      'tapOn Sign in',
      'tapOn Sign in',
      'hierarchy',
      'tapOn signIn'
    ])

    const neither = makeFakeDevice()
    await expect(
      tapOneOf(neither, [{ text: 'Sign in' }, { id: 'signIn' }])
    ).rejects.toThrow('signIn is not visible')
  })

  it('stops at a device fault, sending the tap once', async () => {
    const faulty = makeFakeDevice()
    let taps = 0
    faulty.tapOn = async () => {
      ++taps
      throw MasonError.of('PEER_UNAVAILABLE', 'hub gone')
    }
    await expect(
      tapOneOf(faulty, [{ text: 'a' }, { id: 'b' }])
    ).rejects.toThrow('hub gone')
    expect(taps).toBe(1)
  })

  it('stops at a network error the runner rethrew, sending the tap once', async () => {
    const reset = makeFakeDevice()
    let taps = 0
    reset.tapOn = async () => {
      ++taps
      throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    }
    await expect(tapOneOf(reset, [{ text: 'a' }, { id: 'b' }])).rejects.toThrow(
      'read ECONNRESET'
    )
    expect(taps).toBe(1)
  })

  it('stops at a TypeError from the first selector, tapping no other', async () => {
    const broken = makeFakeDevice({ screen: ['b'] })
    const tapped: unknown[] = []
    broken.tapOn = async value => {
      const { text, id } = value as TapOnParams
      tapped.push(text ?? id)
      throw new TypeError('hierarchy is malformed')
    }
    await expect(
      tapOneOf(broken, [{ text: 'a' }, { id: 'b' }])
    ).rejects.toThrow(TypeError)
    expect(tapped).toEqual(['a'])
  })
})

describe('signInWithPassword', () => {
  function phone(screen: string[]): FakeDevice {
    return makeFakeDevice({
      screen: ['Already have an account? Sign in', ...screen],
      labelsDoNotFocus: true
    })
  }
  const parts = (device: FakeDevice): Parameters<typeof makeContext>[0] => ({
    devices: { phone: { device, deviceClass: 'ios-phone' } },
    apps: {},
    accounts: [],
    stack: {
      name: 'p01',
      hosts: { login: 'l', sync: 's', info: 'i', control: 'c' },
      control: {} as any
    },
    declaredSecrets: [],
    secrets: {},
    checkpoint: async () => {},
    recordScreen: async () => {},
    streamScreen: async () => {},
    runDir: dir,
    log: () => {}
  })

  it("types into each field's input, where a label tap would not focus it", async () => {
    const device = phone([
      'Username',
      'usernameFormField.textInput',
      'Password',
      'passwordFormField.textInput'
    ])
    await signInWithPassword(makeContext(parts(device)), {
      username: 'u',
      password: 'p'
    })
    expect(device.inputs).toEqual([
      { field: 'usernameFormField.textInput', text: 'u' },
      { field: 'passwordFormField.textInput', text: 'p' }
    ])
    expect(device.steps()).toEqual([
      'tapOn Already have an account? Sign in',
      'tapOn usernameFormField.textInput',
      'inputText u',
      'tapOn passwordFormField.textInput',
      'inputText p',
      'pressKey Enter'
    ])
  })

  it('never taps a label: a missing input fails as a step, typing nothing', async () => {
    const device = phone(['Username', 'Password'])
    await expect(
      signInWithPassword(makeContext(parts(device)), {
        username: 'u',
        password: 'p'
      })
    ).rejects.toMatchObject({
      code: 'COMMAND_FAILED',
      message: 'usernameFormField.textInput is not visible (COMMAND_FAILED)'
    })
    expect(device.inputs).toEqual([])
    expect(device.steps()).not.toContain('tapOn Username')
  })
})

describe('the wallet row swipe', () => {
  const ROW = 'walletListRow.My Bitcoin.BTC'

  function rowContext(device: FakeDevice): EdgeE2eContext {
    return makeContext({
      devices: { phone: { device, deviceClass: 'android-phone' } },
      apps: {},
      accounts: [],
      stack: {
        name: 'p01',
        hosts: { login: 'l', sync: 's', info: 'i', control: 'c' },
        control: {} as any
      },
      declaredSecrets: [],
      secrets: {},
      checkpoint: async () => {},
      recordScreen: async () => {},
      streamScreen: async () => {},
      runDir: dir,
      log: () => {}
    })
  }

  it("swipes across the row's centre, at the row's own pixels on a Pixel", async () => {
    // A real Pixel's row: its centre is at 951 + 281 / 2 = 1091.5, and 80%
    // and 40% of its width from its left edge are 24 + 825.6 and 24 + 412.8:
    const pixel = makeFakeDevice({
      screen: [ROW],
      boundsOf: { [ROW]: { x: 24, y: 951, width: 1032, height: 281 } }
    })
    const ctx = rowContext(pixel)
    await openRowActions(ctx, 'My Bitcoin', 'BTC')
    await closeRow(ctx, 'My Bitcoin', 'BTC')
    expect(pixel.steps()).toEqual([
      `assertVisible ${ROW}`,
      'hierarchy',
      'swipe',
      `assertVisible ${ROW}`,
      'hierarchy',
      'swipe',
      'waitForAnimationToEnd'
    ])
    expect(
      pixel.log.filter(c => c.command === 'swipe').map(c => c.params)
    ).toEqual([
      { startX: 850, startY: 1092, endX: 437, endY: 1092, duration: 400 },
      { startX: 437, startY: 1092, endX: 850, endY: 1092, duration: 400 }
    ])
  })

  it("drags an iPhone's row far enough to open it, short of firing Send", async () => {
    // The BTC row on the iPhone 13 Pro, in points, as Mason's hierarchy and
    // swipe both measure it (measured at the gate):
    const iphone = makeFakeDevice({
      screen: [ROW],
      boundsOf: { [ROW]: { x: 9, y: 340, width: 372, height: 105 } }
    })
    const ctx = rowContext(iphone)
    await openRowActions(ctx, 'My Bitcoin', 'BTC')
    await closeRow(ctx, 'My Bitcoin', 'BTC')
    const swipes = iphone.log
      .filter(c => c.command === 'swipe')
      .map(c => c.params as { startX: number; endX: number })
    expect(swipes).toEqual([
      { startX: 307, startY: 393, endX: 158, endY: 393, duration: 400 },
      { startX: 158, startY: 393, endX: 307, endY: 393, duration: 400 }
    ])
    // A row opens past about 80 pt and fires Send by 186 pt (85→35%):
    for (const { startX, endX } of swipes) {
      const drag = Math.abs(startX - endX)
      expect(drag).toBeGreaterThan(80)
      expect(drag).toBeLessThan(186)
    }
  })

  it('is a harness error, with no swipe, when the row has no bounds', async () => {
    const bare = makeFakeDevice({
      screen: [ROW],
      bounds: { x: 0, y: 0, width: 500, height: 1000 }
    })
    await expect(
      openRowActions(rowContext(bare), 'My Bitcoin', 'BTC')
    ).rejects.toThrow(
      new HarnessError(`The hierarchy gives no bounds for the row ${ROW}`)
    )
    expect(bare.steps()).toEqual([`assertVisible ${ROW}`, 'hierarchy'])
  })
})

describe('lint', () => {
  // Built, so this file, which e2e/core's runner rule also reads, imports no runner:
  const RUNNER = ['run', 'ner'].join('')
  it('rejects each banned shape', () => {
    const cases: Array<[string, string]> = [
      ["import { exec } from 'node:child_process'", 'node-import'],
      ["import fs from 'fs'", 'node-import'],
      ["const os = require('os')", 'node-import'],
      ["import { makeEdgeContext } from 'edge-core-js'", 'edge-core-js'],
      ["import { readWorld } from '../../stack/world'", 'stack-import'],
      ["import { buildWorld } from '../../core/worlds'", 'node-tooling-import'],
      [
        "import { openNodeContext } from '../core/edgeNode'",
        'node-tooling-import'
      ],
      [
        "import { buildWorld } from '../../core/worlds.ts'",
        'node-tooling-import'
      ],
      ["import { main } from '../../cli'", 'node-tooling-import'],
      [`import { loadSpec } from '../../${RUNNER}/load'`, 'runner-import'],
      [`import type { Handoff } from '../${RUNNER}/harness'`, 'runner-import'],
      [`const cli = require('../../../e2e/${RUNNER}/cli')`, 'runner-import'],
      ["import core from 'edge-core-js/lib/node/index.js'", 'edge-core-js'],
      ["const sim = '0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d'", 'device-id'],
      ["const sim = '0A1B2C3D-4E5F-6A7B-8C9D-0E1F2A3B4C5D'", 'device-id'],
      ['const key = process.env.KEY', 'process-env'],
      ["const key = process['env'].KEY", 'process-env'],
      ['const { env } = process', 'process-env'],
      ["import { env } from 'node:process'", 'node-import'],
      ["const p = (globalThis as any)['process']", 'process-alias'],
      ['const p = (globalThis as typeof global).process', 'process-alias'],
      [
        'const p = (globalThis as unknown as { process: { env: unknown } }).process',
        'process-alias'
      ],
      ['const g = globalThis', 'process-alias'],
      ["const host = 'edge.app'", 'hostname'],
      ["import { connect } from 'node:tls'", 'node-import'],
      ["import dns from 'dns'", 'node-import'],
      ["import { Worker } from 'node:worker_threads'", 'node-import'],
      ["const host = 'login.example.com'", 'hostname'],
      ["const local = 'localhost'", 'hostname'],
      ["const ip = '192.0.2.7'", 'ip'],
      ["const url = 'http://192.0.2.7:8090/health'", 'hostname'],
      ['const a = process?.env?.HOME', 'process-env'],
      ['const p = process', 'process-alias'],
      ['read(process)', 'process-alias'],
      ["const cp = require ('child_process')", 'node-import'],
      ["import {\n  readFileSync\n} from\n  'node:fs'", 'node-import'],
      ['const options = { port: 8090 }', 'port'],
      ["const target = 'stack:8090'", 'port'],
      ["const udid = 'ABCDEF01-0123456789ABCDEF'", 'device-id'],
      ["const serial = 'R5CT12ABCDE'", 'device-id'],
      ["const app = 'co.edgesecure.app'", 'app-id'],
      ["const path = '~/git/thing'", 'home-path'],
      ["const path = '/home/ann/thing'", 'home-path'],
      ["const path = '/Users/ann/thing'", 'home-path'],
      // A home under another root, in a URL, or inside longer text:
      ["const path = '/mnt/home/ann/thing'", 'home-path'],
      ["const path = '/srv/nfs-1/home/ann'", 'home-path'],
      ['const path = `$' + '{root}/mnt/home/ann`', 'home-path'],
      ["const url = 'file:///home/ann'", 'home-path'],
      ["const url = 'file://nas/home/ann'", 'home-path'],
      ["const target = 'nas:/export/home/ann'", 'home-path'],
      ["const flag = '--dir=/var/home/ann'", 'home-path'],
      ["const command = 'cd /var/home/ann'", 'home-path'],
      ['// Kept in /var/home/ann', 'home-path'],
      // A relative path that starts with a dot, or a path with no quote:
      ["const path = '../home/ann'", 'home-path'],
      ["const path = './home/ann'", 'home-path'],
      ['// navigation/home/shortcuts', 'home-path'],
      ["import type { Stats } from 'node:fs'", 'node-import'],
      ['const { env: e } = process', 'process-env'],
      ['const p = globalThis.process', 'process-alias'],
      ["const os = await import('node:os')", 'node-import'],
      ["import http from 'node:http'", 'node-import'],
      ["import { request } from 'https'", 'node-import'],
      ["import { connect } from 'node:http2'", 'node-import'],
      ["import dgram from 'dgram'", 'node-import'],
      // Typed into the app, a host is no selector's text:
      [
        "await device.inputText({ text: 'https://login.edge.app' })",
        'hostname'
      ],
      ["await device.inputText({ text: 'login.edge.app' })", 'hostname'],
      ["await device.inputText({ text: '192.0.2.7' })", 'ip'],
      [
        "await device.openLink({ link: 'x', text: 'login.edge.app' })",
        'hostname'
      ]
    ]
    for (const [line, rule] of cases) {
      expect(lintText('x.ts', line).map(v => v.rule)).toContain(rule)
    }
  })

  it('lets plain navigation through', () => {
    const clean = [
      "import { launchCleared } from '../../../rigs/launch'",
      "await ctx.checkpoint('wallets-listed', { expect: [{ text: 'My Bitcoin' }] })",
      "const appId = ctx.app('phone')",
      "await device.tapOn({ id: 'usernameFormField' })",
      // Visible text may mention a domain or hold a version:
      "await device.assertVisible({ text: 'Visit edge.app for help' })",
      "await device.assertVisible({ text: 'Version 4.21.0.1' })",
      // A selector's own value is visible text or an element id:
      "await device.assertVisible({ text: 'edge.app' })",
      "await device.tapOn({ textContains: 'support.edge.app' })",
      "await device.tapOn({ id: 'BTC2024ABCD' })",
      "await device.assertVisible({ 'text': 'edge.app' })",
      'const t = globalThis.setTimeout',
      "ctx.log('the process starts')",
      // A spec's id may hold a folder named home:
      "id: 'navigation/home/shortcuts',",
      "const key = 'navigation/home/shortcuts#everyTile'",
      'const id = `my-app/deep/home/shortcuts`'
    ]
    for (const line of clean) expect(lintText('x.ts', line)).toEqual([])
  })

  it('walks tests and rigs, with line numbers', () => {
    mkdirSync(join(dir, 'tests', 'a'), { recursive: true })
    mkdirSync(join(dir, 'rigs'))
    mkdirSync(join(dir, 'core'))
    writeFileSync(join(dir, 'tests', 'a', 'b.e2e.ts'), 'ok\nprocess.env.X\n')
    writeFileSync(join(dir, 'rigs', 'r.ts'), "import 'node:net'\n")
    writeFileSync(join(dir, 'rigs', 'm.mts'), 'process.env.Y\n')
    writeFileSync(join(dir, 'rigs', 'n.mjs'), 'process.env.Z\n')
    writeFileSync(join(dir, 'rigs', 'o.cjs'), "require('node:os')\n")
    writeFileSync(join(dir, 'rigs', 'notes.md'), 'process.env')
    writeFileSync(join(dir, 'core', 'c.ts'), 'process.env.FINE_HERE')
    // e2e/core is held to the runner rule alone:
    writeFileSync(
      join(dir, 'core', 'd.ts'),
      `import 'node:fs'\nimport { main } from '../${RUNNER}/cli'\n`
    )
    expect(lintTree(dir)).toEqual([
      {
        file: join('tests', 'a', 'b.e2e.ts'),
        line: 2,
        rule: 'process-env',
        text: 'process.env'
      },
      {
        file: join('rigs', 'm.mts'),
        line: 1,
        rule: 'process-env',
        text: 'process.env'
      },
      {
        file: join('rigs', 'n.mjs'),
        line: 1,
        rule: 'process-env',
        text: 'process.env'
      },
      {
        file: join('rigs', 'o.cjs'),
        line: 1,
        rule: 'node-import',
        text: "require('node:os'"
      },
      {
        file: join('rigs', 'r.ts'),
        line: 1,
        rule: 'node-import',
        text: "import 'node:net'"
      },
      {
        file: join('core', 'd.ts'),
        line: 2,
        rule: 'runner-import',
        text: `from '../${RUNNER}/cli'`
      }
    ])
    expect(lintTree(join(dir, 'none'))).toEqual([])
  })
})

describe('validate', () => {
  const phone = (cls: string, role = 'phone'): object => ({
    role,
    needs: { class: cls },
    simulator: 'never'
  })
  const good = {
    id: 'cat/feature/thing',
    title: 'A thing',
    kind: 'e2e',
    covers: ['src/thing.ts'],
    surfaces: { 'ios-app': { devices: [phone('ios-phone')] } },
    stack: 'isolated',
    world: 'fixture',
    apps: ['edge-ios'],
    fixtures: ['w'],
    minutes: 2,
    scenarios: { go: async () => {} }
  }

  function writeTree(): string {
    const file = join(dir, 'tests', 'cat', 'feature', 'thing.e2e.ts')
    mkdirSync(join(dir, 'tests', 'cat', 'feature'), { recursive: true })
    writeFileSync(file, '')
    mkdirSync(join(dir, 'fixtures', 'worlds', 'w'), { recursive: true })
    writeFileSync(join(dir, 'fixtures', 'worlds', 'w', 'world.ts'), '')
    writeFileSync(join(dir, 'fixtures', 'worlds', 'w', 'accounts.json'), '{}')
    return file
  }
  const loaders = {
    spec: () => good,
    world: () => ({ accounts: [{ role: 'user' }] })
  }

  it('names spec ids from their paths', () => {
    const file = writeTree()
    expect(findSpecFiles(dir)).toEqual([file])
    expect(specIdFor(dir, file)).toBe('cat/feature/thing')
    expect(findSpecFiles(join(dir, 'none'))).toEqual([])
  })

  it("lets a commit through as one of a spec's builds, and nowhere else", () => {
    const commit = '2cbcbead805589e1998a74088fd7449a6b74f9d8'
    const rules = (text: string): string[] =>
      lintText('a.e2e.ts', text).map(({ rule }) => rule)
    expect(rules(`builds: { app: '${commit}', upgrade: 'run' }`)).toEqual([])
    expect(rules(`builds: {\n  app: 'run',\n  old: '${commit}'\n}`)).toEqual([])
    for (const text of [
      `const udid = '${commit}'`,
      `builds: { app: 'run' }, udid: '${commit}'`,
      `builds: { app: '0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d' }`
    ]) {
      expect(rules(text)).toEqual(['device-id'])
    }
  })

  it('checks the builds a spec names', () => {
    const file = writeTree()
    const problemsOf = (builds: unknown): string[] =>
      validateSpec({ ...good, builds }, file, dir, loaders)
    expect(problemsOf(undefined)).toEqual([])
    expect(problemsOf({ app: 'run', upgrade: 'a'.repeat(40) })).toEqual([])
    for (const list of [['run'], 'run'])
      expect(problemsOf(list)).toEqual([
        'builds must map names to run or a commit'
      ])
    expect(
      problemsOf({ short: 'abc1234', branch: 'develop', none: null })
    ).toEqual(
      ['short', 'branch', 'none'].map(
        name => `builds.${name} must be run or a full 40-digit commit`
      )
    )
    const notAName =
      'builds has a name that is not a letter followed by letters and digits: '
    expect(
      problemsOf({ 'old-one': 'run', '': 'run', '2nd': 'run', v2: 'run' })
    ).toEqual(['old-one', '', '2nd'].map(name => notAName + name))
  })

  it("checks each scenario's stack options", () => {
    const file = writeTree()
    expect(
      validateSpec(
        { ...good, stackOptions: { go: { push: 'deliver' } } },
        file,
        dir,
        loaders
      )
    ).toEqual([])
    expect(
      validateSpec({ ...good, stackOptions: { go: {} } }, file, dir, loaders)
    ).toEqual([])
    expect(
      validateSpec({ ...good, stackOptions: 'deliver' }, file, dir, loaders)
    ).toEqual(['stackOptions must map scenarios to options'])
    expect(
      validateSpec(
        {
          ...good,
          stackOptions: {
            gone: { push: 'deliver' },
            go: { push: 'loud', size: 'large' }
          }
        },
        file,
        dir,
        loaders
      )
    ).toEqual([
      'stackOptions names no scenario gone',
      'stackOptions.go has no option size',
      'stackOptions.go.push must be capture or deliver'
    ])
    expect(
      validateSpec({ ...good, stackOptions: { go: null } }, file, dir, loaders)
    ).toEqual(['stackOptions.go must be an object'])
    // A list is not a map, at either level:
    expect(
      validateSpec({ ...good, stackOptions: ['deliver'] }, file, dir, loaders)
    ).toEqual(['stackOptions must map scenarios to options'])
    expect(
      validateSpec({ ...good, stackOptions: { go: [] } }, file, dir, loaders)
    ).toEqual(['stackOptions.go must be an object'])
    // A name every object inherits is no scenario:
    expect(
      validateSpec(
        { ...good, stackOptions: { toString: {}, constructor: {} } },
        file,
        dir,
        loaders
      )
    ).toEqual([
      'stackOptions names no scenario toString',
      'stackOptions names no scenario constructor'
    ])
  })

  it('checks the world kind and the funds mark, and the CLI they need', () => {
    const file = writeTree()
    const problemsOf = (over: object): string[] =>
      validateSpec({ ...good, ...over }, file, dir, loaders)
    expect(problemsOf({ world: undefined })).toEqual([
      'world must be fixture or fresh or secret'
    ])
    expect(problemsOf({ world: 'shared' })).toEqual([
      'world must be fixture or fresh or secret'
    ])
    for (const funds of [false, null, 'yes']) {
      expect(problemsOf({ funds })).toEqual(['funds must be true, or left out'])
    }
    expect(problemsOf({ funds: true })).toEqual(['funds needs cli: true'])
    expect(problemsOf({ world: 'fresh' })).toEqual([
      "world 'fresh' needs cli: true"
    ])
    expect(problemsOf({ world: 'secret', cli: false })).toEqual([
      "world 'secret' needs cli: true",
      "world 'secret' needs fixtures that name secret worlds, and no other world"
    ])
    expect(problemsOf({ world: 'fresh', funds: true, cli: true })).toEqual([])
  })

  it.each(['photos', 'showsKeys'])('checks that %s is a boolean', flag => {
    const file = writeTree()
    const problemsOf = (value: unknown): string[] =>
      validateSpec({ ...good, [flag]: value }, file, dir, loaders)
    expect(problemsOf('yes')).toEqual([`${flag} must be a boolean`])
    expect(problemsOf(true)).toEqual([])
  })

  it("checks one figure of minutes, or each scenario's own", () => {
    const file = writeTree()
    const two = { go: async () => {}, stop: async () => {} }
    const problemsOf = (minutes: unknown): string[] =>
      validateSpec({ ...good, scenarios: two, minutes }, file, dir, loaders)
    expect(problemsOf({ go: 2, stop: 0.5 })).toEqual([])
    for (const minutes of [undefined, null, '5', -1, NaN, Infinity]) {
      expect(problemsOf(minutes)).toEqual(['minutes must be positive'])
    }
    expect(problemsOf([2, 3])).toEqual([
      'minutes must map scenarios to minutes'
    ])
    expect(problemsOf({ go: 0, gone: 3 })).toEqual([
      'minutes misses scenario stop',
      'minutes.go must be positive',
      'minutes names no scenario gone'
    ])
    // A name every object inherits is no figure:
    expect(
      validateSpec(
        { ...good, scenarios: { toString: async () => {} }, minutes: {} },
        file,
        dir,
        loaders
      )
    ).toEqual(['minutes misses scenario toString'])
  })

  it('accepts a good spec and lists each problem of a bad one', () => {
    const file = writeTree()
    expect(validateSpec(good, file, dir, loaders)).toEqual([])
    expect(validateSpec(null, file, dir, loaders)).toEqual([
      'has no default export spec'
    ])
    const bad = {
      id: 'wrong',
      title: '',
      kind: 'unit',
      covers: [1],
      stack: 'shared',
      secrets: 'key',
      cli: 'yes',
      surfaces: {
        tv: { devices: [] },
        'ios-app': {
          devices: [{ role: '', needs: { class: 'tablet', features: ['gpu'] } }]
        }
      },
      apps: ['edge-web'],
      fixtures: ['missing', 'w'],
      minutes: 0,
      scenarios: { go: 'not a function' }
    }
    expect(
      validateSpec(bad, file, dir, {
        ...loaders,
        world: () => ({ accounts: [] })
      })
    ).toEqual([
      'id must be cat/feature/thing',
      'title is required',
      'kind must be e2e or integration',
      'covers must list globs',
      "stack must be 'isolated'",
      'world must be fixture or fresh or secret',
      'minutes must be positive',
      'secrets must list names',
      'cli must be a boolean',
      'unknown surface tv',
      'tv needs a device',
      'ios-app: a role has no name',
      "ios-app: role ? needs simulator: 'never'",
      'ios-app: role ? has unknown class tablet',
      'ios-app: role ? has an unknown feature',
      'unknown app edge-web',
      'ios-app needs edge-ios in apps',
      'scenario go is no function',
      'fixture missing has no world.ts',
      "fixture w's world.ts declares no accounts"
    ])
    expect(
      validateSpec(
        { ...good, apps: undefined, surfaces: {}, scenarios: {} },
        file,
        dir,
        loaders
      )
    ).toEqual([
      'surfaces must name at least one',
      'apps must be a list',
      'scenarios must name at least one'
    ])
  })

  it('reports wrongly shaped fields instead of throwing', () => {
    const file = writeTree()
    expect(
      validateSpec(
        {
          ...good,
          surfaces: {
            'ios-app': { devices: { role: 'phone' } },
            'android-app': { devices: [null] }
          },
          apps: 'edge-ios',
          fixtures: 'w'
        },
        file,
        dir,
        loaders
      )
    ).toEqual([
      'ios-app: devices must be a list',
      'android-app: a role must be an object',
      'apps must be a list',
      'ios-app needs edge-ios in apps',
      'android-app needs edge-android in apps',
      'fixtures must list world names'
    ])
    const thrown = validateTree(dir, false, {
      ...loaders,
      spec: () => ({
        ...good,
        get covers(): string[] {
          throw new Error('trap')
        }
      })
    })
    expect(thrown.problems).toEqual([
      'tests/cat/feature/thing.e2e.ts: could not be checked: Error: trap'
    ])
  })

  it('checks each device class against its surface, and each role once', () => {
    const file = writeTree()
    expect(
      validateSpec(
        {
          ...good,
          surfaces: {
            'ios-app': {
              devices: [
                phone('android-phone', 'p'),
                phone('ios-phone', 'q'),
                phone('ios-phone', 'q'),
                { role: 'r', needs: { class: 'ios-phone' } }
              ]
            }
          }
        },
        file,
        dir,
        loaders
      )
    ).toEqual([
      'ios-app: role p needs ios-phone or ios-phone-plus, not android-phone',
      'ios-app: role q is named twice',
      "ios-app: role r needs simulator: 'never'"
    ])
  })

  it('lets an iOS role need the larger iPhone, and no Android role', () => {
    const file = writeTree()
    expect(
      validateSpec(
        {
          ...good,
          surfaces: {
            'ios-app': {
              devices: [phone('ios-phone-plus', 'p'), phone('ios-phone', 'q')]
            }
          }
        },
        file,
        dir,
        loaders
      )
    ).toEqual([])
    expect(
      validateSpec(
        {
          ...good,
          apps: ['edge-android'],
          surfaces: {
            'android-app': { devices: [phone('ios-phone-plus', 'p')] }
          }
        },
        file,
        dir,
        loaders
      )
    ).toEqual(['android-app: role p needs android-phone, not ios-phone-plus'])
  })

  it('reports a world.ts that does not load, and goes on', () => {
    const file = writeTree()
    expect(
      validateSpec(good, file, dir, {
        ...loaders,
        world: () => {
          throw new Error('bad world')
        }
      })
    ).toEqual(['fixture w: world.ts does not load: Error: bad world'])
  })

  it('reports an unbuilt world, a spec that does not load, and lint in strict mode', () => {
    const file = writeTree()
    rmSync(join(dir, 'fixtures', 'worlds', 'w', 'accounts.json'))
    writeFileSync(file, 'process.env.X\n')
    const report = validateTree(dir, true, loaders)
    expect(report.specs).toEqual([])
    expect(report.problems).toEqual([
      'tests/cat/feature/thing.e2e.ts: fixture w is not built: run world build',
      'tests/cat/feature/thing.e2e.ts:1: process-env: process.env',
      'manifest.json is stale: run npm run -s e2e -- manifest'
    ])
    const broken = validateTree(dir, false, {
      ...loaders,
      spec: () => {
        throw new Error('syntax')
      }
    })
    expect(broken.problems).toEqual([
      'tests/cat/feature/thing.e2e.ts: does not load: Error: syntax'
    ])
  })

  it('finds no wait, tap or clipboard the step rules refuse in the real tree', () => {
    const e2eDir = join(__dirname, '..')
    expect(lintTree(e2eDir)).toEqual([])
    // The two rigs nearest to what the rules refuse:
    for (const file of ['rigs/launch.ts', 'rigs/tap.ts']) {
      const text = readFileSync(join(e2eDir, file), 'utf8')
      expect(text).toMatch(/setTimeout|point:/)
      expect(lintSteps(file, text)).toEqual([])
    }
  })

  const worldsDir = join(__dirname, '..', 'fixtures', 'worlds')
  // Directories only: Finder leaves a `.DS_Store` there. A secret world's
  // accounts are in its blob.
  const worldNames = readdirSync(worldsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !isSecretWorld(entry.name))
    .map(entry => entry.name)
  it.each(worldNames)(
    'reads the world %s as its world.ts declares it',
    name => {
      const { world }: { world: WorldSpec } = require(join(
        worldsDir,
        name,
        'world.ts'
      ))
      const { accounts, couch } = readWorld(worldsDir, name)
      expect(
        accounts.accounts.map(account => ({
          role: account.role,
          username: account.username,
          password: account.password,
          pin: account.pin,
          ipValidation: account.ipValidation,
          wallets: account.wallets.map(wallet => ({
            type: wallet.type,
            name: wallet.name
          }))
        }))
      ).toEqual(world.accounts)
      // Its own login documents are what a restore writes:
      expect(couch['login-logins'].map(({ _id }) => _id).sort()).toEqual(
        accounts.accounts.flatMap(({ loginIds }) => loginIds).sort()
      )
    }
  )

  it('loads the real specs of this checkout', () => {
    const e2eDir = join(__dirname, '..')
    const report = validateTree(e2eDir, true)
    expect(report.problems).toEqual([])
    const manifest: { scenarios: Array<{ spec: string }> } = JSON.parse(
      readFileSync(join(e2eDir, 'manifest.json'), 'utf8')
    )
    const listed = new Set(manifest.scenarios.map(({ spec }) => spec))
    expect(listed.size).toBeGreaterThan(0)
    expect(report.specs.map(({ spec }) => spec.id).sort()).toEqual(
      [...listed].sort()
    )
  })
})

describe('tapFirm on a whole label', () => {
  const bounds = { x: 10, y: 20, width: 100, height: 40 }

  it('falls back to the bounds of the element with just that label', async () => {
    const device = makeFakeDevice({
      screen: ['^Next$', 'Next'],
      boundsOf: { Next: bounds },
      tapFailures: { '^Next$': 2 }
    })
    await tapFirm(device, { text: '^Next$' })
    expect(device.steps().slice(-1)).toEqual(['tapOn 60, 40'])
  })

  it('knows a label with characters of a pattern in it', async () => {
    const pattern = whole('OK? (1.5)')
    expect(pattern).toBe('^OK\\? \\(1\\.5\\)$')
    const device = makeFakeDevice({
      screen: [pattern, 'OK? (1.5)'],
      boundsOf: { 'OK? (1.5)': bounds },
      tapFailures: { [pattern]: 2 }
    })
    await tapFirm(device, { text: pattern })
    expect(device.steps().slice(-1)).toEqual(['tapOn 60, 40'])
  })

  it('leaves any other pattern without a fallback', async () => {
    const device = makeFakeDevice({
      screen: ['^Next.*$', 'Next'],
      boundsOf: { Next: bounds },
      tapFailures: { '^Next.*$': 2 }
    })
    await expect(tapFirm(device, { text: '^Next.*$' })).rejects.toThrow()
    expect(device.steps()).not.toContain('tapOn 60, 40')
  })
})
