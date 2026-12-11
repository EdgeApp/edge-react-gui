import { describe, expect, it, jest } from '@jest/globals'
import { type Disklet, makeMemoryDisklet } from 'disklet'
import type { EdgeFetchFunction } from 'edge-core-js'

import type * as ConfigModule from '../../config'
import {
  type FakeServerConfig,
  flushMicrotasks,
  makeDeferredStackDisklet,
  makeStackDisklet,
  setFakeServerConfig
} from '../../util/fake/fakeE2eStack'
import { makeTextResponse } from '../../util/fake/fakeFetch'
import { INFO_TEST_SERVER } from '../../util/maestro'
import type * as NetworkModule from '../../util/network'

// `makeReactNativeDisklet()` is the app's document storage, which
// `loadE2eStack()` reads by default. Each case points it at its own disklet:
let mockCaseDisklet: Disklet | undefined
jest.mock('disklet', () => ({
  ...jest.requireActual<object>('disklet'),
  makeReactNativeDisklet: () => mockCaseDisklet
}))

interface FreshModules {
  config: typeof ConfigModule
  network: typeof NetworkModule
}

/**
 * Loads `config`, `e2eStack` and `network` together in a fresh registry, so
 * each case starts with an empty stack cache and reads its own disklet.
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
    return makeTextResponse(200, {})
  }
  return { fetch, urls }
}

describe('fetchInfo', () => {
  it('picks its servers when called, not when imported', async () => {
    const { config, network } = freshModules(makeMemoryDisklet())
    // Set after the import, which must not have fixed the list:
    config.CONFIG.INFO_SERVER = ['https://info.local.test']
    const { fetch, urls } = makeRecordingFetch()
    await network.fetchInfo('v1/ping', undefined, 5000, fetch)
    expect(urls).toEqual(['https://info.local.test/v1/ping'])
  })

  it('reaches only the saved stack, once it is read', async () => {
    const { disklet, release } = makeDeferredStackDisklet('{"name":"p07"}')
    const { network } = freshModules(disklet, {
      ENABLE_E2E_STACKS: true,
      ENABLE_TEST_SERVERS: true
    })
    const { fetch, urls } = makeRecordingFetch()

    const pending = network.fetchInfo('v1/ping', undefined, 5000, fetch)
    await flushMicrotasks()
    expect(urls).toEqual([])
    release()
    await pending
    expect(urls).toEqual(['https://info.p07.edgetest.co/v1/ping'])
  })
})

describe('info servers', () => {
  const ping = async (
    disklet: Disklet,
    flags: FakeServerConfig
  ): Promise<string[]> => {
    const { network } = freshModules(disklet, flags)
    const { fetch, urls } = makeRecordingFetch()
    await network.fetchInfo('v1/ping', undefined, 5000, fetch)
    return urls
  }

  it('asks the stack’s info host alone, ahead of every other setting', async () => {
    expect(
      await ping(await makeStackDisklet('{"name":"p07"}'), {
        ENABLE_E2E_STACKS: true,
        ENABLE_TEST_SERVERS: true,
        INFO_SERVER: ['http://info.local']
      })
    ).toEqual(['https://info.p07.edgetest.co/v1/ping'])
  })

  it('asks config.json’s INFO_SERVER alone, even with test servers on', async () => {
    expect(
      await ping(await makeStackDisklet(), {
        ENABLE_E2E_STACKS: true,
        ENABLE_TEST_SERVERS: true,
        INFO_SERVER: ['http://info.local']
      })
    ).toEqual(['http://info.local/v1/ping'])
  })

  it('asks the tester host alone when the build uses test servers', async () => {
    for (const flags of [
      { ENABLE_TEST_SERVERS: true },
      { ENABLE_TEST_SERVERS: true, INFO_SERVER: [] },
      { ENABLE_MAESTRO_BUILD: true }
    ]) {
      expect(await ping(await makeStackDisklet(), flags)).toEqual([
        `${INFO_TEST_SERVER}/v1/ping`
      ])
    }
  })

  it('asks a production host otherwise', async () => {
    const urls = await ping(await makeStackDisklet(), {
      ENABLE_E2E_STACKS: true
    })
    expect(urls.length).toBe(1)
    expect(['https://info1.edge.app', 'https://info2.edge.app']).toContain(
      new URL(urls[0]).origin
    )
  })
})

describe('rates, push and referral servers', () => {
  it('sends rates, push and referral only to a saved stack', async () => {
    const disklet = await makeStackDisklet('{"name":"p07"}')
    const { network } = freshModules(disklet, { ENABLE_E2E_STACKS: true })
    const { fetch, urls } = makeRecordingFetch()
    await network.fetchRates('v3/rates', undefined, 5000, fetch)
    await network.fetchRates('v2/coinrankList', undefined, 5000, fetch)
    await network.fetchPush('v2/device', undefined, 5000, fetch)
    await network.fetchReferral('ref', undefined, 5000, fetch)
    expect(urls).toEqual([
      'https://rates.p07.edgetest.co/v3/rates',
      'https://rates.p07.edgetest.co/v2/coinrankList',
      'https://push.p07.edgetest.co/v2/device',
      'https://referral.p07.edgetest.co/ref'
    ])
  })

  it('uses the production lists without a stack', async () => {
    const { network } = freshModules(makeMemoryDisklet(), {
      ENABLE_E2E_STACKS: true
    })
    const { config } = require('../../theme/appConfig')
    const host = (url: string): string => new URL(url).origin
    const { fetch, urls } = makeRecordingFetch()
    await network.fetchRates('v3/rates', undefined, 5000, fetch)
    await network.fetchRates('v2/coinrankList', undefined, 5000, fetch)
    await network.fetchPush('v2/device', undefined, 5000, fetch)
    await network.fetchReferral('ref', undefined, 5000, fetch)
    expect(['https://rates3.edge.app', 'https://rates4.edge.app']).toContain(
      host(urls[0])
    )
    expect(['https://rates1.edge.app', 'https://rates2.edge.app']).toContain(
      host(urls[1])
    )
    expect(config.notificationServers).toContain(host(urls[2]))
    expect(config.referralServers).toContain(host(urls[3]))
  })
})
