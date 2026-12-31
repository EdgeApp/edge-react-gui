import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeAccount } from 'edge-core-js'

import {
  getLocalAccountSettings,
  hasCachedLocalSettings,
  resetLocalAccountSettingsCache,
  updateLocalAccountSettings
} from '../../actions/LocalSettingsActions'
import { initializeAccount } from '../../actions/LoginActions'
import { defaultAccount } from '../../reducers/CoreReducer'
import type { LocalAccountSettings } from '../../types/types'
import { makeFakeDiskletAccount } from '../../util/fake/fakeDisklet'

jest.mock('../../components/services/AirshipInstance', () => ({
  Airship: { show: jest.fn() },
  showError: jest.fn(),
  showToast: jest.fn()
}))

/** An account whose reads of one of its files wait for `release`. */
const makeHeldAccount = (
  held: 'local' | 'synced',
  rootLoginId: string,
  settings: object
): {
  account: EdgeAccount
  files: Map<string, string>
  release: () => void
} => {
  let release = (): void => {}
  const released = new Promise<void>(resolve => {
    release = resolve
  })
  const files = new Map([['Settings.json', JSON.stringify(settings)]])
  const hold = async (): Promise<void> => {
    await released
  }
  const account = makeFakeDiskletAccount({
    localFiles: files,
    rootLoginId,
    synced: '{}',
    onLocalRead: held === 'local' ? hold : undefined,
    onSyncedRead: held === 'synced' ? hold : undefined
  })
  return { account, files, release }
}

const limit = (amount: number): Partial<LocalAccountSettings> => ({
  spendingLimits: { transaction: { isEnabled: true, amount } }
})

const flush = async (): Promise<void> => {
  for (let i = 0; i < 100; ++i) await Promise.resolve()
}

/**
 * The login screen is up until `LOGIN`, so a second account can log in while
 * the first is still loading its settings.
 */
describe('two logins that overlap', () => {
  const state: any = { core: {} }
  let logins: Array<{ account: EdgeAccount; amount: number }> = []

  /** Runs a login up to its `LOGIN` dispatch, which ends it here. */
  const logIn = async (account: EdgeAccount): Promise<void> => {
    const loggedIn = new Error('logged in')
    const dispatch: any = (action: any) => {
      expect(action.type).toBe('LOGIN')
      state.core = { account: action.data.account }
      const { spendingLimits } = action.data.localSettings
      logins.push({
        account: action.data.account,
        amount: spendingLimits.transaction.amount
      })
      throw loggedIn
    }
    const thunk = initializeAccount({} as any, account)
    await expect(thunk(dispatch, () => state)).rejects.toBe(loggedIn)
  }

  const changeLimit = async (
    account: EdgeAccount,
    amount: number
  ): Promise<void> => {
    await updateLocalAccountSettings(account, settings => ({
      ...settings,
      ...limit(amount)
    }))
  }

  const savedSettings = (files: Map<string, string>): unknown =>
    JSON.parse(files.get('Settings.json') ?? '')

  beforeEach(() => {
    resetLocalAccountSettingsCache(undefined)
    state.core = { account: defaultAccount }
    logins = []
  })

  it.each(['local', 'synced'] as const)(
    'keeps their settings apart, with the first %s read pending',
    async held => {
      const first = makeHeldAccount(held, 'root123', {
        ...limit(1),
        developerModeOn: true
      })
      const second = makeFakeDiskletAccount({
        localFiles: new Map([['Settings.json', JSON.stringify(limit(2))]]),
        rootLoginId: 'root456',
        synced: '{}'
      })

      // The second account overtakes the first, and gets its own settings:
      const firstLogin = logIn(first.account)
      await flush()
      await logIn(second)
      expect(logins).toEqual([{ account: second, amount: 2 }])
      expect(hasCachedLocalSettings(second)).toBe(true)
      expect(await getLocalAccountSettings(second)).toMatchObject({
        ...limit(2),
        developerModeOn: false
      })

      // The first one's login then replaces it, with its own settings too:
      first.release()
      await firstLogin
      expect(logins[1]).toEqual({ account: first.account, amount: 1 })
      expect(hasCachedLocalSettings(first.account)).toBe(true)
      expect(hasCachedLocalSettings(second)).toBe(false)

      // Work the second account left behind stays out of the first's cache:
      await changeLimit(second, 20)
      expect(await getLocalAccountSettings(first.account)).toMatchObject({
        ...limit(1),
        developerModeOn: true
      })
      await changeLimit(first.account, 10)
      expect(savedSettings(first.files)).toMatchObject({
        ...limit(10),
        developerModeOn: true
      })
      expect(await getLocalAccountSettings(second)).toMatchObject({
        ...limit(20),
        developerModeOn: false
      })
    }
  )

  it('leaves the cache to the account that is logged in', async () => {
    // The first account's read lands after the second has logged in, and its
    // login still waits for the synced settings.
    const first = makeHeldAccount('local', 'root123', limit(1))
    const second = makeFakeDiskletAccount({
      local: JSON.stringify(limit(2)),
      rootLoginId: 'root456',
      synced: '{}'
    })
    const read = getLocalAccountSettings(first.account)
    await logIn(second)
    first.release()

    expect(await read).toMatchObject(limit(1))
    expect(hasCachedLocalSettings(second)).toBe(true)
    expect(await getLocalAccountSettings(second)).toMatchObject(limit(2))
  })
})
