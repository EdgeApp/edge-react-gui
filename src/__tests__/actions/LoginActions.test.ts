import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeAccount, EdgeWalletInfoFull } from 'edge-core-js'

import { initializeAccount } from '../../actions/LoginActions'
import type { Dispatch, RootState } from '../../types/reduxTypes'
import { makeFakeDiskletAccount } from '../../util/fake/fakeDisklet'
import type { FakeState } from '../../util/fake/FakeProviders'

type Navigation = Parameters<typeof initializeAccount>[0]

jest.mock('edge-login-ui-rn', () => ({
  hasSecurityAlerts: () => false,
  refreshTouchId: async () => {},
  showNotificationPermissionReminder: async () => false
}))

describe('initializeAccount', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('logs currency wallets, and nothing about storage wallets', async () => {
    const lines: string[] = []
    for (const method of ['log', 'warn', 'error'] as const) {
      jest.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args))
      })
    }
    const keyInfo: EdgeWalletInfoFull = {
      id: 'private-id',
      type: 'private-type',
      name: 'private-name',
      keys: { dataKey: 'private-key' },
      appIds: [],
      archived: false,
      deleted: false,
      hidden: false,
      sortIndex: 0
    }
    const fakeAccount: Partial<EdgeAccount> = {
      ...makeFakeDiskletAccount({}),
      allKeys: [
        keyInfo,
        { ...keyInfo, type: 'wallet:bitcoin', archived: true }
      ],
      currencyConfig: {},
      currencyWallets: {},
      newAccount: false,
      pendingVouchers: [],
      swapConfig: {},
      username: 'some user',
      watch: () => () => {}
    }
    const account = fakeAccount as EdgeAccount
    const navigation: Partial<Navigation> = {
      navigate: jest.fn(),
      push: jest.fn(),
      replace: jest.fn()
    }
    const dispatch = jest.fn(async () => {}) as unknown as Dispatch
    const state: FakeState = { core: { account }, ui: { settings: {} } }

    initializeAccount(navigation as Navigation, account)(
      dispatch,
      () => state as RootState
    ).catch((error: unknown) => {
      lines.push(String(error))
    })
    await jest.advanceTimersByTimeAsync(1000)
    expect(lines.filter(line => line.includes('Wallet Infos'))).toEqual([
      JSON.stringify([
        'Wallet Infos:',
        [
          {
            type: 'wallet:bitcoin',
            appIds: [],
            archived: true,
            deleted: false,
            hidden: false,
            sortIndex: 0
          }
        ]
      ])
    ])
    expect(lines.join('\n')).not.toContain('private')
  })
})
