import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { Disklet } from 'disklet'

import type * as DeviceReferralModule from '../../actions/DeviceReferralActions'
import type * as ConfigModule from '../../config'
import {
  type FakeServerConfig,
  makeStackDisklet,
  setFakeServerConfig
} from '../../util/fake/fakeE2eStack'
import { installFakeFetch, makeTextResponse } from '../../util/fake/fakeFetch'

// `loadE2eStack()` reads the app's document storage. Each case points it at
// its own disklet, which also holds the saved install reason:
let mockCaseDisklet: Disklet | undefined
jest.mock('disklet', () => ({
  ...jest.requireActual<object>('disklet'),
  makeReactNativeDisklet: () => mockCaseDisklet
}))

const REFERRAL_FILE = 'utilityServer.json'
const STACK_REASON = { installerId: 'stack-installer' }
const SAVED_REASON = { installerId: 'saved-installer' }
const LOGIN = { username: 'alex-lee', loginId: 'fake-login-id' }

let restoreFetch = (): void => {}
afterEach(() => {
  restoreFetch()
})

/**
 * Loads the install reason in a fresh registry, so the stack cache starts
 * empty, with every referral request answered by `STACK_REASON`. Gives the
 * URLs asked for and the reason the app was handed.
 */
async function loadReason(
  disklet: Disklet,
  flags: FakeServerConfig,
  localUsers: unknown[] = []
): Promise<{ urls: string[]; loaded: unknown }> {
  // A case that loads twice must not leave its first fake as the "real" one:
  restoreFetch()

  let actions: typeof DeviceReferralModule | undefined
  jest.isolateModules(() => {
    mockCaseDisklet = disklet
    const config: typeof ConfigModule = require('../../config')
    setFakeServerConfig(config.CONFIG, flags)
    // The referral servers and the stack routing, as `app.ts` configures
    // them at startup:
    const { config: appConfig } = require('../../theme/appConfig')
    require('../../util/network').configureNetwork({
      referralServers: appConfig.referralServers ?? [],
      resolveServers: require('../../util/e2eStack').stackOr
    })
    actions = require('../../actions/DeviceReferralActions')
  })
  if (actions == null) throw new Error('no modules')

  const fake = installFakeFetch(() => makeTextResponse(200, STACK_REASON))
  restoreFetch = fake.restore
  let loaded: unknown
  const dispatch = (action: { type: string; data?: unknown }): void => {
    if (action.type === 'DEVICE_REFERRAL_LOADED') loaded = action.data
  }
  const getState = (): unknown => ({
    core: { context: { localUsers }, disklet }
  })
  await actions.loadDeviceReferral()(dispatch as any, getState as any)
  return { urls: fake.calls.map(call => call.url), loaded }
}

async function savedReason(disklet: Disklet): Promise<unknown> {
  return JSON.parse(await disklet.getText(REFERRAL_FILE))
}

describe('loadDeviceReferral on a test stack', () => {
  it('asks the stack again when the saved reason came from production', async () => {
    // The launch that opens the stack link has no stack yet, so it saves
    // production's answer, untagged:
    const disklet = await makeStackDisklet('{"name":"p07"}')
    await disklet.setText(REFERRAL_FILE, JSON.stringify(SAVED_REASON))

    const { urls, loaded } = await loadReason(disklet, {
      ENABLE_E2E_STACKS: true
    })
    expect(urls).toEqual(['https://referral.p07.edgetest.co/ref'])
    expect(loaded).toMatchObject(STACK_REASON)
    expect(await savedReason(disklet)).toMatchObject({
      ...STACK_REASON,
      stack: 'p07'
    })
  })

  it("uses a reason saved from the launch's own stack", async () => {
    const disklet = await makeStackDisklet('{"name":"p07"}')
    await disklet.setText(
      REFERRAL_FILE,
      JSON.stringify({ ...SAVED_REASON, stack: 'p07' })
    )

    const { urls, loaded } = await loadReason(disklet, {
      ENABLE_E2E_STACKS: true
    })
    expect(urls).toEqual([])
    expect(loaded).toMatchObject(SAVED_REASON)
  })

  it('keeps a saved reason from other servers once anyone has logged in', async () => {
    // A stack switched by hand, with the old stack's logins still listed:
    const onStack = await makeStackDisklet('{"name":"p08"}')
    await onStack.setText(
      REFERRAL_FILE,
      JSON.stringify({ ...SAVED_REASON, stack: 'p07' })
    )
    const switched = await loadReason(onStack, { ENABLE_E2E_STACKS: true }, [
      LOGIN
    ])
    expect(switched.urls).toEqual([])
    expect(switched.loaded).toMatchObject(SAVED_REASON)

    // A build without stacks, installed over an e2e build of the same app:
    const noStacks = await makeStackDisklet()
    await noStacks.setText(
      REFERRAL_FILE,
      JSON.stringify({ ...SAVED_REASON, stack: 'p07' })
    )
    const plain = await loadReason(noStacks, {}, [LOGIN])
    expect(plain.urls).toEqual([])
    expect(plain.loaded).toMatchObject(SAVED_REASON)
  })

  it('keeps the saved reason, untagged, in a build without stacks', async () => {
    const disklet = await makeStackDisklet()
    await disklet.setText(REFERRAL_FILE, JSON.stringify(SAVED_REASON))
    const saved = await loadReason(disklet, {})
    expect(saved.urls).toEqual([])
    expect(saved.loaded).toMatchObject(SAVED_REASON)

    // A reason fetched there is saved as it always was, with no stack:
    const empty = await makeStackDisklet()
    const fetched = await loadReason(empty, {})
    expect(fetched.urls).toHaveLength(1)
    expect(await savedReason(empty)).toEqual({
      ...STACK_REASON,
      messages: [],
      plugins: []
    })
  })
})
