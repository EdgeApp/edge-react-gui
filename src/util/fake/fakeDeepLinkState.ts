import type { EdgeAccount } from 'edge-core-js'

import type { LoginDates } from '../../reducers/CoreReducer'
import type { RootState } from '../../types/reduxTypes'

/** What a test lays over the state `fakeDeepLinkState` makes. */
export interface FakeDeepLinkOverrides {
  /** Fields of the core's account, over one with no wallets. */
  account?: Record<string, unknown>
  /** Fields of the core's context, over one with only a client id. */
  context?: Record<string, unknown>
  /** The core's disklet. */
  disklet?: unknown
  /** The device's login dates, over none. */
  loginDates?: LoginDates
}

/**
 * The RootState `launchDeepLink` reads while it follows a link: the core's
 * account, context and disklet, and the default fiat. The account has no
 * `loggedIn` unless the test gives one, as the core reducer's placeholder
 * account before a login has none.
 */
export function fakeDeepLinkState(overrides: FakeDeepLinkOverrides = {}): any {
  const { loginDates = { lastLogins: new Map() } } = overrides
  return {
    core: {
      account: {
        currencyWallets: {},
        watch: () => () => {},
        ...overrides.account
      },
      context: { clientId: '1111111111111111', ...overrides.context },
      disklet: overrides.disklet,
      loginDates
    },
    ui: { settings: { defaultIsoFiat: 'iso:USD' } }
  }
}

interface FakeLoggedInOptions {
  account?: Partial<EdgeAccount>
  loginDates?: LoginDates
  /** The `pluginId` of each loaded wallet, by `walletId`. */
  wallets?: Map<string, string>
}

/** `fakeDeepLinkState` for a logged-in account whose wallets have all loaded. */
export function fakeLoggedInDeepLinkState(
  opts: FakeLoggedInOptions = {}
): RootState {
  const { account, loginDates, wallets = new Map<string, string>() } = opts
  return fakeDeepLinkState({
    account: {
      activeWalletIds: [...wallets.keys()],
      currencyConfig: {},
      currencyWalletErrors: {},
      currencyWallets: Object.fromEntries(
        Array.from(wallets, ([walletId, pluginId]) => [
          walletId,
          { currencyInfo: { pluginId }, enabledTokenIds: [] }
        ])
      ),
      loggedIn: true,
      ...account
    },
    loginDates
  })
}
