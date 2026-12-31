/**
 * @jest-environment node
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import hello from '../tests/accounts/login/wallets.e2e'
import textInputsLaunch from '../tests/components/textInputs/launch.e2e'
import textInputsTyping from '../tests/components/textInputs/typing.e2e'
import largePhone from '../tests/platform/devices/largePhone.e2e'
import tour from '../tests/platform/devices/tour.e2e'
import servers from '../tests/platform/stack/servers.e2e'
import {
  CLASS_SURFACE,
  classSurface,
  DEVICE_CLASSES,
  type EdgeE2eSpec
} from './e2eSpec'
import {
  CLASS_OS,
  type GoldenDevice,
  goldenKey,
  goldenPinPath,
  listPinKeys,
  parseGoldenKey,
  readGoldenSuite,
  readPin
} from './goldens'
import {
  type Handoff,
  handoffProblem,
  normalizedNeeds,
  pickSurface
} from './harness'
import { checkpointCalls, lintCheckpoints, lintGoldens } from './lint'
import { manifestProblem, renderManifest, writeManifest } from './manifest'
import { globToRegExp, selectScenarios } from './select'
import { validateTree } from './validate'

const IPHONE_15: GoldenDevice = {
  deviceClass: 'ios-phone',
  model: 'iPhone15',
  width: 1178,
  height: 2556,
  os: 'ios',
  osMajor: 26
}
const IPHONE_15_PLUS: GoldenDevice = {
  ...IPHONE_15,
  deviceClass: 'ios-phone-plus',
  model: 'iPhone15Plus',
  width: 1290,
  height: 2796
}
const PIXEL_6_PRO: GoldenDevice = {
  deviceClass: 'android-phone',
  model: 'Pixel6Pro',
  width: 1440,
  height: 3120,
  os: 'android',
  osMajor: 16
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'needs-test-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const E2E_DIR = join(__dirname, '..')
const REPO = join(E2E_DIR, '..')
const SPECS = [
  { file: join(E2E_DIR, 'tests/accounts/login/wallets.e2e.ts'), spec: hello },
  { file: join(E2E_DIR, 'tests/platform/devices/tour.e2e.ts'), spec: tour },
  {
    file: join(E2E_DIR, 'tests/platform/stack/servers.e2e.ts'),
    spec: servers
  },
  {
    file: join(E2E_DIR, 'tests/platform/devices/largePhone.e2e.ts'),
    spec: largePhone
  },
  {
    file: join(E2E_DIR, 'tests/components/textInputs/launch.e2e.ts'),
    spec: textInputsLaunch
  },
  {
    file: join(E2E_DIR, 'tests/components/textInputs/typing.e2e.ts'),
    spec: textInputsTyping
  }
]

const twoSurfaces: EdgeE2eSpec = {
  ...hello,
  secrets: ['partner'],
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'buyer', needs: { class: 'ios-phone' }, simulator: 'never' },
        { role: 'seller', needs: { class: 'ios-phone' }, simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        {
          role: 'buyer',
          needs: { class: 'android-phone', features: [] },
          simulator: 'never'
        }
      ]
    }
  }
}

function handoff(over: Partial<Handoff> = {}): Handoff {
  return {
    devices: {
      buyer: {
        id: 'd1',
        deviceClass: 'ios-phone',
        lease: 'l1',
        model: 'iPhone15',
        os: 'ios',
        osMajor: 26,
        attach: {}
      },
      seller: {
        id: 'd2',
        deviceClass: 'ios-phone',
        lease: 'l2',
        model: 'iPhone15',
        os: 'ios',
        osMajor: 26,
        attach: {}
      }
    },
    apps: { 'edge-ios': 'test.ios' },
    stack: {
      name: 'p01',
      hosts: { login: 'l', sync: 's', info: 'i', control: 'c' },
      control: { url: 'c', token: 't' },
      commits: {}
    },
    composition: {},
    fixtures: { hello: '/restored/hello' },
    secrets: { partner: 'x' },
    runDir: '/run',
    ...over
  }
}

describe('normalizedNeeds', () => {
  it('lists each surface with its roles, app, fixtures and secrets', () => {
    expect(normalizedNeeds(twoSurfaces)).toEqual({
      surfaces: [
        {
          surface: 'ios-app',
          roles: [
            {
              role: 'buyer',
              class: 'ios-phone',
              features: [],
              simulator: 'never'
            },
            {
              role: 'seller',
              class: 'ios-phone',
              features: [],
              simulator: 'never'
            }
          ],
          apps: ['edge-ios']
        },
        {
          surface: 'android-app',
          roles: [
            {
              role: 'buyer',
              class: 'android-phone',
              features: [],
              simulator: 'never'
            }
          ],
          apps: ['edge-android']
        }
      ],
      world: 'fixture',
      funds: false,
      fixtures: ['hello'],
      secrets: ['partner'],
      cli: false,
      photos: false,
      showsKeys: false,
      stack: 'isolated',
      stackOptions: {},
      builds: {},
      minutes: { hello: 7 }
    })
    expect(normalizedNeeds({ ...hello, fixtures: undefined }).fixtures).toEqual(
      []
    )
  })

  it("gives every scenario's own minutes, from one figure or a map", () => {
    const run = async (): Promise<void> => {}
    const two = { ...hello, scenarios: { one: run, two: run } }
    expect(normalizedNeeds({ ...two, minutes: 4 }).minutes).toEqual({
      one: 4,
      two: 4
    })
    const minutes = { two: 7, one: 3 }
    expect(normalizedNeeds({ ...two, minutes }).minutes).toEqual(minutes)
  })

  it('carries the world kind and the funds mark', () => {
    const needs = normalizedNeeds({ ...hello, world: 'fresh', funds: true })
    expect(needs).toMatchObject({ world: 'fresh', funds: true })
  })

  it("passes each scenario's stack options on, a copy of the spec's", () => {
    const stackOptions = { hello: { push: 'deliver' as const } }
    const needs = normalizedNeeds({ ...hello, stackOptions })
    expect(needs.stackOptions).toEqual({ hello: { push: 'deliver' } })
    expect(needs.stackOptions).not.toBe(stackOptions)
  })

  it("passes the spec's builds on, a copy of them", () => {
    const builds = { app: 'run', upgrade: 'a'.repeat(40) }
    const needs = normalizedNeeds({ ...hello, builds })
    expect(needs.builds).toEqual(builds)
    expect(needs.builds).not.toBe(builds)
  })
})

describe('handoffProblem', () => {
  it('names a missing role, app, fixture or secret', () => {
    expect(handoffProblem(twoSurfaces, 'hello', handoff())).toBeUndefined()
    expect(
      handoffProblem(
        twoSurfaces,
        'hello',
        handoff({
          devices: {
            buyer: {
              id: 'd1',
              deviceClass: 'ios-phone',
              lease: 'l',
              model: 'iPhone15',
              os: 'ios',
              osMajor: 26,
              attach: {}
            }
          }
        })
      )
    ).toBe('No device for role seller')
    expect(handoffProblem(twoSurfaces, 'hello', handoff({ apps: {} }))).toBe(
      'No app id for edge-ios'
    )
    expect(
      handoffProblem(twoSurfaces, 'hello', handoff({ fixtures: {} }))
    ).toBe('Fixture hello was not restored')
    expect(
      handoffProblem(twoSurfaces, 'hello', handoff({ secrets: undefined }))
    ).toBe('No secret partner')
    expect(handoffProblem(twoSurfaces, 'nope', handoff())).toBe(
      'accounts/login/wallets has no scenario nope'
    )
  })

  it('names a device whose class does not match', () => {
    expect(
      handoffProblem(
        twoSurfaces,
        'hello',
        handoff({
          surface: 'android-app',
          devices: {
            buyer: {
              id: 'd1',
              deviceClass: 'ios-phone',
              lease: 'l',
              model: 'iPhone15',
              os: 'ios',
              osMajor: 26,
              attach: {}
            }
          }
        })
      )
    ).toBe('Role buyer needs class android-phone, not ios-phone')
  })

  it('checks only the chosen surface', () => {
    // The Android surface needs one buyer; the iOS seller is not asked for:
    expect(
      handoffProblem(
        twoSurfaces,
        'hello',
        handoff({
          surface: 'android-app',
          devices: {
            buyer: {
              id: 'd1',
              deviceClass: 'android-phone',
              lease: 'l',
              model: 'Pixel6Pro',
              os: 'android',
              osMajor: 16,
              attach: {}
            }
          },
          apps: { 'edge-android': 'test.android' }
        })
      )
    ).toBeUndefined()
    expect(
      handoffProblem(
        { ...hello, surfaces: { 'ios-app': hello.surfaces['ios-app'] } },
        'hello',
        handoff({ surface: 'android-app' })
      )
    ).toBe('accounts/login/wallets has no surface android-app')
    expect(handoffProblem({ ...hello, surfaces: {} }, 'hello', handoff())).toBe(
      'accounts/login/wallets has no surface'
    )
    expect(
      pickSurface(twoSurfaces, {
        buyer: {
          id: 'd1',
          deviceClass: 'android-phone',
          lease: 'l',
          model: 'Pixel6Pro',
          os: 'android',
          osMajor: 16,
          attach: {}
        }
      })
    ).toBe('android-app')
  })
})

describe('goldens', () => {
  it('keys, parses and pins a golden on each OS', () => {
    const ios = goldenKey(
      'platform/devices/tour',
      'tour',
      'wallets-listed',
      IPHONE_15
    )
    expect(ios).toBe(
      'platform/devices/tour#tour/wallets-listed-ios-phone-iPhone15-1178x2556-ios26'
    )
    expect(parseGoldenKey(ios)).toEqual({
      specId: 'platform/devices/tour',
      scenario: 'tour',
      checkpoint: 'wallets-listed',
      ...IPHONE_15
    })
    const android = goldenKey(
      'platform/devices/tour',
      'tour',
      'settings-scrolled',
      PIXEL_6_PRO
    )
    expect(android).toBe(
      'platform/devices/tour#tour/settings-scrolled-android-phone-Pixel6Pro-1440x3120-android16'
    )
    expect(parseGoldenKey(android)).toEqual({
      specId: 'platform/devices/tour',
      scenario: 'tour',
      checkpoint: 'settings-scrolled',
      ...PIXEL_6_PRO
    })
    expect(goldenPinPath('edge', ios)).toBe(
      join('goldens', 'edge', `${ios}.sha256`)
    )
  })

  it('keys the larger iPhone by its own class', () => {
    const key = goldenKey(
      'platform/devices/largePhone',
      'walletList',
      'wallet-list',
      IPHONE_15_PLUS
    )
    expect(key).toBe(
      'platform/devices/largePhone#walletList/wallet-list-ios-phone-plus-iPhone15Plus-1290x2796-ios26'
    )
    expect(parseGoldenKey(key)).toEqual({
      specId: 'platform/devices/largePhone',
      scenario: 'walletList',
      checkpoint: 'wallet-list',
      ...IPHONE_15_PLUS
    })
    expect(
      parseGoldenKey(
        'platform/devices/largePhone#walletList/wallet-list-ios-phone-plus-iPhone15Plus-1290x2796-android16'
      )
    ).toBeUndefined()
  })

  it('gives two phones of one class, or one phone at two sizes, their own keys', () => {
    const keys = [
      PIXEL_6_PRO,
      { ...PIXEL_6_PRO, model: 'GalaxyS23', width: 1080, height: 2340 },
      { ...PIXEL_6_PRO, width: 1080, height: 2340 }
    ].map(device => goldenKey('a/b', 's', 'home', device))
    expect(keys).toEqual([
      'a/b#s/home-android-phone-Pixel6Pro-1440x3120-android16',
      'a/b#s/home-android-phone-GalaxyS23-1080x2340-android16',
      'a/b#s/home-android-phone-Pixel6Pro-1080x2340-android16'
    ])
  })

  it('refuses a pin under an old key, saying how to rename it', () => {
    writeFileSync(
      join(dir, 'goldens.json'),
      '{"directory":"edge","parents":{}}'
    )
    const old =
      'platform/devices/largePhone#walletList/wallet-list-ios-phone-plus' +
      '-ios26'
    const path = join(dir, goldenPinPath('edge', old))
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, 'a'.repeat(64))
    expect(parseGoldenKey(old)).toBeUndefined()
    expect(lintGoldens(dir, SPECS)).toEqual([
      {
        file: goldenPinPath('edge', old),
        line: 1,
        rule: 'old-golden-key',
        text: `${old} is an old golden key, with no model or screen size: rename its pin, the content unchanged, to platform/devices/largePhone#walletList/wallet-list-ios-phone-plus-<Model>-<width>x<height>-ios26.sha256 for the device that drew the image (as in ios-phone-iPhone15-1178x2556-ios27); the runner still finds the stored image`
      }
    ])
  })

  it('sends both iPhone classes to the iOS surface', () => {
    expect(DEVICE_CLASSES).toContain('ios-phone-plus')
    expect(classSurface('ios-phone')).toBe('ios-app')
    expect(classSurface('ios-phone-plus')).toBe('ios-app')
    expect(classSurface('android-phone')).toBe('android-app')
    expect(CLASS_OS).toEqual({
      'ios-phone': 'ios',
      'android-phone': 'android',
      'ios-phone-plus': 'ios'
    })
    expect(() => classSurface('ipad' as never)).toThrow('No surface runs ipad')
    for (const cls of DEVICE_CLASSES) expect(CLASS_SURFACE[cls]).toBeDefined()
  })

  it('rejects a key with an unknown class, no OS major, or an OS its class does not run', () => {
    for (const key of [
      'platform/devices/tour#tour/x-tablet-iPhone15-1178x2556-ios26',
      'platform/devices/tour#tour/x-ios-phone',
      'platform/devices/tour#tour/x-ios-phone-iPhone15-1178x2556-ios',
      'platform/devices/tour#tour/x-ios-phone-iPhone15-1178x2556-ios0',
      'platform/devices/tour#tour/x-ios-phone-iPhone15-1178x2556-android16',
      'platform/devices/tour#tour/x-android-phone-Pixel6Pro-1440x3120-ios26'
    ]) {
      expect(parseGoldenKey(key)).toBeUndefined()
    }
  })

  it("reads goldens.json's directory and stage parents", () => {
    expect(readGoldenSuite(E2E_DIR)).toEqual({
      directory: 'edge',
      parents: {
        develop: ['master'],
        // This run's stages, until Paul merges paul/e2eTesting:
        paul_e2eTesting: ['develop', 'master'],
        paul_e2eHarness: ['paul_e2eTesting', 'develop', 'master'],
        paul_e2eTestingRunnerApp: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_e2eTestingAppBuild: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eTests: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eTests1: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eTests2: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2ePlatform: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2ePlatform1: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eTests3: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eTests4: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eSettings1: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eSettings: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eCrossDevice: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eCrossDevice1: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eCrossDevice2: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eWallets: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eWallets1: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eWallets2: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eWallets3: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eAccounts: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eAccounts1: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eAccounts2: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        paul_addE2eInstallCommit: [
          'paul_e2eTesting',
          'paul_e2eHarness',
          'develop',
          'master'
        ],
        '*': ['develop', 'master']
      }
    })
    expect(() => readGoldenSuite(dir)).toThrow(
      /goldens.json cannot be read: .*ENOENT/
    )
    writeFileSync(join(dir, 'goldens.json'), '{')
    expect(() => readGoldenSuite(dir)).toThrow(/is not JSON/)
    writeFileSync(join(dir, 'goldens.json'), '{"directory":"A/B"}')
    expect(() => readGoldenSuite(dir)).toThrow(/a plain folder name/)
    writeFileSync(
      join(dir, 'goldens.json'),
      '{"directory":"edge","parents":{"x":[1]}}'
    )
    expect(() => readGoldenSuite(dir)).toThrow(/parents maps each stage/)
  })

  it('reads and lists pins', () => {
    const key =
      'platform/devices/tour#tour/wallets-listed-ios-phone-iPhone15-1178x2556-ios26'
    const path = join(dir, goldenPinPath('edge', key))
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, 'a'.repeat(64) + '\n')
    expect(readPin(dir, 'edge', key)).toBe('a'.repeat(64))
    expect(
      readPin(dir, 'edge', 'none#x/y-ios-phone-iPhone15-1178x2556-ios26')
    ).toBeUndefined()
    expect(listPinKeys(dir, 'edge')).toEqual([key])
    expect(listPinKeys(dir, 'other')).toEqual([])
    writeFileSync(path, 'not a hash')
    expect(() => readPin(dir, 'edge', key)).toThrow(/holds no SHA-256/)
  })
})

describe('the golden and AI lint', () => {
  it('finds checkpoint calls with their options', () => {
    const text =
      "await ctx.checkpoint('a', { golden: {} })\n" +
      "await ctx.checkpoint(\n  'b',\n  { compare: 'ai', prompt: 'x' }\n)"
    expect(checkpointCalls(text).map(c => [c.id, c.line])).toEqual([
      ['a', 1],
      ['b', 2]
    ])
  })

  it('rejects an AI check without a prompt and a tolerance it could never judge', () => {
    const text = [
      "await ctx.checkpoint('a', { compare: 'ai' })",
      "await ctx.checkpoint('b', { golden: { maxDifferingPercent: 0.5 } })",
      "await ctx.checkpoint('c', { golden: { maxDifferingPercent: 2, reason: 'r' } })",
      "await ctx.checkpoint('d', { golden: { maxDifferingPercent: 0.5, reason: 'clock' } })",
      "await ctx.checkpoint('e', { golden: { mask: [] }, compare: 'ai', prompt: 'p' })"
    ].join('\n')
    expect(lintCheckpoints('t.ts', text)).toEqual([
      {
        file: 't.ts',
        line: 1,
        rule: 'ai-without-prompt',
        text: "a: compare: 'ai' needs a prompt"
      },
      {
        file: 't.ts',
        line: 2,
        rule: 'golden-tolerance',
        text: 'b: maxDifferingPercent 0.5 needs a reason'
      },
      {
        file: 't.ts',
        line: 3,
        rule: 'golden-tolerance',
        text: 'c: maxDifferingPercent 2 is above 1'
      }
    ])
  })

  it('rejects a golden or an AI check on a checkpoint that takes no screenshot', () => {
    const text = [
      "await ctx.checkpoint('a', { screenshot: false, golden: {} })",
      "await ctx.checkpoint('b', { screenshot: false, compare: 'ai', prompt: 'p' })",
      "await ctx.checkpoint('c', { screenshot: false, expect: [{ text: 'x' }] })"
    ].join('\n')
    expect(lintCheckpoints('t.ts', text).map(v => [v.line, v.rule])).toEqual([
      [1, 'judged-without-screenshot'],
      [2, 'judged-without-screenshot']
    ])
  })

  it('rejects a pin that names no golden checkpoint of any spec', () => {
    writeFileSync(
      join(dir, 'goldens.json'),
      '{"directory":"edge","parents":{}}'
    )
    const pins = [
      // A checkpoint with no golden any more (it is before sign-in):
      'platform/devices/tour#tour/welcome-ios-phone-iPhone15-1178x2556-ios27',
      'platform/devices/tour#tour/welcome-android-phone-Pixel6Pro-1440x3120-android17',
      'platform/devices/tour#tour/settings-scrolled-android-phone-Pixel6Pro-1440x3120-android16',
      // The larger iPhone's golden is a golden checkpoint of its own:
      'platform/devices/largePhone#walletList/wallet-list-ios-phone-plus-iPhone15Plus-1290x2796-ios26',
      // A class none of the spec's roles needs, though its surface runs it:
      'platform/devices/tour#tour/settings-scrolled-ios-phone-plus-iPhone15Plus-1290x2796-ios26',
      'platform/devices/largePhone#walletList/wallet-list-ios-phone-iPhone15-1178x2556-ios26',
      // A checkpoint with no golden any more (its screen shows prices):
      'platform/devices/tour#tour/wallets-listed-android-phone-Pixel6Pro-1440x3120-android17',
      'platform/devices/tour#tour/wallets-listed-ios-phone',
      'platform/devices/tour#tour/wallets-listed-ios-phone-iPhone15-1178x2556-android16',
      'platform/devices/tour#tour/back-home-ios-phone-iPhone15-1178x2556-ios26',
      'platform/devices/tour#nope/wallets-listed-ios-phone-iPhone15-1178x2556-ios26',
      'platform/devices/none#tour/wallets-listed-ios-phone-iPhone15-1178x2556-ios26',
      'platform/devices/tour#tour/wallets-listed-ipad-iPadA16-1640x2360-ios26'
    ]
    for (const key of pins) {
      const path = join(dir, goldenPinPath('edge', key))
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, 'a'.repeat(64))
    }
    // New-form pins for real checkpoints pass; the old form (no OS), a
    // wrong OS, an unknown checkpoint, scenario, spec or class do not:
    expect(
      lintGoldens(dir, SPECS)
        .map(v => v.text)
        .sort()
    ).toEqual(
      [
        'platform/devices/largePhone#walletList/wallet-list-ios-phone-iPhone15-1178x2556-ios26',
        'platform/devices/none#tour/wallets-listed-ios-phone-iPhone15-1178x2556-ios26',
        'platform/devices/tour#nope/wallets-listed-ios-phone-iPhone15-1178x2556-ios26',
        'platform/devices/tour#tour/back-home-ios-phone-iPhone15-1178x2556-ios26',
        'platform/devices/tour#tour/settings-scrolled-ios-phone-plus-iPhone15Plus-1290x2796-ios26',
        'platform/devices/tour#tour/wallets-listed-android-phone-Pixel6Pro-1440x3120-android17',
        'platform/devices/tour#tour/wallets-listed-ios-phone',
        'platform/devices/tour#tour/wallets-listed-ios-phone-iPhone15-1178x2556-android16',
        'platform/devices/tour#tour/wallets-listed-ipad-iPadA16-1640x2360-ios26',
        'platform/devices/tour#tour/welcome-android-phone-Pixel6Pro-1440x3120-android17',
        'platform/devices/tour#tour/welcome-ios-phone-iPhone15-1178x2556-ios27'
      ].map(key => `${key} names no golden checkpoint`)
    )
    expect(lintGoldens(join(dir, 'none'), SPECS)).toEqual([])
    writeFileSync(join(dir, 'goldens.json'), '{')
    expect(lintGoldens(dir, SPECS)[0].rule).toBe('goldens-json')
  })
})

describe('an optional expectation', () => {
  it('is rejected by the lint, since it can never fail', () => {
    const text =
      "await ctx.checkpoint('a', { expect: [{ text: 'My Bitcoin', optional: true }] })\n" +
      "await ctx.checkpoint('b', { expect: [{ text: 'My Bitcoin' }] })\n" +
      "await device.tapOn({ text: 'Dismiss', optional: true })"
    expect(lintCheckpoints('t.ts', text)).toEqual([
      {
        file: 't.ts',
        line: 1,
        rule: 'optional-expect',
        text: 'a: an expect entry is optional, so it can never fail'
      }
    ])
  })
})

describe('manifest', () => {
  it("writes each scenario's entry in TeamStation's shape, and is stale when the specs move", () => {
    const parsed = JSON.parse(renderManifest(E2E_DIR, SPECS))
    expect(parsed.scenarios[0]).toEqual({
      id: 'accounts/login/wallets#hello',
      title: hello.title,
      kind: 'e2e',
      covers: hello.covers,
      stack: 'isolated',
      world: 'fixture',
      funds: false,
      fixtures: ['hello'],
      surfaces: {
        'ios-app': {
          devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
        },
        'android-app': {
          devices: [
            { role: 'phone', needs: ['android-phone'], simulator: 'never' }
          ]
        }
      },
      apps: ['edge-ios', 'edge-android'],
      secrets: [],
      costUsd: 0,
      minutes: 7,
      spec: 'accounts/login/wallets',
      file: 'e2e/tests/accounts/login/wallets.e2e.ts'
    })
    expect(parsed.scenarios.map((s: { id: string }) => s.id)).toEqual([
      'accounts/login/wallets#hello',
      'components/textInputs/launch#opens',
      'components/textInputs/typing#appFilled',
      'components/textInputs/typing#appSimple',
      'platform/devices/largePhone#walletList',
      'platform/devices/tour#tour',
      'platform/stack/servers#helpStack',
      'platform/stack/servers#history',
      'platform/stack/servers#logs',
      'platform/stack/servers#markets',
      'platform/stack/servers#prices',
      'platform/stack/servers#push',
      'platform/stack/servers#pushReal',
      'platform/stack/servers#swapQuote'
    ])
    expect(manifestProblem(dir, SPECS)).toBe(
      'manifest.json is stale: run npm run -s e2e -- manifest'
    )
    writeManifest(dir, SPECS)
    expect(manifestProblem(dir, SPECS)).toBeUndefined()
    expect(manifestProblem(dir, [SPECS[0]])).toBeDefined()
    // The committed manifest is current:
    const { specs } = validateTree(E2E_DIR, false)
    expect(manifestProblem(E2E_DIR, specs)).toBeUndefined()
  })

  it("gives each scenario its own minutes, its spec's world kind and funds", () => {
    const run = async (): Promise<void> => {}
    const spec: EdgeE2eSpec = {
      ...hello,
      world: 'secret',
      funds: true,
      minutes: { one: 3, two: 7 },
      scenarios: { one: run, two: run }
    }
    const { scenarios } = JSON.parse(
      renderManifest(E2E_DIR, [{ file: SPECS[0].file, spec }])
    )
    expect(scenarios).toMatchObject([
      { minutes: 3, world: 'secret', funds: true },
      { minutes: 7, world: 'secret', funds: true }
    ])
  })
})

describe('select', () => {
  it('turns globs into patterns', () => {
    expect(globToRegExp('e2e/core/**').test('e2e/core/a/b.ts')).toBe(true)
    expect(globToRegExp('e2e/**/x.ts').test('e2e/x.ts')).toBe(true)
    expect(globToRegExp('src/*.ts').test('src/a/b.ts')).toBe(false)
    expect(globToRegExp('src/?.ts').test('src/a.ts')).toBe(true)
    expect(globToRegExp('a.b').test('axb')).toBe(false)
  })

  it('selects the scenarios a change covers, or whose spec changed', () => {
    expect(selectScenarios(SPECS, ['src/util/e2eStack.ts'], REPO)).toEqual([
      'accounts/login/wallets#hello',
      'platform/stack/servers#prices',
      'platform/stack/servers#history',
      'platform/stack/servers#markets',
      'platform/stack/servers#push',
      'platform/stack/servers#logs',
      'platform/stack/servers#swapQuote',
      'platform/stack/servers#helpStack',
      'platform/stack/servers#pushReal'
    ])
    expect(selectScenarios(SPECS, ['e2e/core/checkpoint.ts'], REPO)).toEqual([
      'platform/devices/tour#tour'
    ])
    expect(
      selectScenarios(SPECS, ['e2e/tests/accounts/login/wallets.e2e.ts'], REPO)
    ).toEqual(['accounts/login/wallets#hello'])
    expect(selectScenarios(SPECS, ['README.md'], REPO)).toEqual([])
    // The stack link's notice and refusal, and the helpers only the stack
    // servers' scenarios use, select them:
    for (const file of [
      'src/actions/DeepLinkingActions.tsx',
      'e2e/core/logUploads.ts',
      'e2e/core/stackLink.ts'
    ]) {
      expect(selectScenarios(SPECS, [file], REPO)).toEqual(
        expect.arrayContaining([
          'platform/stack/servers#logs',
          'platform/stack/servers#helpStack'
        ])
      )
    }
    // The swap scenes, the quote window and the error card whose texts and
    // times swapQuote's waits copy select it:
    for (const file of [
      'src/components/scenes/SwapProcessingScene.tsx',
      'src/hooks/swap/useSwapRequestOptions.ts',
      'src/components/progress-indicators/CancellableProcessingScene.tsx',
      'src/util/swapErrorDisplay.ts'
    ]) {
      expect(selectScenarios(SPECS, [file], REPO)).toEqual(
        expect.arrayContaining(['platform/stack/servers#swapQuote'])
      )
    }
    // `./` and an absolute path name the same file (one only hello covers):
    expect(
      selectScenarios(SPECS, ['./src/components/scenes/LoginScene.tsx'], REPO)
    ).toEqual(['accounts/login/wallets#hello'])
    expect(
      selectScenarios(
        SPECS,
        [join(REPO, 'src/components/scenes/LoginScene.tsx')],
        REPO
      )
    ).toEqual(['accounts/login/wallets#hello'])
    for (const odd of [
      './/src/components/scenes/LoginScene.tsx',
      'src/../src/components/scenes/LoginScene.tsx'
    ]) {
      expect(selectScenarios(SPECS, [odd], REPO)).toEqual([
        'accounts/login/wallets#hello'
      ])
    }
  })
})
