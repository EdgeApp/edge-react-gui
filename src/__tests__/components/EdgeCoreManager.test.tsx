import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type * as TestingLibrary from '@testing-library/react-native/pure'
import type { Disklet } from 'disklet'
import type * as ReactModule from 'react'
import { Linking } from 'react-native'

import type * as EdgeCoreManagerModule from '../../components/services/EdgeCoreManager'
import type * as ConfigModule from '../../config'
import type * as ComponentTestGateModule from '../../testing/ComponentTestGate'
import {
  flushMicrotasks,
  makeDeferredStackDisklet,
  P07_SERVERS,
  P07_SWAP_LISTS,
  setFakeServerConfig
} from '../../util/fake/fakeE2eStack'
import {
  type FakeFetchCall,
  installFakeFetch,
  makeTextResponse
} from '../../util/fake/fakeFetch'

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
jest.mock(
  'edge-currency-accountbased/rn',
  () => ({
    debugUri: 'accountbased-debug',
    makePluginIo: () => ({}),
    pluginUri: 'accountbased'
  }),
  { virtual: true }
)
jest.mock(
  'edge-currency-accountbased/rn-monero',
  () => ({
    makeMoneroIo: () => ({})
  }),
  { virtual: true }
)
jest.mock(
  'edge-currency-accountbased/rn-piratechain',
  () => ({
    makePiratechainIo: () => ({})
  }),
  { virtual: true }
)
jest.mock(
  'edge-currency-accountbased/rn-zano',
  () => ({
    makeZanoIo: () => ({})
  }),
  { virtual: true }
)
jest.mock(
  'edge-currency-accountbased/rn-zcash',
  () => ({
    makeZcashIo: () => ({})
  }),
  { virtual: true }
)
jest.mock('edge-currency-plugins', () => ({
  debugUri: 'currency-plugins-debug',
  makePluginIo: () => ({}),
  pluginUri: 'currency-plugins'
}))
jest.mock('edge-exchange-plugins', () => ({
  debugUri: 'exchange-debug',
  pluginUri: 'exchange'
}))
// `util/corePlugins` is left unmocked: the real plugin list is built (no
// plugin loads, since the core is faked), so a case can check the inits a
// stack gives the swap plugins.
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
const mockProviders = jest.fn(() => null)
jest.mock('../../components/services/Providers', () => ({
  Providers: () => mockProviders()
}))
// The screen has its own tests. React Native's components load as they are
// used, which would mix a case's own React with the shared one:
const mockFixture = jest.fn((name: string) => null)
jest.mock('../../testing/ComponentTestScreen', () => ({
  ComponentTestScreen: (props: { name: string }) => mockFixture(props.name)
}))
jest.mock('../../components/progress-indicators/LoadingSplashScreen', () => ({
  LoadingSplashScreen: () => null
}))
// Each keys-cache read records whether the stack file had been read by then,
// since the cache is only usable once the launch's stack is known:
let mockStackIsRead: () => boolean = () => false
const mockKeysCacheReads: boolean[] = []
jest.mock('../../actions/DeviceSettingsActions', () => ({
  initDeviceSettings: async () => {},
  awaitDeviceSettingsDisk: async () => {},
  getKeysCache: () => {
    mockKeysCacheReads.push(mockStackIsRead())
    return undefined
  },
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

interface Request extends FakeFetchCall {
  /** True when the stack file had been read before the request went out. */
  afterRead: boolean
}

interface Boot {
  config: typeof ConfigModule
  ecm: typeof EdgeCoreManagerModule
  gate: typeof ComponentTestGateModule
  React: typeof ReactModule
  rtl: typeof TestingLibrary
  requests: Request[]
  /** How many times the stack file was asked for. */
  stackReads: () => number
  /** How many times the plugin tables were rebuilt after module load. */
  rebuilds: () => number
  release: () => void
}

// The boot races its reads and fetches against timers, which jestSetup fakes:
beforeEach(() => {
  jest.useRealTimers()
})

let restoreFetch = (): void => {}
afterEach(() => {
  restoreFetch()
  mockContextProps.splice(0)
  mockKeysCacheReads.splice(0)
  mockProviders.mockClear()
  mockFixture.mockClear()
})

/**
 * Loads EdgeCoreManager, which starts the keys warm-up as it loads, in a fresh
 * registry with its own React and testing library, so each case has an empty
 * stack cache. `e2eStack.json` holds `file`, and its read waits for
 * `release()`. Every request goes through a recording `fetch`. The app is
 * launched with `launchUrl`, or with no link.
 */
function boot(flag: boolean, file?: string, launchUrl?: string): Boot {
  const { disklet, release, isRead } = makeDeferredStackDisklet(file)
  const getText = jest.fn(disklet.getText)
  disklet.getText = getText

  const requests: Request[] = []
  const fake = installFakeFetch(call => {
    requests.push({ ...call, afterRead: isRead() })
    // Every server is down; the keys warm-up reads a reply's headers:
    return Object.assign(makeTextResponse(503, 'unavailable'), {
      headers: { get: () => null }
    })
  })
  restoreFetch = fake.restore

  let out:
    | Omit<Boot, 'requests' | 'stackReads' | 'rebuilds' | 'release'>
    | undefined
  let rebuild: { mock: { calls: unknown[] } } | undefined
  mockStackIsRead = isRead
  // React Native looks its modules up as they are used, which is outside the
  // case's own registry:
  jest
    .spyOn(Linking, 'getInitialURL')
    .mockImplementation(async () => launchUrl ?? null)
  jest.isolateModules(() => {
    mockCaseDisklet = disklet
    const config: typeof ConfigModule = require('../../config')
    setFakeServerConfig(config.CONFIG, { ENABLE_E2E_STACKS: flag })
    // The network's stack routing, as `app.ts` sets it at startup:
    require('../../util/network').configureNetwork(
      require('../../util/appNetwork').appNetworkOptions()
    )
    rebuild = jest.spyOn(
      require('../../util/corePlugins') as { rebuildAllPlugins: () => void },
      'rebuildAllPlugins'
    )
    out = {
      config,
      React: require('react'),
      // The pure entry, since the main one adds hooks as it loads:
      rtl: require('@testing-library/react-native/pure'),
      ecm: require('../../components/services/EdgeCoreManager'),
      gate: require('../../testing/ComponentTestGate')
    }
  })
  if (out == null) throw new Error('no modules')
  const stackReads = (): number =>
    getText.mock.calls.filter(([path]) => path === 'e2eStack.json').length
  const rebuilds = (): number => rebuild?.mock.calls.length ?? 0
  return { ...out, requests, stackReads, rebuilds, release }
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
      const { React, rtl, ecm, requests, stackReads, rebuilds, release } = boot(
        true,
        '{"name":"p07"}'
      )
      // The warm-up has started, but waits for the stack file:
      await flushMicrotasks()
      expect(stackReads()).toBe(1)
      expect(requests).toEqual([])

      const rendered = rtl.render(React.createElement(ecm.EdgeCoreManager))
      await flushMicrotasks()
      expect(requests).toEqual([])
      expect(mockContextProps).toEqual([])

      release()
      await rtl.waitFor(() => {
        expect(mockContextProps.length).toBeGreaterThan(0)
      }, waitOptions)
      // The keys warm-up's signed infoRollup went to the stack, after the read:
      expect(
        requests.some(
          request =>
            request.url.startsWith(
              'https://info.p07.edgetest.co/v1/infoRollup/'
            ) && request.afterRead
        )
      ).toBe(true)
      // And so did every other request:
      for (const request of requests) {
        expect(request.url.startsWith('https://info.p07.edgetest.co/')).toBe(
          true
        )
        expect(productionHost.test(request.url)).toBe(false)
        expect(request.afterRead).toBe(true)
      }
      expect(stackReads()).toBe(1)
      // The keys step read its cache only once the stack was known:
      expect(mockKeysCacheReads.length).toBeGreaterThan(0)
      expect(mockKeysCacheReads.every(afterRead => afterRead)).toBe(true)

      const props = mockContextProps[mockContextProps.length - 1]
      expect({
        loginServer: props.loginServer,
        infoServer: props.infoServer,
        syncServer: props.syncServer,
        changeServer: props.changeServer,
        ratesServer: props.ratesServer
      }).toEqual(P07_SERVERS)
      // Every server is down, so the keys are the baked-in tier, which
      // never rebuilds the plugins itself. The swap plugins still get the
      // stack's servers, since the context builds them after the stack read:
      const plugins = props.plugins as Record<string, unknown>
      expect(plugins.transfer).toEqual(P07_SWAP_LISTS)
      expect(rebuilds()).toBeGreaterThan(0)
      rendered.unmount()
    },
    BOOT_TIMEOUT_MS
  )

  it(
    'holds nothing and sets no stack host without the flag',
    async () => {
      // No stack file is read, so this case fakes the clock timers again
      // (not the queues the boot's promises run on). Its info requests go
      // to the production hosts, whose staggered retries would otherwise
      // leave real timers running after the file ends:
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask']
      })
      const { React, rtl, ecm, requests, stackReads, rebuilds } = boot(false)
      // Nothing waits on the stack file, which is never read:
      await rtl.waitFor(() => {
        expect(requests.length).toBeGreaterThan(0)
      }, waitOptions)
      const rendered = rtl.render(React.createElement(ecm.EdgeCoreManager))
      await rtl.waitFor(() => {
        expect(mockContextProps.length).toBeGreaterThan(0)
      }, waitOptions)
      expect(stackReads()).toBe(0)
      const props = mockContextProps[mockContextProps.length - 1]
      for (const key of [
        'loginServer',
        'infoServer',
        'syncServer',
        'changeServer',
        'ratesServer'
      ])
        expect(props[key]).toBe(undefined)
      for (const request of requests)
        expect(request.url.includes('edgetest.co')).toBe(false)
      // The swap plugins' inits are the plain ones:
      const plugins = props.plugins as Record<string, unknown>
      expect(plugins.transfer).toBe(true)
      // With no stack, the plugins built at module load stand:
      expect(rebuilds()).toBe(0)
      rendered.unmount()
    },
    BOOT_TIMEOUT_MS
  )
})

describe('a component launch', () => {
  const launch = async (url?: string): Promise<Boot> => {
    const out = boot(true, '{"name":"p07"}', url)
    out.release()
    const { React, rtl, ecm, gate, requests } = out
    const rendered = rtl.render(
      React.createElement(gate.ComponentTestGate, {
        NormalApp: ecm.EdgeCoreManager
      })
    )
    await rtl.waitFor(() => {
      expect(
        mockFixture.mock.calls.length + mockContextProps.length
      ).toBeGreaterThan(0)
      expect(requests.length).toBeGreaterThan(0)
    }, waitOptions)
    await flushMicrotasks()
    rendered.unmount()
    return out
  }

  it(
    "starts no core and no app, and asks the stack's info host for keys",
    async () => {
      const { requests } = await launch('edge://e2e/component?name=text-inputs')
      expect(mockFixture).toHaveBeenCalledWith('text-inputs')
      expect(mockContextProps).toEqual([])
      expect(mockProviders).not.toHaveBeenCalled()
      for (const request of requests)
        expect(request.url.startsWith('https://info.p07.edgetest.co/')).toBe(
          true
        )
    },
    BOOT_TIMEOUT_MS
  )

  it(
    'starts the core as before on a launch with no link',
    async () => {
      await launch()
      expect(mockFixture).not.toHaveBeenCalled()
      expect(mockContextProps.length).toBeGreaterThan(0)
    },
    BOOT_TIMEOUT_MS
  )
})
