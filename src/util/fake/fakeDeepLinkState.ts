/** What a test lays over the state `fakeDeepLinkState` makes. */
export interface FakeDeepLinkOverrides {
  /** Fields of the core's account, over one with no wallets. */
  account?: Record<string, unknown>
  /** Fields of the core's context, over one with only a client id. */
  context?: Record<string, unknown>
  /** The core's disklet. */
  disklet?: unknown
}

/**
 * The RootState `launchDeepLink` reads while it follows a link: the core's
 * account, context and disklet, and the default fiat. The account has no
 * `loggedIn` unless the test gives one, as the core reducer's placeholder
 * account before a login has none.
 */
export function fakeDeepLinkState(overrides: FakeDeepLinkOverrides = {}): any {
  return {
    core: {
      account: {
        currencyWallets: {},
        watch: () => () => {},
        ...overrides.account
      },
      context: { clientId: '1111111111111111', ...overrides.context },
      disklet: overrides.disklet
    },
    ui: { settings: { defaultIsoFiat: 'iso:USD' } }
  }
}
