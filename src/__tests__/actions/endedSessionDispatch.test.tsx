import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type { EdgeAccount } from 'edge-core-js'
import * as React from 'react'

import {
  getLocalAccountSettings,
  resetLocalAccountSettingsCache,
  setDeveloperModeOn,
  setSpamFilterOn
} from '../../actions/LocalSettingsActions'
import { setDefaultFiatRequest } from '../../actions/SettingsActions'
import { markContactsPermissionShown } from '../../components/modals/ContactsPermissionModal'
import { SpendingLimitsScene } from '../../components/scenes/SpendingLimitsScene'
import { lstrings } from '../../locales/strings'
import { initialState as initialSettings } from '../../reducers/scenes/SettingsReducer'
import { useSelector } from '../../types/reactRedux'
import type { ThunkAction } from '../../types/reduxTypes'
import { makeFakeDiskletAccount } from '../../util/fake/fakeDisklet'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

const mockRefresh = jest.fn(async () => {})
jest.mock('../../actions/ExchangeRateActions', () => ({
  ...jest.requireActual<object>('../../actions/ExchangeRateActions'),
  updateExchangeRates: () => mockRefresh
}))
jest.mock('../../actions/NotificationActions', () => ({
  ...jest.requireActual<object>('../../actions/NotificationActions'),
  registerNotificationsV2: () => mockRefresh
}))

/** An account whose next local write waits for `release`. */
const makeHeldAccount = (): { account: EdgeAccount; release: () => void } => {
  let release = (): void => {}
  const released = new Promise<void>(resolve => {
    release = resolve
  })
  const account = makeFakeDiskletAccount({
    localFiles: new Map([['Settings.json', '{}']]),
    synced: '{}',
    onLocalWrite: async () => {
      await released
    }
  })
  return { account, release }
}

/** Lets everything that is not held run. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 100; ++i) await Promise.resolve()
}

const logInNextAccount = async (account: EdgeAccount): Promise<void> => {
  resetLocalAccountSettingsCache(account)
  await getLocalAccountSettings(
    makeFakeDiskletAccount({ rootLoginId: 'root456' })
  )
}

/**
 * A settings write still finishes after a logout, and Redux may show the next
 * account by then, so the change must not reach it.
 */
describe('a setting saved as the session ends', () => {
  beforeEach(() => {
    resetLocalAccountSettingsCache(undefined)
    mockRefresh.mockClear()
  })

  const cases: Array<[string, string, () => ThunkAction<Promise<void>>]> = [
    ['developer mode', 'DEVELOPER_MODE_ON', () => setDeveloperModeOn(true)],
    ['the spam filter', 'SPAM_FILTER_OFF', () => setSpamFilterOn(false)],
    [
      'the contacts answer',
      'UI/SETTINGS/SET_CONTACTS_PERMISSION_SHOWN',
      () => markContactsPermissionShown()
    ],
    [
      'the spending limits of a new currency',
      'SPENDING_LIMITS/NEW_SPENDING_LIMITS',
      () => setDefaultFiatRequest('USD')
    ]
  ]

  it.each(cases)('keeps %s out of Redux', async (_name, type, makeThunk) => {
    for (const isLoggedOut of [false, true]) {
      const { account, release } = makeHeldAccount()
      const state: any = {
        core: { account },
        exchangeRates: { crypto: {}, fiat: {} },
        ui: { settings: initialSettings }
      }
      const types: string[] = []
      const dispatch: any = (action: any) => {
        if (typeof action === 'function') return action(dispatch, () => state)
        types.push(action.type)
        return action
      }

      const change = dispatch(makeThunk())
      await flush()
      expect(types).not.toContain(type)
      if (isLoggedOut) await logInNextAccount(account)
      mockRefresh.mockClear()
      release()
      await change

      expect(types.includes(type)).toBe(!isLoggedOut)
      if (isLoggedOut) expect(mockRefresh).not.toHaveBeenCalled()
      resetLocalAccountSettingsCache(account)
    }
  })

  it.each([false, true])(
    'saves a new currency during the synced write, logged out: %s',
    async isLoggedOut => {
      let release = (): void => {}
      const released = new Promise<void>(resolve => {
        release = resolve
      })
      const localFiles = new Map([['Settings.json', '{}']])
      const account = makeFakeDiskletAccount({
        localFiles,
        synced: '{}',
        onSyncedWrite: async () => {
          await released
        }
      })
      await getLocalAccountSettings(account)
      const state: any = {
        core: { account },
        exchangeRates: {
          crypto: {},
          fiat: {
            'iso:EUR': {
              'iso:USD': { current: 2, yesterday: 2, yesterdayTimestamp: 0 }
            }
          }
        },
        ui: {
          settings: {
            ...initialSettings,
            defaultFiat: 'EUR',
            defaultIsoFiat: 'iso:EUR',
            spendingLimits: { transaction: { isEnabled: true, amount: 10 } }
          }
        }
      }
      const types: string[] = []
      const dispatch: any = (action: any) => {
        if (typeof action === 'function') return action(dispatch, () => state)
        types.push(action.type)
        return action
      }

      const change = dispatch(setDefaultFiatRequest('USD'))
      await flush()
      expect(types).toEqual([])
      if (isLoggedOut) await logInNextAccount(account)
      release()
      await change

      expect(types).toEqual(
        isLoggedOut
          ? []
          : [
              'UI/SETTINGS/SET_DEFAULT_FIAT',
              'SPENDING_LIMITS/NEW_SPENDING_LIMITS'
            ]
      )
      // The account that left still has its limit in its new currency:
      expect(JSON.parse(localFiles.get('Settings.json') ?? '')).toMatchObject({
        spendingLimits: { transaction: { isEnabled: true, amount: 20 } }
      })
      resetLocalAccountSettingsCache(account)
    }
  )

  it.each([false, true])(
    'saves the spending limits scene, logged out: %s',
    async isLoggedOut => {
      const { account, release } = makeHeldAccount()
      const initialState: FakeState = {
        core: { account },
        ui: {
          settings: {
            ...initialSettings,
            spendingLimits: { transaction: { isEnabled: true, amount: 5 } }
          }
        }
      }
      let shownAmount: number | undefined
      const ShownAmount: React.FC = _props => {
        shownAmount = useSelector(
          state => state.ui.settings.spendingLimits.transaction.amount
        )
        return null
      }
      const props = fakeEdgeAppSceneProps('spendingLimits', undefined)
      const pop = jest.spyOn(props.navigation, 'pop').mockReturnValue()
      const rendered = render(
        <FakeProviders initialState={initialState}>
          <SpendingLimitsScene {...props} />
          <ShownAmount />
        </FakeProviders>
      )

      fireEvent.changeText(rendered.getByDisplayValue('5'), '7')
      fireEvent.press(rendered.getByText(lstrings.save))
      await act(flush)
      expect(pop).not.toHaveBeenCalled()
      expect(shownAmount).toBe(5)
      if (isLoggedOut) await logInNextAccount(account)
      await act(async () => {
        release()
        await flush()
      })

      expect(pop).toHaveBeenCalledTimes(isLoggedOut ? 0 : 1)
      expect(shownAmount).toBe(isLoggedOut ? 5 : 7)
      pop.mockRestore()
      rendered.unmount()
    }
  )
})
