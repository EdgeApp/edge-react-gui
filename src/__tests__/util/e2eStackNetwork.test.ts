import { describe, expect, it, jest } from '@jest/globals'
import { type Disklet, makeMemoryDisklet } from 'disklet'

import {
  type FakeServerConfig,
  flushMicrotasks,
  makeDeferredStackDisklet,
  makeStackDisklet,
  setFakeServerConfig
} from '../../util/fake/fakeE2eStack'
import { makeRecordingFetch } from '../../util/fake/fakeFetch'
import { INFO_TEST_SERVER } from '../../util/maestro'
import type * as NetworkModule from '../../util/network'

// `makeReactNativeDisklet()` is the app's document storage, which
// `loadE2eStack()` reads by default. Each case points it at its own disklet:
let mockCaseDisklet: Disklet | undefined
jest.mock('disklet', () => ({
  ...jest.requireActual<object>('disklet'),
  makeReactNativeDisklet: () => mockCaseDisklet
}))

const PRODUCTION_LISTS = {
  info: ['https://info1.example', 'https://info2.example'],
  referral: ['https://referral.example'],
  push: ['https://push.example']
}

/**
 * `network`, configured as `app.ts` configures it, in a fresh registry with its own
 * stack cache, reading `disklet` for the saved stack.
 */
function freshNetwork(
  disklet: Disklet,
  flags: FakeServerConfig = {},
  /** Keep the lists the app picks, rather than the known ones. */
  appLists = false
): typeof NetworkModule {
  let out: typeof NetworkModule | undefined
  jest.isolateModules(() => {
    mockCaseDisklet = disklet
    const { CONFIG } = require('../../config')
    setFakeServerConfig(CONFIG, flags)
    const network: typeof NetworkModule = require('../../util/network')
    // The app's own wiring, over known production lists unless `appLists`:
    network.configureNetwork({
      ...require('../../util/appNetwork').appNetworkOptions(),
      ...(appLists
        ? {}
        : {
            infoServers: PRODUCTION_LISTS.info,
            referralServers: PRODUCTION_LISTS.referral,
            notificationServers: PRODUCTION_LISTS.push
          })
    })
    out = network
  })
  if (out == null) throw new Error('no modules')
  return out
}

async function pingAll(network: typeof NetworkModule): Promise<string[]> {
  const { fetch, urls } = makeRecordingFetch()
  await network.fetchInfo('v1/ping', undefined, 5000, fetch)
  await network.fetchRates('v3/rates', undefined, 5000, fetch)
  await network.fetchRates('v2/coinrankList', undefined, 5000, fetch)
  await network.fetchPush('v2/device', undefined, 5000, fetch)
  await network.fetchReferral('ref', undefined, 5000, fetch)
  return urls
}

describe('network with a saved test stack', () => {
  it('sends info, rates, push and referral only to the stack', async () => {
    const network = freshNetwork(await makeStackDisklet('{"name":"p07"}'), {
      ENABLE_E2E_STACKS: true
    })
    expect(await pingAll(network)).toEqual([
      'https://info.p07.edgetest.co/v1/ping',
      'https://rates.p07.edgetest.co/v3/rates',
      'https://rates.p07.edgetest.co/v2/coinrankList',
      'https://push.p07.edgetest.co/v2/device',
      'https://referral.p07.edgetest.co/ref'
    ])
  })

  it('holds a request until the saved stack is read', async () => {
    const { disklet, release } = makeDeferredStackDisklet('{"name":"p07"}')
    const network = freshNetwork(disklet, { ENABLE_E2E_STACKS: true })
    const { fetch, urls } = makeRecordingFetch()
    const pending = network.fetchInfo('v1/ping', undefined, 5000, fetch)
    await flushMicrotasks()
    expect(urls).toEqual([])
    release()
    await pending
    expect(urls).toEqual(['https://info.p07.edgetest.co/v1/ping'])
  })

  it('uses the configured lists without a stack', async () => {
    const network = freshNetwork(makeMemoryDisklet(), {
      ENABLE_E2E_STACKS: true
    })
    const urls = await pingAll(network)
    const host = (url: string): string => new URL(url).origin
    expect(PRODUCTION_LISTS.info).toContain(host(urls[0]))
    expect(['https://rates3.edge.app', 'https://rates4.edge.app']).toContain(
      host(urls[1])
    )
    expect(['https://rates1.edge.app', 'https://rates2.edge.app']).toContain(
      host(urls[2])
    )
    expect(urls.slice(3)).toEqual([
      'https://push.example/v2/device',
      'https://referral.example/ref'
    ])
  })

  it('sets the stack resolver only in a build with stacks', () => {
    for (const flag of [true, false]) {
      jest.isolateModules(() => {
        const { CONFIG } = require('../../config')
        setFakeServerConfig(CONFIG, { ENABLE_E2E_STACKS: flag })
        const options = require('../../util/appNetwork').appNetworkOptions()
        expect(options.resolveServers).toBe(
          flag ? require('../../util/e2eStack').stackOr : undefined
        )
        expect('resolveServers' in options).toBe(flag)
      })
    }
  })

  it('ignores a saved stack in a build without stacks', async () => {
    const network = freshNetwork(await makeStackDisklet('{"name":"p07"}'))
    const urls = await pingAll(network)
    expect(urls.every(url => !url.includes('edgetest.co'))).toBe(true)
  })
})

describe('push and referral servers, as the app picks them', () => {
  it("asks the app config's hosts without a stack", async () => {
    const { config } = require('../../theme/appConfig')
    const network = freshNetwork(
      await makeStackDisklet(),
      { ENABLE_E2E_STACKS: true },
      true
    )
    const { fetch, urls } = makeRecordingFetch()
    await network.fetchPush('v2/device', undefined, 5000, fetch)
    await network.fetchReferral('ref', undefined, 5000, fetch)
    const origins = urls.map(url => new URL(url).origin)
    expect(origins).toHaveLength(2)
    expect(config.notificationServers).toContain(origins[0])
    expect(config.referralServers).toContain(origins[1])
  })
})

describe('info servers, as the app picks them', () => {
  const ping = async (
    disklet: Disklet,
    flags: FakeServerConfig
  ): Promise<string[]> => {
    const network = freshNetwork(disklet, flags, true)
    const { fetch, urls } = makeRecordingFetch()
    await network.fetchInfo('v1/ping', undefined, 5000, fetch)
    return urls
  }

  it("asks the stack's info host alone, ahead of every other setting", async () => {
    expect(
      await ping(await makeStackDisklet('{"name":"p07"}'), {
        ENABLE_E2E_STACKS: true,
        ENABLE_TEST_SERVERS: true,
        INFO_SERVER: ['http://info.local']
      })
    ).toEqual(['https://info.p07.edgetest.co/v1/ping'])
  })

  it("asks config.json's INFO_SERVER alone, even with test servers on", async () => {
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
