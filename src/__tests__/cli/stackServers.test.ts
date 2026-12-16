import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeFetchFunction } from 'edge-core-js'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { ensureEngine } from '../../cli/client/spawnEngine'
import { UsageError } from '../../cli/command'
import { profileHash } from '../../cli/engine/discovery'
import { EngineUsageError, parseEngineArgs } from '../../cli/engine/engineArgs'
import { FAKE_SERVERS } from '../../cli/engine/fakeServers'
import { fetchPluginKeys } from '../../cli/engine/fetchPluginKeys'
import {
  buildPluginsInit,
  coreServersFor
} from '../../cli/engine/makeCoreContext'
import { resolveServerMode } from '../../cli/engine/serverMode'
import {
  isStackName,
  serverFlagsError,
  stackServerResolver,
  stackServers,
  stackSwapInit
} from '../../cli/engine/stackServers'
import { isTesterConfig, TESTER_SERVERS } from '../../cli/engine/testerServers'
import { parseCliArgs } from '../../cli/parseArgs'
import type { fetchRemoteKeys } from '../../util/keysServer'
import {
  configureNetwork,
  fetchInfo,
  fetchPush,
  fetchRates,
  fetchReferral
} from '../../util/network'

/**
 * `--stack <name>`: an Edge end-to-end test stack, and nothing else.
 *
 * Every case here is offline. The point of the flag is that a stack run
 * never reaches production, so what is pinned is which hosts each part of
 * the CLI is handed, and that the client and the engine hash one profile.
 */
describe('isStackName', () => {
  it('accepts p and two digits', () => {
    for (const name of ['p00', 'p07', 'p42', 'p99']) {
      expect(isStackName(name)).toBe(true)
    }
  })

  it('refuses anything else', () => {
    for (const name of [
      '',
      'p7',
      'p007',
      'P07',
      'q07',
      'p0a',
      ' p07',
      'p07 ',
      'p07.evil.com',
      '../p07',
      7,
      null,
      undefined
    ]) {
      expect(isStackName(name)).toBe(false)
    }
  })
})

describe('stackServers', () => {
  it('maps each service to <service>.<name>.edgetest.co', () => {
    expect(stackServers('p07')).toStrictEqual({
      loginServer: 'https://login.p07.edgetest.co',
      infoServer: 'https://info.p07.edgetest.co',
      syncServer: 'https://sync.p07.edgetest.co',
      changeServer: 'wss://change.p07.edgetest.co',
      ratesServer: 'https://rates.p07.edgetest.co',
      pushServer: 'https://push.p07.edgetest.co',
      referralServer: 'https://referral.p07.edgetest.co'
    })
  })

  it('refuses a bad name rather than building a host from it', () => {
    expect(() => stackServers('p07.example.com')).toThrow(TypeError)
  })

  it('is never mistaken for the tester fleet', () => {
    // `scripts/testCli.ts` spends a funded tester account and refuses unless
    // this answers true, so a stack is refused there, deliberately.
    expect(isTesterConfig(stackServers('p07'))).toBe(false)
  })
})

describe('serverFlagsError', () => {
  it('passes no stack, and a valid stack alone', () => {
    expect(serverFlagsError({})).toBeUndefined()
    expect(serverFlagsError({ test: true, fake: true })).toBeUndefined()
    expect(serverFlagsError({ stack: 'p07' })).toBeUndefined()
  })

  it('refuses a bad name, -t and --fake', () => {
    expect(serverFlagsError({ stack: 'prod' })).toContain('Invalid --stack')
    expect(serverFlagsError({ stack: 'p07', test: true })).toContain('-t')
    expect(serverFlagsError({ stack: 'p07', fake: true })).toContain('--fake')
  })
})

function clientUsage(argv: string[]): string {
  try {
    parseCliArgs(argv)
  } catch (error) {
    if (error instanceof UsageError) return error.message
    throw error
  }
  throw new Error('expected a UsageError')
}

function engineUsage(argv: string[]): string {
  try {
    parseEngineArgs(argv)
  } catch (error) {
    if (error instanceof EngineUsageError) return error.message
    throw error
  }
  throw new Error('expected an EngineUsageError')
}

describe('--stack on argv', () => {
  it('is read by both parsers, in both spellings', () => {
    expect(parseCliArgs(['--stack', 'p07']).options.stack).toBe('p07')
    expect(parseCliArgs(['--stack=p07', 'engine-status']).options.stack).toBe(
      'p07'
    )
    expect(parseEngineArgs(['--stack', 'p07']).stack).toBe('p07')
    expect(parseEngineArgs(['--stack=p07']).stack).toBe('p07')
  })

  it('refuses an invalid name as a usage error', () => {
    expect(clientUsage(['--stack', 'prod'])).toContain('Invalid --stack')
    expect(engineUsage(['--stack=p7'])).toContain('Invalid --stack')
    expect(clientUsage(['--stack='])).toContain('Missing value')
    expect(engineUsage(['--stack'])).toContain('requires a value')
  })

  it('refuses -t and --fake beside it, in either order', () => {
    for (const argv of [
      ['--stack=p07', '-t'],
      ['--test', '--stack', 'p07']
    ]) {
      expect(clientUsage(argv)).toContain('cannot be combined with -t')
      expect(engineUsage(argv)).toContain('cannot be combined with -t')
    }
    for (const argv of [
      ['--stack=p07', '--fake'],
      ['--fake', '--stack=p07']
    ]) {
      expect(clientUsage(argv)).toContain('cannot be combined with --fake')
      expect(engineUsage(argv)).toContain('cannot be combined with --fake')
    }
  })
})

describe('resolveServerMode', () => {
  const base = { test: false, fileTestMode: false, fake: false }

  it('hashes the stack login server, and is not the tester fleet', () => {
    expect(resolveServerMode({ ...base, stack: 'p07' })).toStrictEqual({
      testMode: false,
      fake: false,
      stack: 'p07',
      loginServer: 'https://login.p07.edgetest.co'
    })
  })

  it('lets --stack override a config-file testMode', () => {
    const mode = resolveServerMode({
      ...base,
      fileTestMode: true,
      stack: 'p07'
    })
    expect(mode.testMode).toBe(false)
    expect(mode.loginServer).toBe('https://login.p07.edgetest.co')
  })

  it('leaves the other modes as they were', () => {
    expect(resolveServerMode(base).loginServer).toBeUndefined()
    expect(resolveServerMode({ ...base, test: true }).loginServer).toBe(
      TESTER_SERVERS.loginServer
    )
    expect(resolveServerMode({ ...base, fileTestMode: true }).testMode).toBe(
      true
    )
    expect(resolveServerMode({ ...base, fake: true }).loginServer).toBe(
      FAKE_SERVERS.loginServer
    )
  })

  it('gives a stack its own profile for the same appId and directory', () => {
    const key = { appId: 'edge.app', directory: '/tmp/stack-profile' }
    const hash = (mode: {
      test?: boolean
      fake?: boolean
      stack?: string
    }): string => {
      const { testMode, loginServer } = resolveServerMode({
        ...base,
        test: mode.test === true,
        fake: mode.fake === true,
        stack: mode.stack
      })
      return profileHash({ ...key, testMode, loginServer })
    }
    const production = hash({})
    const tester = hash({ test: true })
    const fake = hash({ fake: true })
    const p07 = hash({ stack: 'p07' })
    const p08 = hash({ stack: 'p08' })
    expect(new Set([production, tester, fake, p07, p08]).size).toBe(5)
    // And stable: the client and the engine compute it separately.
    expect(hash({ stack: 'p07' })).toBe(p07)
  })
})

describe('coreServersFor', () => {
  it('hands core the stack login, info, sync and change servers', () => {
    expect(coreServersFor({ testMode: false, stack: 'p07' })).toStrictEqual({
      loginServer: 'https://login.p07.edgetest.co',
      infoServer: 'https://info.p07.edgetest.co',
      changeServer: 'wss://change.p07.edgetest.co',
      syncServer: ['https://sync.p07.edgetest.co']
    })
  })

  it('prefers the stack even when testMode is set', () => {
    expect(coreServersFor({ testMode: true, stack: 'p07' }).loginServer).toBe(
      'https://login.p07.edgetest.co'
    )
  })

  it('keeps the tester fleet and production as they were', () => {
    expect(coreServersFor({ testMode: true })).toStrictEqual({
      loginServer: TESTER_SERVERS.loginServer,
      infoServer: TESTER_SERVERS.infoServer,
      changeServer: TESTER_SERVERS.changeServer,
      syncServer: [...TESTER_SERVERS.syncServer]
    })
    expect(coreServersFor({ testMode: false })).toStrictEqual({})
  })
})

describe('stackSwapInit', () => {
  const stack = stackServers('p07')
  const lists = {
    infoServers: ['https://info.p07.edgetest.co'],
    ratesServers: ['https://rates.p07.edgetest.co'],
    ratesServersV3: ['https://rates.p07.edgetest.co']
  }

  it('adds the stack lists to an enabled plugin', () => {
    expect(stackSwapInit(true, stack)).toStrictEqual(lists)
    expect(stackSwapInit({ apiKey: 'k' }, stack)).toStrictEqual({
      apiKey: 'k',
      ...lists
    })
  })

  it('leaves a disabled plugin disabled', () => {
    expect(stackSwapInit(false, stack)).toBe(false)
  })

  it('reaches every enabled swap plugin buildPluginsInit makes', () => {
    const plain = buildPluginsInit({
      appConfig: {},
      pluginApiKeys: {},
      warn: undefined
    })
    const staged = buildPluginsInit({
      appConfig: {},
      pluginApiKeys: {},
      warn: undefined,
      stack
    })
    let swaps = 0
    for (const [id, init] of Object.entries(staged)) {
      const before = plain[id]
      if (before === false || before == null) {
        expect(init).toStrictEqual(before)
        continue
      }
      // Currency plugins are left alone; only swap plugins gain the lists.
      if (typeof init === 'object' && 'ratesServersV3' in init) {
        ++swaps
        expect(init).toMatchObject(lists)
      } else {
        expect(init).toStrictEqual(before)
      }
    }
    expect(swaps).toBeGreaterThan(0)
  })
})

/** A fetch that records each URL and answers 200 with an empty object. */
function recordingFetch(urls: string[]): EdgeFetchFunction {
  return (async (uri: string) => {
    urls.push(uri)
    return {
      ok: true,
      status: 200,
      headers: { forEach() {}, get: () => null, has: () => false },
      json: async () => ({}),
      text: async () => '{}',
      arrayBuffer: async () => new ArrayBuffer(0)
    }
  }) as unknown as EdgeFetchFunction
}

describe('the info and rates servers under a stack', () => {
  it('fetchPluginKeys points the info servers at the stack', async () => {
    const fetchKeys = (async () => ({
      keys: {},
      rollup: {}
    })) as unknown as typeof fetchRemoteKeys
    await fetchPluginKeys({
      appId: '',
      testMode: false,
      infoServers: [stackServers('p07').infoServer],
      apiKey: 'k',
      apiSecret: new Uint8Array([1]),
      fetchKeys
    })
    const urls: string[] = []
    await fetchInfo('v1/probe', undefined, 1000, recordingFetch(urls))
    expect(urls).toHaveLength(1)
    expect(new URL(urls[0]).hostname).toBe('info.p07.edgetest.co')
  })

  it('the stack resolver sends info, rates, push and referral to the stack', async () => {
    configureNetwork({
      infoServers: ['https://info1.edge.app'],
      referralServers: ['https://referral1.edge.app'],
      notificationServers: ['https://push1.edge.app'],
      resolveServers: stackServerResolver(stackServers('p07'))
    })
    try {
      const urls: string[] = []
      const fetch = recordingFetch(urls)
      await fetchInfo('v1/probe', undefined, 1000, fetch)
      await fetchRates('v3/rates', undefined, 1000, fetch)
      await fetchRates('v2/coinrankList', undefined, 1000, fetch)
      await fetchPush('v2/device', undefined, 1000, fetch)
      await fetchReferral('ref', undefined, 1000, fetch)
      expect(urls).toEqual([
        'https://info.p07.edgetest.co/v1/probe',
        'https://rates.p07.edgetest.co/v3/rates',
        'https://rates.p07.edgetest.co/v2/coinrankList',
        'https://push.p07.edgetest.co/v2/device',
        'https://referral.p07.edgetest.co/ref'
      ])
    } finally {
      // Back to the module's own lists for the other cases in this file:
      configureNetwork({ resolveServers: async (_service, servers) => servers })
    }
  })
})

/**
 * The client forwards `--stack` to the engine it spawns, and never `-t`
 * beside it. Read off the `--no-spawn` hint, which prints the same list of
 * flags the spawn uses.
 */
describe('ensureEngine under --stack', () => {
  let home: string
  let homedir: jest.SpiedFunction<typeof os.homedir>
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-stack-'))
    homedir = jest.spyOn(os, 'homedir').mockReturnValue(home)
  })
  afterEach(() => {
    homedir.mockRestore()
    fs.rmSync(home, { recursive: true, force: true })
  })

  it('forwards --stack to the engine', async () => {
    const mode = resolveServerMode({
      test: false,
      fileTestMode: true,
      fake: false,
      stack: 'p07'
    })
    let message = ''
    try {
      await ensureEngine({
        appId: 'edge.app',
        directory: path.join(home, 'data'),
        testMode: mode.testMode,
        loginServer: mode.loginServer,
        stack: mode.stack,
        noSpawn: true,
        deps: { ping: async () => false }
      })
    } catch (error: unknown) {
      message = String(error)
    }
    expect(message).toContain('--stack=p07')
    expect(message).not.toMatch(/ -t( |$)/)
  })
})
