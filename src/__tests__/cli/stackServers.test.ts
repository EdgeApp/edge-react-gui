import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import fs from 'fs'
import os from 'os'
import path from 'path'

import STACK_FIXTURE_KEYS from '../../../e2e/fixtures/stack/apiKeys.json'
import { POOL } from '../../../e2e/runner/stacks/names'
import { ensureEngine } from '../../cli/client/spawnEngine'
import { UsageError } from '../../cli/command'
import {
  defaultDirectory,
  defaultStackDirectory,
  resolveDirectory
} from '../../cli/engine/cliConfig'
import { profileHash } from '../../cli/engine/discovery'
import { EngineUsageError, parseEngineArgs } from '../../cli/engine/engineArgs'
import { EventHub } from '../../cli/engine/events'
import { FAKE_SERVERS } from '../../cli/engine/fakeServers'
import {
  buildPluginsInit,
  coreServersFor,
  engineServerPlan,
  makeCoreContext
} from '../../cli/engine/makeCoreContext'
import { resolveServerMode } from '../../cli/engine/serverMode'
import { loadStackKeys, stackKeysPath } from '../../cli/engine/stackKeys'
import {
  isStackName,
  serverFlagsError,
  STACK_POOL_SIZE,
  stackServerResolver,
  stackServers,
  stackSwapInit
} from '../../cli/engine/stackServers'
import { isTesterConfig, TESTER_SERVERS } from '../../cli/engine/testerServers'
import { parseCliArgs } from '../../cli/parseArgs'
import { resolvePluginMaps } from '../../configKeysMerge'
import { buildSwapPlugins } from '../../util/corePluginsTable'
import { e2eStackServersFor, isE2eStackName } from '../../util/e2eStack'
import {
  P07_ALL_SERVERS,
  P07_SERVERS,
  P07_SWAP_LISTS
} from '../../util/fake/fakeE2eStack'
import { makeRecordingFetch } from '../../util/fake/fakeFetch'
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
 * Every case here is offline. What is pinned is which hosts each part of
 * the CLI is handed, which key it signs with, and that the client and the
 * engine hash one profile. The swap plugins are handed the stack's lists,
 * but the installed edge-exchange-plugins does not read them.
 */
/** Stack p07's hosts as the CLI maps them: the GUI's, without `logs`. */
const { logsServer: _logs, ...P07_CLI_SERVERS } = P07_ALL_SERVERS

describe('isStackName', () => {
  it('accepts exactly the runner pool, p01 to p32', () => {
    expect(STACK_POOL_SIZE).toBe(POOL.length)
    for (let n = 0; n < 100; ++n) {
      const name = `p${String(n).padStart(2, '0')}`
      expect({ name, ok: isStackName(name) }).toEqual({
        name,
        ok: POOL.includes(name)
      })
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
    expect(stackServers('p07')).toStrictEqual(P07_CLI_SERVERS)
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

describe("a stack's data directory", () => {
  it('refuses the production data directory on both halves', () => {
    for (const argv of [
      ['--stack=p07', '-d', defaultDirectory()],
      [`--directory=${defaultDirectory()}/.`, '--stack', 'p07']
    ]) {
      expect(clientUsage(argv)).toContain('production data directory')
      expect(engineUsage(argv)).toContain('production data directory')
    }
    // Another spelling of it, through a symlink, is still it:
    const real = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-prod-'))
    const link = `${real}-link`
    fs.mkdirSync(path.join(real, '.config', 'edge-cli'), { recursive: true })
    fs.symlinkSync(real, link)
    jest.spyOn(os, 'homedir').mockReturnValue(real)
    try {
      expect(
        clientUsage(['--stack=p07', '-d', `${link}/.config/edge-cli`])
      ).toContain('production data directory')
    } finally {
      jest.restoreAllMocks()
      fs.rmSync(link, { force: true })
      fs.rmSync(real, { recursive: true, force: true })
    }
    expect(parseCliArgs(['-d', defaultDirectory()]).options.directory).toBe(
      defaultDirectory()
    )
    expect(
      parseCliArgs(['--stack=p07', '-d', '/tmp/stack-data']).options.directory
    ).toBe('/tmp/stack-data')
  })

  it("defaults to the stack's own and ignores the config file's", () => {
    const file = { directory: defaultDirectory(), workingDir: '/tmp/w' }
    expect(resolveDirectory({ file, stack: 'p07' })).toBe(
      defaultStackDirectory('p07')
    )
    expect(defaultStackDirectory('p07')).not.toBe(defaultDirectory())
    expect(resolveDirectory({ explicit: '/tmp/d', file, stack: 'p07' })).toBe(
      '/tmp/d'
    )
    expect(resolveDirectory({ file })).toBe(defaultDirectory())
    expect(resolveDirectory({ file: { workingDir: '/tmp/w' } })).toBe('/tmp/w')
    expect(resolveDirectory({ file: {} })).toBe(defaultDirectory())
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

/**
 * The CLI keeps its own copy of the GUI's stack mapping, because the GUI's
 * module reads the app's saved stack. The two must agree, or one run's app
 * and CLI would talk to different hosts.
 */
describe('the CLI and the GUI map a stack alike', () => {
  it('accept the same names', () => {
    for (let n = 0; n < 100; ++n) {
      const name = `p${String(n).padStart(2, '0')}`
      expect({ name, cli: isStackName(name) }).toEqual({
        name,
        cli: isE2eStackName(name)
      })
    }
  })

  it('give the same hosts, but for the GUI-only logs host', () => {
    for (const name of ['p01', 'p07', 'p32']) {
      const { logsServer: _logs, ...gui } = e2eStackServersFor(name)
      expect(stackServers(name)).toStrictEqual(gui)
    }
  })

  it('give a swap plugin the same lists', () => {
    expect(stackSwapInit(true, stackServers('p07'))).toStrictEqual(
      P07_SWAP_LISTS
    )
  })
})

describe('coreServersFor', () => {
  it('hands core the stack login, info, sync, change and rates servers', () => {
    const { syncServer, ...rest } = P07_SERVERS
    expect(
      coreServersFor({ testMode: false, stackHosts: stackServers('p07') })
    ).toStrictEqual({ ...rest, syncServer: [syncServer] })
  })

  it('prefers the stack even when testMode is set', () => {
    expect(
      coreServersFor({ testMode: true, stackHosts: stackServers('p07') })
        .loginServer
    ).toBe(P07_SERVERS.loginServer)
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

describe('engineServerPlan', () => {
  it('under a stack: not production, its hosts, its resolver, its keys', async () => {
    const stackKeys = { cli: { apiKey: 'stack-cli', apiSecret: 'bb' } }
    const asked: string[] = []
    const plan = engineServerPlan({ stack: 'p07' }, stack => {
      asked.push(stack)
      return stackKeys
    })
    expect(plan.testMode).toBe(true)
    expect(plan.servers).toStrictEqual(
      coreServersFor({ testMode: true, stackHosts: stackServers('p07') })
    )
    expect(plan.stackHosts).toStrictEqual(stackServers('p07'))
    expect(asked).toEqual(['p07'])
    expect(plan.stackKeys).toBe(stackKeys)
    expect(plan.stackKeysFile).toBe(stackKeysPath('p07'))
    // keys.json's plugin keys never reach a stack's hosts:
    expect(plan.localPluginKeys).toBe(false)
    expect(
      await plan.resolveServers?.('info', ['https://info1.edge.app'])
    ).toEqual([P07_SERVERS.infoServer])
  })

  it('without a stack: the tester fleet or production, no resolver, no stack keys', () => {
    const readStackKeys = jest.fn(loadStackKeys)
    for (const testMode of [true, false]) {
      expect(engineServerPlan({ testMode }, readStackKeys)).toStrictEqual({
        testMode,
        servers: coreServersFor({ testMode }),
        localPluginKeys: true
      })
    }
    expect(engineServerPlan({}).testMode).toBe(false)
    expect(readStackKeys).not.toHaveBeenCalled()
  })
})

/**
 * A stack's own pairs, which only its handle holds, come from
 * `~/.edge-cli/stacks/<name>.json`; the fixture adds the app pair every
 * stack registers.
 */
describe('loadStackKeys', () => {
  let home: string
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-keys-'))
    jest.spyOn(os, 'homedir').mockReturnValue(home)
  })
  afterEach(() => {
    jest.restoreAllMocks()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const write = (name: string, value: unknown): void => {
    fs.mkdirSync(path.join(home, '.edge-cli', 'stacks'), { recursive: true })
    fs.writeFileSync(
      path.join(home, '.edge-cli', 'stacks', `${name}.json`),
      JSON.stringify(value)
    )
  }

  it('reads the file under ~/.edge-cli/stacks named for the stack', () => {
    expect(stackKeysPath('p07')).toBe(
      path.join(home, '.edge-cli', 'stacks', 'p07.json')
    )
  })

  it('has only the fixture app pair when the stack has no key file', () => {
    expect(loadStackKeys('p07')).toStrictEqual({ app: STACK_FIXTURE_KEYS.app })
  })

  it("takes a stack handle's pairs beside the fixture's app pair", () => {
    const cli = { apiKey: 'stack-cli', apiSecret: 'bb' }
    const harness = { apiKey: 'stack-harness', apiSecret: 'cc' }
    write('p07', {
      version: 3,
      name: 'p07',
      control: { url: 'https://control.p07.edgetest.co', token: 't' },
      apiKeys: { harness, cli }
    })
    expect(loadStackKeys('p07')).toStrictEqual({
      app: STACK_FIXTURE_KEYS.app,
      harness,
      cli
    })
    // The app pair is always the fixture's:
    const app = { apiKey: 'other-app', apiSecret: 'dd' }
    write('p08', { apiKeys: { app, cli } })
    expect(loadStackKeys('p08')).toStrictEqual({
      app: STACK_FIXTURE_KEYS.app,
      cli
    })
  })

  it('refuses the handle of a stack that has ended, naming the file', () => {
    const cli = { apiKey: 'stack-cli', apiSecret: 'bb' }
    const expiresAt = '2026-12-02T10:00:00.000Z'
    write('p07', { name: 'p07', expiresAt, apiKeys: { cli } })
    expect(
      loadStackKeys('p07', new Date('2026-12-02T09:59:59Z')).cli
    ).toStrictEqual(cli)
    expect(() => loadStackKeys('p07', new Date(expiresAt))).toThrow(
      `${stackKeysPath('p07')} is from a stack that ended at ${expiresAt}`
    )
  })

  it('refuses a file with no cli pair, rather than asking for the file', () => {
    const cli = { apiKey: 'stack-cli', apiSecret: 'bb' }
    // A version 2 handle, and the pairs without their `apiKeys`:
    for (const file of [{ version: 2, name: 'p07' }, { cli }]) {
      write('p07', file)
      expect(() => loadStackKeys('p07')).toThrow(
        `${stackKeysPath('p07')} holds no cli key pair under "apiKeys"`
      )
    }
  })

  it("refuses another stack's handle, and a file of the wrong shape", () => {
    write('p07', { name: 'p08', apiKeys: {} })
    expect(() => loadStackKeys('p07')).toThrow(
      `${stackKeysPath('p07')} holds the keys of stack p08, not p07`
    )
    // A running engine keeps its old pair until it is stopped:
    expect(() => loadStackKeys('p07')).toThrow(
      'and run engine-stop with the same --stack and -d'
    )
    // The secret by the harness's own rule, which takes no uppercase hex:
    for (const cli of [
      { apiKey: 'k' },
      { apiKey: 'k', apiSecret: 'zz' },
      { apiKey: 'k', apiSecret: 'AB' }
    ]) {
      write('p07', { apiKeys: { cli } })
      expect(() => loadStackKeys('p07')).toThrow(
        `Invalid stack key file at ${stackKeysPath('p07')}`
      )
    }
  })
})

describe('makeCoreContext under a stack', () => {
  it('refuses the production directory for a caller that skipped the parsers', async () => {
    await expect(
      makeCoreContext({
        stack: 'p07',
        directory: defaultDirectory(),
        events: new EventHub()
      })
    ).rejects.toThrow(/production/)
  })
})

describe('stackSwapInit', () => {
  const stack = stackServers('p07')
  const lists = P07_SWAP_LISTS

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
      stackHosts: stack
    })
    const swapIds = new Set(
      Object.keys(
        buildSwapPlugins({
          ...resolvePluginMaps(
            { corePlugins: {}, swapPlugins: {} },
            { corePlugins: {}, swapPlugins: {} }
          ),
          betaFeatures: false
        })
      )
    )
    let swaps = 0
    for (const [id, init] of Object.entries(staged)) {
      const before = plain[id]
      if (before === false || before == null) {
        expect(init).toStrictEqual(before)
      } else if (swapIds.has(id)) {
        // Every enabled swap plugin gains the lists:
        ++swaps
        expect({ id, init }).toEqual({
          id,
          init: expect.objectContaining(lists)
        })
      } else {
        // Currency plugins are left alone:
        expect(init).toStrictEqual(before)
      }
    }
    expect(swaps).toBeGreaterThan(0)
  })
})

describe('the info and rates servers under a stack', () => {
  it('the stack resolver sends info, rates, push and referral to the stack', async () => {
    configureNetwork({
      infoServers: ['https://info1.edge.app'],
      referralServers: ['https://referral1.edge.app'],
      notificationServers: ['https://push1.edge.app'],
      resolveServers: stackServerResolver(stackServers('p07'))
    })
    try {
      const { fetch, urls } = makeRecordingFetch()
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
      // A resolver cannot be removed, so the other cases get a
      // pass-through one; the info, referral and push lists stay as set here:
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
