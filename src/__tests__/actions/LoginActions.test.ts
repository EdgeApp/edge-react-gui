import { afterEach, describe, expect, it, jest } from '@jest/globals'

import { initializeAccount } from '../../actions/LoginActions'
import { makeFakeDiskletAccount } from '../../util/fake/fakeDisklet'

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
    const account: any = {
      ...makeFakeDiskletAccount({}),
      allKeys: [
        {
          id: 'private-id',
          type: 'private-type',
          name: 'private-name',
          keys: { dataKey: 'private-key' },
          archived: false
        },
        {
          id: 'private-id',
          type: 'wallet:bitcoin',
          name: 'private-name',
          keys: { dataKey: 'private-key' },
          archived: true
        }
      ],
      currencyConfig: {},
      currencyWallets: {},
      newAccount: false,
      pendingVouchers: [],
      swapConfig: {},
      username: 'some user',
      watch: () => () => {}
    }
    const navigation: any = {
      navigate: jest.fn(),
      push: jest.fn(),
      replace: jest.fn()
    }
    const dispatch: any = jest.fn(async () => {})
    const state: any = { core: { account }, ui: { settings: {} } }

    initializeAccount(navigation, account)(dispatch, () => state).catch(
      (error: unknown) => {
        lines.push(String(error))
      }
    )
    await jest.advanceTimersByTimeAsync(1000)
    expect(lines.filter(line => line.includes('Wallet Infos'))).toEqual([
      JSON.stringify([
        'Wallet Infos:',
        [{ type: 'wallet:bitcoin', archived: true }]
      ])
    ])
    expect(lines.join('\n')).not.toContain('private')
  })
})
