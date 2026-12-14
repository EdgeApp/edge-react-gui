import { describe, expect, it, jest } from '@jest/globals'
import { type Disklet, makeMemoryDisklet } from 'disklet'

import type * as DeviceSettingsModule from '../../actions/DeviceSettingsActions'
import type * as ConfigModule from '../../config'
import type * as E2eStackModule from '../../util/e2eStack'
import {
  type FakeServerConfig,
  flushMicrotasks,
  makeDeferredStackDisklet,
  makeStackDisklet,
  P07_ALL_SERVERS,
  P07_SERVERS,
  setFakeServerConfig
} from '../../util/fake/fakeE2eStack'
import {
  INFO_TEST_SERVER,
  LOGIN_TEST_SERVER,
  SYNC_TEST_SERVER
} from '../../util/maestro'

// `makeReactNativeDisklet()` is the app's document storage, which
// `loadE2eStack()` reads by default. Each case points it at its own disklet:
let mockCaseDisklet: Disklet | undefined
jest.mock('disklet', () => ({
  ...jest.requireActual<object>('disklet'),
  makeReactNativeDisklet: () => mockCaseDisklet
}))

interface FreshModules {
  config: typeof ConfigModule
  e2eStack: typeof E2eStackModule
  settings: typeof DeviceSettingsModule
}

/**
 * Loads `config`, `e2eStack` and the device settings together in a fresh
 * registry, so each case starts with an empty stack cache, as a new launch
 * does. `makeReactNativeDisklet()` returns the case's disklet there, which is
 * what `loadE2eStack()` and the device settings read.
 */
function freshModules(
  disklet: Disklet,
  flags: FakeServerConfig = {}
): FreshModules {
  let out: FreshModules | undefined
  jest.isolateModules(() => {
    mockCaseDisklet = disklet
    const config: typeof ConfigModule = require('../../config')
    setFakeServerConfig(config.CONFIG, flags)
    out = {
      config,
      e2eStack: require('../../util/e2eStack'),
      settings: require('../../actions/DeviceSettingsActions')
    }
  })
  if (out == null) throw new Error('no modules')
  return out
}

describe('loadE2eStack', () => {
  it('finds no stack, and says nothing, without a file', async () => {
    const warn = jest.spyOn(console, 'warn')
    try {
      const { e2eStack } = freshModules(await makeStackDisklet(), {
        ENABLE_E2E_STACKS: true
      })
      expect(await e2eStack.loadE2eStack()).toBe(null)
      expect(e2eStack.e2eStackName()).toBe(null)
      expect(e2eStack.e2eStackServers()).toBe(null)
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('loads a saved stack', async () => {
    const { e2eStack } = freshModules(
      await makeStackDisklet('{"name":"p07"}'),
      {
        ENABLE_E2E_STACKS: true
      }
    )
    expect(await e2eStack.loadE2eStack()).toBe('p07')
    expect(e2eStack.e2eStackName()).toBe('p07')
  })

  it('builds all seven hosts under edgetest.co, with wss for change', async () => {
    const { e2eStack } = freshModules(
      await makeStackDisklet('{"name":"p07"}'),
      {
        ENABLE_E2E_STACKS: true
      }
    )
    await e2eStack.loadE2eStack()
    expect(e2eStack.E2E_STACK_DOMAIN).toBe('edgetest.co')
    expect(e2eStack.e2eStackServers()).toEqual(P07_ALL_SERVERS)
  })

  it('reads nothing and gives no servers without the flag', async () => {
    const disklet = await makeStackDisklet('{"name":"p07"}')
    const getText = jest.spyOn(disklet, 'getText')
    const { e2eStack } = freshModules(disklet)
    expect(await e2eStack.loadE2eStack()).toBe(null)
    expect(getText).not.toHaveBeenCalled()
    expect(e2eStack.e2eStackName()).toBe(null)
    expect(e2eStack.e2eStackServers()).toBe(null)
    expect(e2eStack.e2eStackLabel()).toBe(null)
    expect(e2eStack.chooseCoreServers()).toEqual({})
  })

  it('reads a malformed file or a bad name as no stack, and says why', async () => {
    const warn = jest.spyOn(console, 'warn')
    try {
      for (const file of [
        'not json',
        '{}',
        '{"name":7}',
        '{"name":"p7"}',
        '{"name":"p007"}',
        '{"name":"x07"}'
      ]) {
        warn.mockClear()
        const { e2eStack } = freshModules(await makeStackDisklet(file), {
          ENABLE_E2E_STACKS: true
        })
        expect(await e2eStack.loadE2eStack()).toBe(null)
        expect(e2eStack.e2eStackServers()).toBe(null)
        expect(warn).toHaveBeenCalledTimes(1)
        expect(warn.mock.calls[0][0]).toBe(
          'loadE2eStack: ignoring e2eStack.json'
        )
      }
      expect(warn.mock.calls[0][1]).toContain('Invalid test stack name')
    } finally {
      warn.mockRestore()
    }
  })

  it('reads the file once', async () => {
    const disklet = await makeStackDisklet('{"name":"p07"}')
    const getText = jest.spyOn(disklet, 'getText')
    const { e2eStack } = freshModules(disklet, { ENABLE_E2E_STACKS: true })
    const [first, second] = await Promise.all([
      e2eStack.loadE2eStack(),
      e2eStack.loadE2eStack()
    ])
    expect(await e2eStack.loadE2eStack()).toBe('p07')
    expect([first, second]).toEqual(['p07', 'p07'])
    expect(getText).toHaveBeenCalledTimes(1)
  })

  it('reads a file that is there but fails to read as no stack, and says why', async () => {
    const warn = jest.spyOn(console, 'warn')
    try {
      const disklet = await makeStackDisklet('{"name":"p07"}')
      disklet.getText = async () => {
        throw new Error('protected data unavailable')
      }
      const { e2eStack } = freshModules(disklet, { ENABLE_E2E_STACKS: true })
      expect(await e2eStack.loadE2eStack()).toBe(null)
      expect(e2eStack.e2eStackServers()).toBe(null)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]).toEqual([
        'loadE2eStack: cannot read e2eStack.json',
        'Error: protected data unavailable'
      ])
    } finally {
      warn.mockRestore()
    }
  })

  it('gives up on a read that never answers, and says so', async () => {
    const warn = jest.spyOn(console, 'warn')
    try {
      const disklet = await makeStackDisklet('{"name":"p07"}')
      disklet.getText = async () => await new Promise<string>(() => {})
      const { e2eStack } = freshModules(disklet, { ENABLE_E2E_STACKS: true })
      let result: string | null | undefined
      const loading = e2eStack.loadE2eStack().then(name => {
        result = name
      })
      await flushMicrotasks()
      jest.advanceTimersByTime(e2eStack.E2E_STACK_READ_TIMEOUT_MS - 1)
      await flushMicrotasks()
      expect(result).toBe(undefined)
      jest.advanceTimersByTime(1)
      await loading
      expect(result).toBe(null)
      expect(e2eStack.e2eStackServers()).toBe(null)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0][0]).toContain('no answer from e2eStack.json')
    } finally {
      warn.mockRestore()
    }
  })

  it('knows a stack name', () => {
    const { e2eStack } = freshModules(makeMemoryDisklet())
    expect(e2eStack.isE2eStackName('p07')).toBe(true)
    expect(e2eStack.isE2eStackName('p99')).toBe(true)
    for (const name of ['p7', 'p007', 'x07', 'P07', '', undefined, 7])
      expect(e2eStack.isE2eStackName(name)).toBe(false)
  })
})

describe('saveE2eStack', () => {
  it('writes the name to e2eStack.json', async () => {
    const disklet = makeMemoryDisklet()
    const { e2eStack } = freshModules(disklet, { ENABLE_E2E_STACKS: true })
    await e2eStack.saveE2eStack('p07', disklet)
    expect(JSON.parse(await disklet.getText('e2eStack.json'))).toEqual({
      name: 'p07'
    })
  })

  it('refuses without the flag or with a bad name', async () => {
    const disklet = makeMemoryDisklet()
    const off = freshModules(disklet)
    await expect(off.e2eStack.saveE2eStack('p07', disklet)).rejects.toThrow(
      'Test stacks are disabled in this build'
    )
    const on = freshModules(disklet, { ENABLE_E2E_STACKS: true })
    for (const name of ['p7', 'x07', ''])
      await expect(on.e2eStack.saveE2eStack(name, disklet)).rejects.toThrow(
        'Invalid test stack name'
      )
    expect(await disklet.list()).toEqual({})
  })

  it('leaves the running app on the servers it loaded', async () => {
    const disklet = makeMemoryDisklet()
    const { e2eStack } = freshModules(disklet, { ENABLE_E2E_STACKS: true })
    expect(await e2eStack.loadE2eStack()).toBe(null)
    await e2eStack.saveE2eStack('p07', disklet)
    expect(await e2eStack.loadE2eStack()).toBe(null)
    expect(e2eStack.e2eStackName()).toBe(null)
    expect(e2eStack.e2eStackServers()).toBe(null)
  })

  it('saves the stack a link names and asks for a restart', async () => {
    const disklet = makeMemoryDisklet()
    const { e2eStack } = freshModules(disklet, { ENABLE_E2E_STACKS: true })
    expect(await e2eStack.saveE2eStackFromLink('p07', disklet)).toEqual({
      title: 'Test stack set: p07',
      message: 'Close and reopen the app to use it.'
    })
    expect(JSON.parse(await disklet.getText('e2eStack.json'))).toEqual({
      name: 'p07'
    })
  })
})

describe('e2eStackLabel', () => {
  it('names a cached stack', async () => {
    const { e2eStack } = freshModules(
      await makeStackDisklet('{"name":"p07"}'),
      {
        ENABLE_E2E_STACKS: true
      }
    )
    expect(e2eStack.e2eStackLabel()).toBe(null)
    await e2eStack.loadE2eStack()
    expect(e2eStack.e2eStackLabel()).toBe('Test stack: p07')
  })
})

describe('chooseCoreServers', () => {
  const tester = {
    loginServer: LOGIN_TEST_SERVER,
    infoServer: INFO_TEST_SERVER,
    syncServer: SYNC_TEST_SERVER
  }

  it('sets no servers in production', async () => {
    const { e2eStack } = freshModules(await makeStackDisklet(), {
      ENABLE_E2E_STACKS: true
    })
    await e2eStack.loadE2eStack()
    expect(e2eStack.chooseCoreServers()).toEqual({})
  })

  it('uses the tester hosts when the build does', async () => {
    for (const flags of [
      { ENABLE_TEST_SERVERS: true },
      { ENABLE_MAESTRO_BUILD: true }
    ]) {
      const { e2eStack } = freshModules(await makeStackDisklet(), flags)
      expect(e2eStack.chooseCoreServers()).toEqual(tester)
    }
    const { e2eStack } = freshModules(await makeStackDisklet(), {
      ENABLE_MAESTRO_BUILD: true,
      ENABLE_TEST_SERVERS: false
    })
    expect(e2eStack.chooseCoreServers()).toEqual({})
  })

  it('puts config.json’s login and info servers over the tester hosts', async () => {
    const { e2eStack } = freshModules(await makeStackDisklet(), {
      ENABLE_TEST_SERVERS: true,
      LOGIN_SERVER: ['http://login.local'],
      INFO_SERVER: ['http://info.local']
    })
    expect(e2eStack.chooseCoreServers()).toEqual({
      loginServer: ['http://login.local'],
      infoServer: ['http://info.local'],
      syncServer: SYNC_TEST_SERVER
    })
    const empty = freshModules(await makeStackDisklet(), {
      LOGIN_SERVER: [],
      INFO_SERVER: []
    })
    expect(empty.e2eStack.chooseCoreServers()).toEqual({})
  })

  it('puts a saved stack over all of them', async () => {
    const { e2eStack } = freshModules(
      await makeStackDisklet('{"name":"p07"}'),
      {
        ENABLE_E2E_STACKS: true,
        ENABLE_MAESTRO_BUILD: true,
        ENABLE_TEST_SERVERS: true,
        LOGIN_SERVER: ['http://login.local'],
        INFO_SERVER: ['http://info.local']
      }
    )
    await e2eStack.loadE2eStack()
    expect(e2eStack.chooseCoreServers()).toEqual(P07_SERVERS)
  })
})

describe('infoServerList', () => {
  it('gives the stack’s info host alone', async () => {
    const { e2eStack } = freshModules(
      await makeStackDisklet('{"name":"p07"}'),
      {
        ENABLE_E2E_STACKS: true,
        ENABLE_TEST_SERVERS: true,
        INFO_SERVER: ['http://info.local']
      }
    )
    expect(await e2eStack.infoServerList()).toEqual([
      'https://info.p07.edgetest.co'
    ])
  })

  it('gives config.json’s INFO_SERVER alone, even with test servers on', async () => {
    const { e2eStack } = freshModules(await makeStackDisklet(), {
      ENABLE_E2E_STACKS: true,
      ENABLE_TEST_SERVERS: true,
      INFO_SERVER: ['http://info.local']
    })
    expect(await e2eStack.infoServerList()).toEqual(['http://info.local'])
  })

  it('gives the tester host alone when the build uses test servers', async () => {
    for (const flags of [
      { ENABLE_TEST_SERVERS: true },
      { ENABLE_TEST_SERVERS: true, INFO_SERVER: [] },
      { ENABLE_MAESTRO_BUILD: true }
    ]) {
      const { e2eStack } = freshModules(await makeStackDisklet(), flags)
      expect(await e2eStack.infoServerList()).toEqual([INFO_TEST_SERVER])
    }
  })

  it('gives the two production hosts alone otherwise', async () => {
    const { e2eStack } = freshModules(await makeStackDisklet(), {
      ENABLE_E2E_STACKS: true
    })
    expect(await e2eStack.infoServerList()).toEqual([
      'https://info1.edge.app',
      'https://info2.edge.app'
    ])
  })

  it('waits for the saved stack to be read', async () => {
    const { disklet, release } = makeDeferredStackDisklet('{"name":"p07"}')
    const { e2eStack } = freshModules(disklet, { ENABLE_E2E_STACKS: true })
    let servers: string[] | undefined
    const pending = e2eStack.infoServerList().then(list => {
      servers = list
    })
    await flushMicrotasks()
    expect(servers).toBe(undefined)
    release()
    await pending
    expect(servers).toEqual(['https://info.p07.edgetest.co'])
  })
})

describe('the keys cache', () => {
  const keys = {
    keys: { a: 1 },
    fetchedAt: 1,
    assuranceLevel: undefined,
    attested: undefined
  }

  /** Launches with the saved stack, and its device settings loaded. */
  async function launch(
    disklet: Disklet,
    flags: FakeServerConfig = { ENABLE_E2E_STACKS: true }
  ): Promise<FreshModules> {
    const modules = freshModules(disklet, flags)
    await modules.e2eStack.loadE2eStack()
    await modules.settings.initDeviceSettings()
    return modules
  }

  it('drops keys the old stack sends after a switch', async () => {
    const disklet = await makeStackDisklet('{"name":"p07"}')
    const before = await launch(disklet)
    await before.e2eStack.saveE2eStack('p08', disklet)
    // A late background refresh from p07's servers:
    await before.settings.writeKeysCache(keys)
    const saved = JSON.parse(await disklet.getText('DeviceSettings.json'))
    expect(saved.keysCache.stack).toBe('p07')

    const after = await launch(disklet)
    expect(after.e2eStack.e2eStackName()).toBe('p08')
    expect(after.settings.getKeysCache()).toBe(undefined)
  })

  it("keeps the stack's own keys for its next launch", async () => {
    const disklet = await makeStackDisklet('{"name":"p08"}')
    await (await launch(disklet)).settings.writeKeysCache(keys)
    const next = await launch(disklet)
    expect(next.settings.getKeysCache()).toEqual({ ...keys, stack: 'p08' })
  })

  it("drops the other servers' keys on a stack, and a stack's off it", async () => {
    const disklet = makeMemoryDisklet()
    const plain = await launch(disklet)
    await plain.settings.writeKeysCache(keys)
    expect(plain.settings.getKeysCache()).toEqual(keys)

    await plain.e2eStack.saveE2eStack('p07', disklet)
    const stacked = await launch(disklet)
    expect(stacked.settings.getKeysCache()).toBe(undefined)
    await stacked.settings.writeKeysCache(keys)

    await disklet.delete('e2eStack.json')
    expect((await launch(disklet)).settings.getKeysCache()).toBe(undefined)
  })

  /** Launches once with `cache` saved as the keys cache. */
  async function launchWithCache(
    stackFile: string | undefined,
    cache: object,
    flags?: FakeServerConfig
  ): Promise<FreshModules> {
    const disklet = await makeStackDisklet(stackFile)
    await disklet.setText(
      'DeviceSettings.json',
      JSON.stringify({ keysCache: cache })
    )
    return await launch(disklet, flags)
  }

  it('tags nothing and keeps an untagged cache without the flag', async () => {
    const disklet = await makeStackDisklet('{"name":"p07"}')
    const off = await launch(disklet, {})
    await off.settings.writeKeysCache(keys)
    expect(off.settings.getKeysCache()).toEqual(keys)
    const saved = JSON.parse(await disklet.getText('DeviceSettings.json'))
    expect(saved.keysCache).toEqual(keys)
    expect((await launch(disklet, {})).settings.getKeysCache()).toEqual(keys)
  })

  it("drops a stack's cache without the flag", async () => {
    const off = await launchWithCache(
      '{"name":"p07"}',
      { ...keys, stack: 'p07' },
      {}
    )
    expect(off.settings.getKeysCache()).toBe(undefined)
  })

  it("keeps a stack's cache on that stack", async () => {
    const on = await launchWithCache('{"name":"p07"}', {
      ...keys,
      stack: 'p07'
    })
    expect(on.settings.getKeysCache()).toEqual({ ...keys, stack: 'p07' })
  })

  it("drops a stack's cache on another stack", async () => {
    const on = await launchWithCache('{"name":"p08"}', {
      ...keys,
      stack: 'p07'
    })
    expect(on.settings.getKeysCache()).toBe(undefined)
  })

  it("drops a stack's cache with the flag but no stack", async () => {
    const on = await launchWithCache(undefined, { ...keys, stack: 'p07' })
    expect(on.settings.getKeysCache()).toBe(undefined)
  })
})

describe('stackOr', () => {
  const fallback = ['https://fallback.example.test']

  it('gives the stack’s host for rates, push and referral', async () => {
    const { e2eStack } = freshModules(
      await makeStackDisklet('{"name":"p07"}'),
      {
        ENABLE_E2E_STACKS: true
      }
    )
    expect(await e2eStack.stackOr('rates', fallback)).toEqual([
      'https://rates.p07.edgetest.co'
    ])
    expect(await e2eStack.stackOr('push', fallback)).toEqual([
      'https://push.p07.edgetest.co'
    ])
    expect(await e2eStack.stackOr('referral', fallback)).toEqual([
      'https://referral.p07.edgetest.co'
    ])
  })

  it('gives the fallback without a saved stack', async () => {
    const { e2eStack } = freshModules(await makeStackDisklet(), {
      ENABLE_E2E_STACKS: true
    })
    expect(await e2eStack.stackOr('rates', fallback)).toBe(fallback)
    expect(await e2eStack.stackOr('push', fallback)).toBe(fallback)
    expect(await e2eStack.stackOr('referral', fallback)).toBe(fallback)
  })

  it('gives the fallback without the flag, even with a saved stack', async () => {
    const { e2eStack } = freshModules(await makeStackDisklet('{"name":"p07"}'))
    expect(await e2eStack.stackOr('rates', fallback)).toBe(fallback)
  })
})

describe('stackSwapInit', () => {
  const lists = {
    infoServers: ['https://info.p07.edgetest.co'],
    ratesServers: ['https://rates.p07.edgetest.co'],
    ratesServersV3: ['https://rates.p07.edgetest.co']
  }

  it('gives an enabled plugin the stack’s info and rates lists', async () => {
    const { e2eStack } = freshModules(
      await makeStackDisklet('{"name":"p07"}'),
      {
        ENABLE_E2E_STACKS: true
      }
    )
    await e2eStack.loadE2eStack()
    expect(e2eStack.stackSwapInit(true)).toEqual(lists)
    expect(e2eStack.stackSwapInit({ apiKey: 'k', infoServers: ['x'] })).toEqual(
      { apiKey: 'k', ...lists }
    )
    expect(e2eStack.stackSwapInit(false)).toBe(false)
  })

  it('returns the init unchanged without a stack', async () => {
    const { e2eStack } = freshModules(await makeStackDisklet(), {
      ENABLE_E2E_STACKS: true
    })
    await e2eStack.loadE2eStack()
    const init = { apiKey: 'k' }
    expect(e2eStack.stackSwapInit(init)).toBe(init)
    expect(e2eStack.stackSwapInit(true)).toBe(true)
    expect(e2eStack.stackSwapInit(false)).toBe(false)
  })
})
