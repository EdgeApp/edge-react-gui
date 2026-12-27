import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import type {
  FiatPluginOpenExternalWebViewParams,
  FiatPluginUi
} from '../../../../plugins/gui/fiatPluginTypes'
import { simplexProvider } from '../../../../plugins/gui/providers/simplexProvider'
import {
  installFakeFetch,
  makeTextResponse
} from '../../../../util/fake/fakeFetch'
import {
  fakeFiatWallet,
  getFakeFiatQuote,
  makeFakeFiatUi
} from '../../../../util/fake/fakeFiatProvider'
import { debugLog } from '../../../../util/logger'

jest.mock('../../../../util/logger', () => ({
  ...jest.requireActual<object>('../../../../util/logger'),
  debugLog: jest.fn()
}))
jest.mock('../../../../util/attestation', () => ({
  attestedJsonHeaders: async () => ({})
}))
jest.mock('../../../../util/network', () => ({
  ...jest.requireActual<object>('../../../../util/network'),
  fetchInfo: async () => ({
    ok: true,
    json: async () => ({ token: 'jwt-secret' })
  })
}))

const replies: Record<string, unknown> = {
  '/v2/supported_fiat_currencies': [
    { ticker_symbol: 'USD', min_amount: '50', max_amount: '20000' }
  ],
  '/v2/supported_countries': ['US-CA'],
  '/api/quote': {
    digital_money: { currency: 'BTC', amount: 0.001 },
    fiat_money: { currency: 'USD', amount: 100 }
  }
}

describe('simplexProvider buy', () => {
  let fakeFetch: ReturnType<typeof installFakeFetch>

  beforeEach(() => {
    jest.mocked(debugLog).mockClear()
    fakeFetch = installFakeFetch(({ url }) => {
      const reply = replies[new URL(url).pathname]
      if (reply == null) throw new Error(`Unexpected fetch ${url}`)
      return makeTextResponse(200, reply)
    })
  })

  afterEach(() => {
    fakeFetch.restore()
  })

  it('leaves a failed buy with a toast, and logs no token', async () => {
    const quote = await getFakeFiatQuote(
      simplexProvider,
      { partner: 'edge', jwtTokenProvider: 'simplex', publicKey: 'pk_test' },
      { direction: 'buy', paymentTypes: ['credit'] }
    )
    const opened: FiatPluginOpenExternalWebViewParams[] = []
    const showToast = jest.fn<FiatPluginUi['showToast']>(async () => {})
    const exitScene = jest.fn<FiatPluginUi['exitScene']>(async () => {})
    const showUi = makeFakeFiatUi({
      exitScene,
      openExternalWebView: async params => {
        opened.push(params)
      },
      showToast
    })
    await quote.approveQuote({ showUi, coreWallet: fakeFiatWallet })
    const [{ deeplinkHandler, url }] = opened
    expect(url).toContain('jwt-secret')

    await deeplinkHandler?.({
      type: 'fiatProvider',
      direction: 'buy',
      providerId: 'simplex',
      path: '',
      query: { status: 'failure' },
      uri: 'https://deep.edge.app/fiatprovider/buy/simplex?status=failure&t=jwt-secret'
    })
    await jest.advanceTimersByTimeAsync(0)

    expect(showToast).toHaveBeenCalledTimes(1)
    expect(exitScene).toHaveBeenCalledTimes(1)
    const logged = JSON.stringify(jest.mocked(debugLog).mock.calls)
    expect(logged).toContain('https://partners.simplex.com/')
    expect(logged).toContain('/fiatprovider/buy/simplex')
    expect(logged).not.toContain('jwt-secret')
  })
})
