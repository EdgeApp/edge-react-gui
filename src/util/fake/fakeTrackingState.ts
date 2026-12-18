import type { GuiExchangeRates } from '../../actions/ExchangeRateActions'
import type { AccountReferral } from '../../types/ReferralTypes'
import type { LinkPromo } from '../../types/types'

/** The state `logEvent` reads. */
export interface FakeTrackingState {
  linkPromo: LinkPromo | null
  exchangeRates: GuiExchangeRates
  deviceReferral: { installerId?: string; currencyCodes?: string[] }
  account: {
    accountReferral: Pick<
      AccountReferral,
      | 'accountAppleAdsAttribution'
      | 'activePromotions'
      | 'creationDate'
      | 'currencyCodes'
      | 'installerId'
    >
  }
  core: { account: { created?: Date } }
}

/** A state with no referral, promo or rates, for tests that call `logEvent`. */
export const makeFakeTrackingState = (
  overrides: Partial<FakeTrackingState> = {}
): FakeTrackingState => ({
  linkPromo: null,
  exchangeRates: { crypto: {}, fiat: {} },
  deviceReferral: {},
  account: { accountReferral: { activePromotions: [] } },
  core: { account: {} },
  ...overrides
})

/**
 * Lets pending promise work run. The test suite runs under fake timers
 * (jestSetup), so this yields to microtasks instead of setting a timeout.
 */
export const flushMicrotasks = async (rounds = 50): Promise<void> => {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

/**
 * The one event body `logEvent` posted through a mocked `fetchReferral`, as
 * the raw JSON text, once pending work is done.
 */
export const readSentEvent = async (mockFetchReferral: {
  mock: { calls: Array<[uri: string, init?: RequestInit, ...rest: unknown[]]> }
}): Promise<string> => {
  await flushMicrotasks()
  const { calls } = mockFetchReferral.mock
  if (calls.length !== 1) {
    throw new Error(`Expected one posted event, got ${calls.length}`)
  }
  const body = calls[0][1]?.body
  if (typeof body !== 'string') throw new Error('Expected a string body')
  return body
}
