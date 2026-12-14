import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { type Disklet, makeMemoryDisklet } from 'disklet'
import type { EdgeAccount } from 'edge-core-js'

import { setFakeServerConfig } from '../../util/fake/fakeE2eStack'
import {
  type FakeFetchCall,
  installFakeFetch,
  makeTextResponse
} from '../../util/fake/fakeFetch'
import type * as PushClientModule from '../../util/PushClient/PushClient'

// `loadE2eStack()` reads the app's documents; each case gives its own, and
// modules that make a disklet as they load get an empty one:
let mockCaseDisklet: Disklet | undefined
jest.mock('disklet', () => {
  const actual = jest.requireActual<{ makeMemoryDisklet: () => Disklet }>(
    'disklet'
  )
  return {
    ...actual,
    makeReactNativeDisklet: () => mockCaseDisklet ?? actual.makeMemoryDisklet()
  }
})
jest.mock('../../util/edgeApiSigner', () => ({
  resolveApiKey: () => 'probe-api-key',
  resolveApiKeyAsync: async () => 'probe-api-key'
}))

const account = { rootLoginId: '11111111111111111111111111111111' }

async function load(file?: string): Promise<{
  push: typeof PushClientModule
  pushServerUri: string
}> {
  const disklet = makeMemoryDisklet()
  if (file != null) await disklet.setText('e2eStack.json', file)
  let out: { push: typeof PushClientModule; pushServerUri: string } | undefined
  jest.isolateModules(() => {
    mockCaseDisklet = disklet
    const { CONFIG } = require('../../config')
    setFakeServerConfig(CONFIG, { ENABLE_E2E_STACKS: true })
    out = {
      push: require('../../util/PushClient/PushClient'),
      pushServerUri: CONFIG.ACTION_QUEUE.pushServerUri
    }
  })
  if (out == null) throw new Error('no modules')
  return out
}

let restoreFetch = (): void => {}
afterEach(() => {
  restoreFetch()
})

/** Records each request and answers an empty login payload. */
function recordFetch(): FakeFetchCall[] {
  const fake = installFakeFetch(() =>
    Object.assign(makeTextResponse(200, { events: [] }), {
      json: async () => ({ events: [] })
    })
  )
  restoreFetch = fake.restore
  return fake.calls
}

describe('makePushClient', () => {
  it('reads and writes push events on a saved stack’s push host', async () => {
    const { push } = await load('{"name":"p07"}')
    const calls = recordFetch()
    const client = push.makePushClient(
      account as unknown as EdgeAccount,
      'e2e-probe-device'
    )
    expect(await client.getPushEvents()).toEqual({ events: [] })
    await client.uploadPushEvents({ createEvents: [] })
    expect(calls.map(call => call.url)).toEqual([
      'https://push.p07.edgetest.co/v2/login',
      'https://push.p07.edgetest.co/v2/login/update'
    ])
  })

  it('uses the configured push server without a stack', async () => {
    const { push, pushServerUri } = await load()
    const calls = recordFetch()
    const client = push.makePushClient(
      account as unknown as EdgeAccount,
      'e2e-probe-device'
    )
    expect(await client.getPushEvents()).toEqual({ events: [] })
    await client.uploadPushEvents({ createEvents: [] })
    expect(calls.map(call => call.url)).toEqual([
      `${pushServerUri}/v2/login`,
      `${pushServerUri}/v2/login/update`
    ])
  })
})
