import { describe, expect, it, jest } from '@jest/globals'
import { type Disklet, makeMemoryDisklet } from 'disklet'
import type { EdgeFetchFunction, EdgeFetchResponse } from 'edge-core-js'

import type * as ConfigModule from '../../config'
import type * as NetworkModule from '../../util/network'

// `makeReactNativeDisklet()` is the app's document storage, which
// `loadE2eStack()` reads by default. Each case points it at its own disklet:
let mockCaseDisklet: Disklet | undefined
jest.mock('disklet', () => ({
  ...jest.requireActual<object>('disklet'),
  makeReactNativeDisklet: () => mockCaseDisklet
}))

// The rollup check would keep running after the file finishes:
jest.mock('../../util/versionCheck', () => ({
  checkAppVersion: async () => {}
}))

interface FreshModules {
  config: typeof ConfigModule
  network: typeof NetworkModule
}

/**
 * Loads `config`, `e2eStack` and `network` together in a fresh registry, so
 * each case starts with an empty stack cache and reads its own disklet.
 */
function freshModules(disklet: Disklet): FreshModules {
  let out: FreshModules | undefined
  jest.isolateModules(() => {
    mockCaseDisklet = disklet
    const config: typeof ConfigModule = require('../../config')
    Object.assign(config.CONFIG, {
      ENABLE_E2E_STACKS: false,
      ENABLE_MAESTRO_BUILD: false,
      ENABLE_TEST_SERVERS: undefined,
      LOGIN_SERVER: undefined,
      INFO_SERVER: undefined
    })
    require('../../util/e2eStack')
    out = { config, network: require('../../util/network') }
  })
  if (out == null) throw new Error('no modules')
  return out
}

/** A fetch that records each URL it is asked for and answers 200. */
function makeRecordingFetch(): {
  fetch: EdgeFetchFunction
  urls: string[]
} {
  const urls: string[] = []
  const fetch: EdgeFetchFunction = async uri => {
    urls.push(uri)
    return {
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => '{}'
    } as unknown as EdgeFetchResponse
  }
  return { fetch, urls }
}

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

describe('fetchInfo', () => {
  it('picks its servers when called, not when imported', async () => {
    const { config, network } = freshModules(makeMemoryDisklet())
    config.CONFIG.INFO_SERVER = ['https://info.local.test']
    const { fetch, urls } = makeRecordingFetch()
    await network.fetchInfo('v1/ping', undefined, 5000, fetch)
    expect(urls).toEqual(['https://info.local.test/v1/ping'])
  })

  it('reaches only the saved stack, once it is read', async () => {
    const disklet = makeMemoryDisklet()
    await disklet.setText('e2eStack.json', '{"name":"p07"}')
    let release = (): void => {}
    const released = new Promise<void>(resolve => {
      release = resolve
    })
    const getText = disklet.getText.bind(disklet)
    disklet.getText = async (path: string) => {
      await released
      return await getText(path)
    }
    const { config, network } = freshModules(disklet)
    config.CONFIG.ENABLE_E2E_STACKS = true
    config.CONFIG.ENABLE_TEST_SERVERS = true
    const { fetch, urls } = makeRecordingFetch()

    const pending = network.fetchInfo('v1/ping', undefined, 5000, fetch)
    await flushMicrotasks()
    expect(urls).toEqual([])
    release()
    await pending
    expect(urls).toEqual(['https://info.p07.edgetest.co/v1/ping'])
  })
})
