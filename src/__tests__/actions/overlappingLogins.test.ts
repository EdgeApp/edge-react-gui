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
import {
  flush,
  makeFakeDiskletAccount,
  makeHeldAccount
} from '../../util/fake/fakeDisklet'

jest.mock('../../components/services/AirshipInstance', () => ({
  Airship: { show: jest.fn() },
  showError: jest.fn(),
  showToast: jest.fn()
}))

const limit = (amount: number): Partial<LocalAccountSettings> => ({
  spendingLimits: { transaction: { isEnabled: true, amount } }
})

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

  it.each(['onLocalRead', 'onSyncedRead'] as const)(
    'keeps their settings apart, with the first held at %s',
    async held => {
      const firstFiles = new Map([
        [
          'Settings.json',
          JSON.stringify({ ...limit(1), developerModeOn: true })
        ]
      ])
      const first = makeHeldAccount(held, {
        localFiles: firstFiles,
        synced: '{}'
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
      expect(savedSettings(firstFiles)).toMatchObject({
        ...limit(10),
        developerModeOn: true
      })
      expect(await getLocalAccountSettings(second)).toMatchObject({
        ...limit(20),
        developerModeOn: false
      })
    }
  )

  it.each([true, false])(
    'keeps a change made while they overlap, already written: %s',
    async isWritten => {
      const files = new Map([['Settings.json', JSON.stringify(limit(1))]])
      let login = Promise.resolve()
      const first = makeHeldAccount('onSyncedRead', {
        localFiles: files,
        synced: '{}',
        onLocalWrite: async () => {
          if (!isWritten) await login
        }
      })
      const second = makeFakeDiskletAccount({
        local: JSON.stringify(limit(2)),
        rootLoginId: 'root456',
        synced: '{}'
      })

      // The first account has loaded its settings when the second one logs in,
      // and one of them changes before its own login takes the cache back:
      login = logIn(first.account)
      await flush()
      await logIn(second)
      const change = changeLimit(first.account, 10)
      await flush()
      expect(savedSettings(files)).toMatchObject(limit(isWritten ? 10 : 1))
      first.release()
      await login
      // This login read the file before the finished write reached it:
      expect(logins[1]).toEqual({
        account: first.account,
        amount: isWritten ? 1 : 10
      })

      // The next change keeps the earlier one:
      await updateLocalAccountSettings(first.account, settings => ({
        ...settings,
        developerModeOn: true
      }))
      await change
      expect(savedSettings(files)).toMatchObject({
        ...limit(10),
        developerModeOn: true
      })
    }
  )

  it('leaves the cache to the account that is logged in', async () => {
    // The first account's read lands after the second has logged in, and its
    // login still waits for the synced settings.
    const first = makeHeldAccount('onLocalRead', {
      local: JSON.stringify(limit(1)),
      synced: '{}'
    })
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
