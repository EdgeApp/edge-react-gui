import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type * as TestingLibrary from '@testing-library/react-native/pure'
import { type Disklet, makeMemoryDisklet } from 'disklet'
import type * as ReactModule from 'react'

import type * as EdgeCoreManagerModule from '../../components/services/EdgeCoreManager'
import type * as ConfigModule from '../../config'

// `makeReactNativeDisklet()` is the app's document storage, which
// `loadE2eStack()` reads by default. Each case points it at its own disklet:
let mockCaseDisklet: Disklet | undefined
jest.mock('disklet', () => ({
  ...jest.requireActual<object>('disklet'),
  makeReactNativeDisklet: () => mockCaseDisklet
}))

// Deterministic baked-in halves, with an invented key pair, so the keys
// warm-up signs its infoRollup request:
jest.mock(
  '../../../config.json',
  () => ({
    APP_CONFIG: 'edge',
    USE_FAKE_CORE: false,
    corePlugins: {},
    swapPlugins: {},
    guiApiKeys: {},
    rampPlugins: {}
  }),
  { virtual: true }
)
jest.mock(
  '../../../keys.json',
  () => ({
    EDGE_API_KEY: 'test-api-key',
    EDGE_API_SECRET: '0123456789abcdef0123456789abcdef',
    guiApiKeys: {},
    rampPlugins: {}
  }),
  { virtual: true }
)

// The native imports EdgeCoreManager pulls in:
jest.mock('edge-currency-accountbased/rn', () => ({
  debugUri: 'accountbased-debug',
  makePluginIo: () => ({}),
  pluginUri: 'accountbased'
}))
jest.mock('edge-currency-accountbased/rn-monero', () => ({
  makeMoneroIo: () => ({})
}))
jest.mock('edge-currency-accountbased/rn-piratechain', () => ({
  makePiratechainIo: () => ({})
}))
jest.mock('edge-currency-accountbased/rn-zano', () => ({
  makeZanoIo: () => ({})
}))
jest.mock('edge-currency-accountbased/rn-zcash', () => ({
  makeZcashIo: () => ({})
}))
jest.mock('edge-currency-plugins', () => ({
  debugUri: 'currency-plugins-debug',
  makePluginIo: () => ({}),
  pluginUri: 'currency-plugins'
}))
jest.mock('edge-exchange-plugins', () => ({
  debugUri: 'exchange-debug',
  pluginUri: 'exchange'
}))
jest.mock('react-native-bootsplash', () => ({
  __esModule: true,
  default: { hide: async () => {} }
}))
jest.mock('react-native-device-info', () => ({
  getBrand: () => 'Apple',
  getBuildNumber: () => '2019010101',
  getDeviceId: () => 'iPhone14,2',
  getVersion: () => '1.2.3',
  getSystemVersion: () => '18.0.0'
}))
// No currency plugin loads, so their own hosts are out of this test's scope:
jest.mock('../../util/corePlugins', () => ({
  allPlugins: {},
  rebuildAllPlugins: () => {}
}))
jest.mock('../../components/services/Providers', () => ({
  Providers: () => null
}))
jest.mock('../../components/progress-indicators/LoadingSplashScreen', () => ({
  LoadingSplashScreen: () => null
}))
jest.mock('../../actions/DeviceSettingsActions', () => ({
  initDeviceSettings: async () => {},
  awaitDeviceSettingsDisk: async () => {},
  getKeysCache: () => undefined,
  writeKeysCache: async () => {}
}))
jest.mock('../../util/attestation', () => ({
  getAttestationToken: async () => undefined,
  initAttestation: () => {},
  maybeWarnClockSkew: () => {},
  onAttestationToken: () => () => {}
}))
jest.mock('../../util/versionCheck', () => ({
  checkAppVersion: async () => {}
}))

/** The props each MakeEdgeContext render received. */
const mockContextProps: Array<Record<string, unknown>> = []
jest.mock('edge-core-js', () => ({
  ...jest.requireActual<object>('edge-core-js'),
  MakeEdgeContext: (props: Record<string, unknown>) => {
    mockContextProps.push(props)
    return null
  },
  MakeFakeEdgeWorld: () => null
}))

interface Request {
  url: string
  /** True when the stack file had been read before the request went out. */
  afterRead: boolean
}

interface Boot {
  config: typeof ConfigModule
  ecm: typeof EdgeCoreManagerModule
  React: typeof ReactModule
  rtl: typeof TestingLibrary
  requests: Request[]
  getText: jest.Mock<(path: string) => Promise<string>>
  release: () => void
}

// The boot races its reads and fetches against timers, which jestSetup fakes:
beforeEach(() => {
  jest.useRealTimers()
})

const realFetch = global.fetch
afterEach(() => {
  global.fetch = realFetch
  mockContextProps.splice(0)
})

/**
 * Loads EdgeCoreManager, which starts the keys warm-up as it loads, in a fresh
 * registry with its own React and testing library, so each case has an empty
 * stack cache. `e2eStack.json` holds `file`, and its read waits for
 * `release()`. Every request goes through a recording `fetch`.
 */
function boot(flag: boolean, file?: string): Boot {
  const requests: Request[] = []
  let afterRead = false
  let release = (): void => {}
  const released = new Promise<void>(resolve => {
    release = resolve
  })
  const disklet: Disklet = makeMemoryDisklet()
  // Other modules keep their own files in the same storage; only the stack
  // file waits:
  const getText = jest.fn(async (path: string) => {
    if (path !== 'e2eStack.json') throw new Error(`No file ${path}`)
    await released
    afterRead = true
    if (file == null) throw new Error(`No file ${path}`)
    return file
  })
  disklet.getText = getText

  global.fetch = (async (uri: unknown) => {
    requests.push({ url: String(uri), afterRead })
    return {
      ok: false,
      status: 503,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => 'unavailable'
    }
  }) as unknown as typeof fetch

  let out: Omit<Boot, 'requests' | 'getText' | 'release'> | undefined
  jest.isolateModules(() => {
    mockCaseDisklet = disklet
    const config: typeof ConfigModule = require('../../config')
    Object.assign(config.CONFIG, {
      ENABLE_E2E_STACKS: flag,
      ENABLE_MAESTRO_BUILD: false,
      ENABLE_TEST_SERVERS: undefined,
      LOGIN_SERVER: undefined,
      INFO_SERVER: undefined
    })
    out = {
      config,
      React: require('react'),
      // The pure entry, since the main one adds hooks as it loads:
      rtl: require('@testing-library/react-native/pure'),
      ecm: require('../../components/services/EdgeCoreManager')
    }
  })
  if (out == null) throw new Error('no modules')
  return { ...out, requests, getText, release }
}

/** How many times the stack file was read. */
const stackReads = (
  getText: jest.Mock<(path: string) => Promise<string>>
): number =>
  getText.mock.calls.filter(([path]) => path === 'e2eStack.json').length

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

const productionHost = /\.edge\.app(\/|$)/

/**
 * Each case loads the whole EdgeCoreManager graph in a fresh registry, which
 * takes seconds under coverage instrumentation on a busy machine:
 */
const BOOT_TIMEOUT_MS = 60000
const waitOptions = { timeout: 30000 }

describe('EdgeCoreManager boot order', () => {
  it(
    'reads the saved stack before any info request, and hands the core its servers',
    async () => {
      const { React, rtl, ecm, requests, getText, release } = boot(
        true,
        '{"name":"p07"}'
      )
      // The warm-up has started, but waits for the stack file:
      await flushMicrotasks()
      expect(stackReads(getText)).toBe(1)
      expect(requests).toEqual([])

      const rendered = rtl.render(React.createElement(ecm.EdgeCoreManager))
      await flushMicrotasks()
      expect(requests).toEqual([])
      expect(mockContextProps).toEqual([])

      release()
      await rtl.waitFor(() => {
        expect(mockContextProps.length).toBeGreaterThan(0)
      }, waitOptions)
      // The signed infoRollup and every other request went to the stack only:
      expect(requests.length).toBeGreaterThan(0)
      for (const request of requests) {
        expect(request.url.startsWith('https://info.p07.edgetest.co/')).toBe(
          true
        )
        expect(productionHost.test(request.url)).toBe(false)
        expect(request.afterRead).toBe(true)
      }
      expect(stackReads(getText)).toBe(1)

      const props = mockContextProps[mockContextProps.length - 1]
      expect({
        loginServer: props.loginServer,
        infoServer: props.infoServer,
        syncServer: props.syncServer,
        changeServer: props.changeServer
      }).toEqual({
        loginServer: 'https://login.p07.edgetest.co',
        infoServer: 'https://info.p07.edgetest.co',
        syncServer: 'https://sync.p07.edgetest.co',
        changeServer: 'wss://change.p07.edgetest.co'
      })
      rendered.unmount()
    },
    BOOT_TIMEOUT_MS
  )

  it(
    'holds nothing and sets no stack host without the flag',
    async () => {
      const { React, rtl, ecm, requests, getText } = boot(false)
      // Nothing waits on the stack file, which is never read:
      await rtl.waitFor(() => {
        expect(requests.length).toBeGreaterThan(0)
      }, waitOptions)
      const rendered = rtl.render(React.createElement(ecm.EdgeCoreManager))
      await rtl.waitFor(() => {
        expect(mockContextProps.length).toBeGreaterThan(0)
      }, waitOptions)
      expect(stackReads(getText)).toBe(0)
      const props = mockContextProps[mockContextProps.length - 1]
      for (const key of [
        'loginServer',
        'infoServer',
        'syncServer',
        'changeServer'
      ])
        expect(props[key]).toBe(undefined)
      for (const request of requests)
        expect(request.url.includes('edgetest.co')).toBe(false)
      rendered.unmount()
    },
    BOOT_TIMEOUT_MS
  )
})
