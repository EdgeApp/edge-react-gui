import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type {
  EdgeCurrencyWallet,
  EdgeMemoOption,
  EdgeTransaction
} from 'edge-core-js'
import { BackHandler } from 'react-native'

import type { SendScene2Params } from '../../../../components/scenes/SendScene2'
import { lstrings } from '../../../../locales/strings'
import {
  SendErrorBackPressed,
  SendErrorNoTransaction
} from '../../../../plugins/gui/fiatPlugin'
import {
  type BanxaOrderRequest,
  type BanxaOrderState,
  confirmBanxaOrder,
  createBanxaOrder,
  describeError,
  getBanxaOrder,
  getBanxaPaymentMethodId,
  handleBanxaBuyReturn,
  makeBanxaSellFlow,
  readOlderBanxaReply
} from '../../../../plugins/gui/providers/banxaOrders'
import {
  FAKE_TX as TX,
  makeInfoReply as makeReply,
  PAYABLE_ORDER,
  UNBOUND_WARNING
} from '../../../../util/fake/fakeBanxaOrders'
import { makeTextResponse } from '../../../../util/fake/fakeFetch'
import { endLoginSession } from '../../../../util/loginSession'
import { fetchInfo, fetchInfoOnce } from '../../../../util/network'

jest.mock('../../../../components/modals/AirshipFullScreenSpinner', () => ({
  showFullScreenSpinner: async (_message: string, promise: Promise<unknown>) =>
    await promise
}))
jest.mock('../../../../util/attestation', () => ({
  attestedJsonHeaders: async () => ({ 'x-test': 'attested' })
}))
jest.mock('../../../../util/network', () => ({
  ...jest.requireActual<object>('../../../../util/network'),
  fetchInfo: jest.fn(),
  fetchInfoOnce: jest.fn()
}))

const mockFetchInfo = jest.mocked(fetchInfo)
const mockFetchInfoOnce = jest.mocked(fetchInfoOnce)

const CHECKOUT_URL = 'https://edge3.banxa.test/portal?token=1'
const STATUS_URL = 'https://edge3.banxa.test/status/order-1'
const RETURN_URL = 'https://deep.edge.app/redirect/success/?orderId=order-1'
const ZERO = '0.0000000000000000'

const order = (
  status: string,
  rest: Partial<BanxaOrderState> = {}
): BanxaOrderState => ({
  id: 'order-1',
  status,
  cryptoAmount: undefined,
  walletAddress: undefined,
  walletAddressTag: undefined,
  ...rest
})

const PAYABLE: BanxaOrderState = {
  ...PAYABLE_ORDER,
  walletAddressTag: undefined
}

const warnings: string[] = []

/** Lets promise chains settle without moving the clock. */
const flush = async (): Promise<void> => {
  await jest.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  jest.useFakeTimers()
  warnings.length = 0
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(message => {
    warnings.push(String(message))
  })
  mockFetchInfo.mockReset()
  mockFetchInfoOnce.mockReset()
})

afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

describe('getBanxaPaymentMethodId', () => {
  const cases: Array<['buy' | 'sell', string, string, string | undefined]> = [
    ['buy', 'USD', 'PRIMERCC', 'debit-credit-card'],
    ['sell', 'EUR', 'CHECKOUTPO', 'debit-credit-card'],
    ['buy', 'USD', 'PRIMERAP', 'apple-pay'],
    ['buy', 'USD', 'PRIMERGP', 'google-pay'],
    ['buy', 'USD', 'WORLDPAYGOOGLE', 'google-pay'],
    ['buy', 'EUR', 'CLEARJUNCTION', 'sepa-bank-transfer'],
    ['sell', 'EUR', 'CLEARJCNSELLSEPA', 'sepa-bank-transfer'],
    ['buy', 'GBP', 'CLEARJUNCTIONFP', 'gbp-bank-transfer'],
    ['sell', 'GBP', 'CLEARJCNSELLFP', 'gbp-bank-transfer'],
    ['buy', 'CAD', 'DCINTERAC', 'interac-bank-transfer'],
    ['sell', 'CAD', 'DCINTERACSELL', 'interac-bank-transfer'],
    ['buy', 'AUD', 'MONOOVAPAYID', 'payid-bank-transfer'],
    ['buy', 'USD', 'PRIMERPAYPAL', 'paypal'],
    ['buy', 'EUR', 'IDEAL', 'ideal-bank-transfer'],
    ['buy', 'EUR', 'KLARNACKO', 'klarna-paynow'],
    ['buy', 'VND', 'OSLFCVIETQR', 'viet-qr'],
    ['buy', 'ZAR', 'DLOCALZAIO', 'zar-bank-transfer'],
    ['buy', 'INR', 'DLOCALZAIO', undefined],
    ['sell', 'AUD', 'DIRECTCREDIT', 'payid-bank-transfer'],
    ['buy', 'AUD', 'DIRECTCREDIT', undefined],
    ['sell', 'NZD', 'DIRECTCREDIT', undefined],
    ['sell', 'USD', 'BRDGACHSELL', 'ach-bank-transfer'],
    ['sell', 'USD', 'ZHACHSELL', 'ach-bank-transfer'],
    ['sell', 'USD', 'BCCONNECTSELL', undefined],
    ['buy', 'BRL', 'DLOCALPIX', undefined],
    ['sell', 'BRL', 'DLOCALPIXPO', undefined],
    ['buy', 'TRY', 'MANUALPAYMENT', undefined]
  ]
  it.each(cases)('%s %s %s', (direction, fiat, paymentType, expected) => {
    expect(getBanxaPaymentMethodId(direction, fiat, paymentType)).toBe(expected)
  })
})

describe('Banxa order requests', () => {
  const request: BanxaOrderRequest = {
    orderType: 'buy',
    testnet: false,
    crypto: 'BTC',
    blockchain: 'BTC',
    fiat: 'USD',
    fiatAmount: '100',
    walletAddress: 'my-address',
    redirectUrl: 'https://deep.edge.app/ramp/buy/banxa',
    externalCustomerId: 'customer'
  }

  it('creates an order with one attested request', async () => {
    mockFetchInfoOnce.mockResolvedValue(
      makeReply(200, {
        id: 'order-1',
        checkoutUrl: CHECKOUT_URL,
        ipBindingSent: true
      })
    )
    expect(await createBanxaOrder('banxa3', request)).toEqual({
      id: 'order-1',
      checkoutUrl: CHECKOUT_URL
    })
    expect(mockFetchInfo).not.toHaveBeenCalled()
    expect(mockFetchInfoOnce).toHaveBeenCalledTimes(1)
    const [path, options] = mockFetchInfoOnce.mock.calls[0]
    expect(path).toBe('v1/banxa/banxa3/orders')
    expect(options).toMatchObject({
      method: 'POST',
      headers: { 'x-test': 'attested' }
    })
    expect(JSON.parse(options?.body as string)).toEqual(request)
  })

  it('reports a server without this route', async () => {
    mockFetchInfoOnce.mockResolvedValue(makeReply(404, 'Not found'))
    expect(await createBanxaOrder('banxa3', request)).toBeUndefined()
    expect(warnings).toEqual([UNBOUND_WARNING])
  })

  it('explains a refusal that has an empty message', async () => {
    mockFetchInfoOnce.mockResolvedValue(
      makeReply(502, { success: false, message: ' ' })
    )
    await expect(createBanxaOrder('banxa3', request)).rejects.toThrow(
      'Banxa could not process this order (error 502). Please try again later.'
    )
  })

  it('explains and logs an older refusal without a reason', async () => {
    const body = '<html>'.padEnd(500, 'x')
    const error: unknown = await readOlderBanxaReply(
      'api/orders',
      makeTextResponse(500, body)
    ).catch((error: unknown) => error)
    expect(String(error)).toContain(
      'Banxa could not process this order (error 500). Please try again later.'
    )
    const text = JSON.stringify(body)
    expect(describeError(error)).toBe(
      `Banxa refused api/orders (status 500): ${text.slice(0, 200)}`
    )
  })

  it.each([400, 403, 422, 500, 502, 503])(
    'throws the server message on a %d',
    async status => {
      mockFetchInfoOnce.mockResolvedValue(
        makeReply(status, { success: false, message: 'The reason' })
      )
      await expect(createBanxaOrder('banxa3', request)).rejects.toThrow(
        'The reason'
      )
    }
  )

  it('explains and logs an error that is not from our server', async () => {
    const body = '<html>'.padEnd(500, 'x')
    mockFetchInfoOnce.mockResolvedValue(makeReply(504, body))
    await expect(createBanxaOrder('banxa3', request)).rejects.toThrow(
      'Banxa could not process this order (error 504). Please try again later.'
    )
    expect(warnings).toEqual([
      `Banxa failed to create an order (status 504): ${JSON.stringify(
        body
      ).slice(0, 200)}`
    ])
  })

  it('throws when a created order has no checkout link', async () => {
    mockFetchInfoOnce.mockResolvedValue(makeReply(200, { id: 'order-1' }))
    await expect(createBanxaOrder('banxa3', request)).rejects.toThrow(
      lstrings.error_generic_message
    )
    expect(warnings).toEqual([expect.stringContaining('checkoutUrl')])
  })

  it('explains and logs a timeout', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    warn.mockClear()
    mockFetchInfoOnce.mockRejectedValue(new Error('Aborted'))
    await expect(createBanxaOrder('banxa3', request)).rejects.toThrow(
      lstrings.error_generic_message
    )
    expect(warn.mock.calls).toEqual([
      ['Banxa failed to create an order: Error: Aborted']
    ])
    warn.mockRestore()
  })

  it('looks up and confirms an order', async () => {
    mockFetchInfo.mockResolvedValueOnce(makeReply(200, PAYABLE))
    expect(await getBanxaOrder('banxa3', 'order-1')).toEqual(PAYABLE)

    mockFetchInfo.mockResolvedValueOnce(makeReply(200, { success: true }))
    const payment = {
      transactionHash: 'txid',
      sourceAddress: 'mine',
      targetAddress: 'theirs'
    }
    await confirmBanxaOrder('banxa3', 'order-1', payment)

    const paths = mockFetchInfo.mock.calls.map(([path]) => path)
    expect(paths).toEqual([
      'v1/banxa/banxa3/orders/order-1',
      'v1/banxa/banxa3/orders/order-1/confirm'
    ])
    const [, options] = mockFetchInfo.mock.calls[1]
    expect(JSON.parse(options?.body as string)).toEqual(payment)
  })

  it('accepts an order without its amount and addresses', async () => {
    mockFetchInfo.mockResolvedValueOnce(
      makeReply(200, {
        id: 'order-1',
        status: 'pendingPayment',
        cryptoAmount: null,
        walletAddress: null,
        walletAddressTag: null
      })
    )
    expect(await getBanxaOrder('banxa3', 'order-1')).toEqual(
      order('pendingPayment')
    )
  })

  it('refuses an amount that is not text', async () => {
    mockFetchInfo.mockResolvedValueOnce(
      makeReply(200, { ...PAYABLE_ORDER, cryptoAmount: 0.0015 })
    )
    await expect(getBanxaOrder('banxa3', 'order-1')).rejects.toThrow(
      'cryptoAmount'
    )
  })

  it('throws when a lookup or a confirmation is refused', async () => {
    mockFetchInfo.mockResolvedValueOnce(
      makeReply(422, { success: false, message: 'Order not found' })
    )
    await expect(getBanxaOrder('banxa3', 'order-1')).rejects.toThrow(
      'Order not found'
    )
    mockFetchInfo.mockResolvedValueOnce(
      makeReply(502, { success: false, message: 'Banxa is unavailable' })
    )
    await expect(
      confirmBanxaOrder('banxa3', 'order-1', {
        transactionHash: 'txid',
        sourceAddress: 'mine',
        targetAddress: 'theirs'
      })
    ).rejects.toThrow('Banxa is unavailable')
  })
})

/** Answers each lookup with the next reply, then repeats the last one. */
const makeLookup = (
  replies: Array<BanxaOrderState | Error>
): jest.Mock<() => Promise<BanxaOrderState>> => {
  let index = 0
  return jest.fn(async () => {
    const reply = replies[Math.min(index++, replies.length - 1)]
    if (reply instanceof Error) throw reply
    return reply
  })
}

describe('handleBanxaBuyReturn', () => {
  const run = async (
    replies: Array<BanxaOrderState | Error>
  ): Promise<{
    lookups: number
    successes: string[]
    toasts: string[]
    exits: number
  }> => {
    const lookUpOrder = makeLookup(replies)
    const successes: string[] = []
    const toasts: string[] = []
    const exitScene = jest.fn(() => {})
    const done = handleBanxaBuyReturn({
      lookUpOrder,
      quotedCryptoAmount: '0.002',
      onSuccess: cryptoAmount => {
        successes.push(cryptoAmount)
      },
      showToast: message => {
        toasts.push(message)
      },
      exitScene
    })
    await jest.advanceTimersByTimeAsync(10000)
    await done
    return {
      lookups: lookUpOrder.mock.calls.length,
      successes,
      toasts,
      exits: exitScene.mock.calls.length
    }
  }

  it.each([
    'waitingPayment',
    'paymentReceived',
    'inProgress',
    'cryptoTransferred',
    'coinTransferred',
    'complete'
  ])('succeeds on %s', async status => {
    expect(await run([order(status, { cryptoAmount: '0.0015' })])).toEqual({
      lookups: 1,
      successes: ['0.0015'],
      toasts: [],
      exits: 1
    })
  })

  it.each([
    ['cancelled', lstrings.fiat_plugin_buy_cancelled],
    ['declined', lstrings.fiat_plugin_buy_failed_try_again],
    ['expired', lstrings.fiat_plugin_buy_failed_try_again],
    ['refunded', lstrings.fiat_plugin_buy_failed_try_again],
    ['extraVerification', lstrings.fiat_plugin_buy_unknown_status],
    ['somethingNew', lstrings.fiat_plugin_buy_unknown_status]
  ])('explains %s', async (status, message) => {
    expect(await run([order(status)])).toEqual({
      lookups: 1,
      successes: [],
      toasts: [message],
      exits: 1
    })
  })

  it.each([[undefined], [ZERO]])(
    'reports the quoted amount when the order has %s',
    async cryptoAmount => {
      const result = await run([order('inProgress', { cryptoAmount })])
      expect(result.successes).toEqual(['0.002'])
    }
  )

  it('reports nothing after a logout during the lookup', async () => {
    const paid = order('complete', { cryptoAmount: '0.0015' })
    const result = run([order('pendingPayment'), paid])
    endLoginSession()
    expect(await result).toMatchObject({ successes: [], toasts: [], exits: 0 })
  })

  it('waits for a status that lags the payment', async () => {
    const result = await run([
      order('pendingPayment', { cryptoAmount: ZERO }),
      new Error('503'),
      order('paymentReceived', { cryptoAmount: '0.0015' })
    ])
    expect(result).toMatchObject({ lookups: 3, successes: ['0.0015'] })
  })

  it.each([[order('pendingPayment')], [new Error('offline')]])(
    'gives up after three more lookups',
    async reply => {
      expect(await run([reply])).toEqual({
        lookups: 4,
        successes: [],
        toasts: [lstrings.fiat_plugin_buy_unknown_status],
        exits: 1
      })
    }
  )

  it('logs a status it does not know', async () => {
    await run([order('somethingNew')])
    expect(warnings).toEqual([
      'Banxa buy returned with order status somethingNew'
    ])
  })

  it('logs giving up once', async () => {
    await run([new Error('offline')])
    expect(warnings).toEqual([
      'Banxa order lookup failed after 4 tries, last: Error: offline'
    ])
  })

  it('logs nothing when the customer leaves an unpaid order', async () => {
    await run([order('pendingPayment')])
    expect(warnings).toEqual([])
  })

  it('gives up on lookups that hang', async () => {
    const lookUpOrder = jest.fn(
      async () => await new Promise<BanxaOrderState>(() => {})
    )
    const toasts: string[] = []
    const done = handleBanxaBuyReturn({
      lookUpOrder,
      quotedCryptoAmount: '0.002',
      onSuccess: () => {},
      showToast: message => {
        toasts.push(message)
      },
      exitScene: () => {}
    })
    await jest.advanceTimersByTimeAsync(20000)
    await done
    expect(lookUpOrder).toHaveBeenCalledTimes(2)
    expect(toasts).toEqual([lstrings.fiat_plugin_buy_unknown_status])
  })

  it('blocks the Android back button while it looks', async () => {
    const remove = jest.fn()
    const listen = jest
      .spyOn(BackHandler, 'addEventListener')
      .mockReturnValue({ remove })
    let answer: ((order: BanxaOrderState) => void) | undefined
    const done = handleBanxaBuyReturn({
      lookUpOrder: async () =>
        await new Promise<BanxaOrderState>(resolve => {
          answer = resolve
        }),
      quotedCryptoAmount: '0.002',
      onSuccess: () => {},
      showToast: () => {},
      exitScene: () => {}
    })
    const [event, handler] = listen.mock.calls[0]
    expect(event).toBe('hardwareBackPress')
    expect((handler as () => boolean)()).toBe(true)
    await flush()
    expect(remove).not.toHaveBeenCalled()

    answer?.(order('complete'))
    await done
    expect(remove).toHaveBeenCalledTimes(1)
  })
})

describe('makeBanxaSellFlow', () => {
  interface Harness {
    flow: ReturnType<typeof makeBanxaSellFlow>
    lookUpOrder: jest.Mock<() => Promise<BanxaOrderState>>
    confirmOrder: jest.Mock<(payment: object) => Promise<void>>
    sends: SendScene2Params[]
    finishSend: (result: EdgeTransaction | Error) => Promise<void>
    sold: string[]
    toasts: string[]
    errors: unknown[]
    exitScene: jest.Mock<() => void>
  }

  const makeHarness = (
    replies: Array<BanxaOrderState | Error>,
    memoOptions: EdgeMemoOption[] = [],
    onSentError?: Error
  ): Harness => {
    const lookUpOrder = makeLookup(replies)
    const confirmOrder = jest.fn(async (_payment: object) => {})
    const sends: SendScene2Params[] = []
    const sold: string[] = []
    const toasts: string[] = []
    const errors: unknown[] = []
    let settle: ((result: EdgeTransaction | Error) => void) | undefined
    const wallet = {
      id: 'wallet-1',
      currencyInfo: { pluginId: 'bitcoin', memoOptions },
      currencyConfig: {
        allTokens: {},
        currencyInfo: {
          pluginId: 'bitcoin',
          currencyCode: 'BTC',
          denominations: [{ name: 'BTC', multiplier: '100000000' }]
        }
      }
    } as unknown as EdgeCurrencyWallet

    // Leaving the web view scene calls its `onClose`, as in the app:
    const exitScene = jest.fn(() => {
      flow.onClose()
    })
    const flow = makeBanxaSellFlow({
      checkoutUrl: CHECKOUT_URL,
      orderId: 'order-1',
      wallet,
      tokenId: null,
      lookUpOrder,
      confirmOrder,
      send: async sendParams => {
        sends.push(sendParams)
        return await new Promise<EdgeTransaction>((resolve, reject) => {
          settle = result => {
            if (result instanceof Error) reject(result)
            else resolve(result)
          }
        })
      },
      onSent: cryptoAmount => {
        sold.push(cryptoAmount)
        if (onSentError != null) throw onSentError
      },
      showToast: message => {
        toasts.push(message)
      },
      showError: error => {
        errors.push(error)
      },
      exitScene
    })
    return {
      flow,
      lookUpOrder,
      confirmOrder,
      sends,
      finishSend: async result => {
        settle?.(result)
        await flush()
      },
      sold,
      toasts,
      errors,
      exitScene
    }
  }

  it('lets the checkout navigate everywhere but back to the app', () => {
    const { flow } = makeHarness([order('pendingPayment')])
    expect(flow.url).toBe(CHECKOUT_URL)
    expect(flow.onShouldStartLoad(CHECKOUT_URL)).toBe(true)
    expect(flow.onShouldStartLoad(STATUS_URL)).toBe(true)
    expect(flow.onShouldStartLoad(RETURN_URL)).toBe(false)
  })

  it('polls the status page until Banxa asks for the crypto', async () => {
    const pending = order('pendingPayment', { walletAddress: 'my-address' })
    const harness = makeHarness([
      ...Array.from({ length: 20 }, () => pending),
      new Error('503'),
      order('waitingPayment', {
        cryptoAmount: ZERO,
        walletAddress: 'deposit-address'
      }),
      order('waitingPayment', { cryptoAmount: '0.0015' }),
      PAYABLE
    ])
    await harness.flow.onUrlChange(STATUS_URL)
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(5000 * 23)
    expect(harness.lookUpOrder).toHaveBeenCalledTimes(23)
    expect(harness.sends).toHaveLength(0)

    await jest.advanceTimersByTimeAsync(5000)
    expect(harness.sends).toEqual([
      {
        walletId: 'wallet-1',
        tokenId: null,
        spendInfo: {
          tokenId: null,
          spendTargets: [
            { nativeAmount: '150000', publicAddress: 'deposit-address' }
          ]
        },
        lockTilesMap: { address: true, amount: true, wallet: true },
        hiddenFeaturesMap: { address: true }
      }
    ])

    // Sending ends the polling and leaves Banxa's page open:
    await harness.finishSend(TX)
    await jest.advanceTimersByTimeAsync(60000)
    expect(harness.lookUpOrder).toHaveBeenCalledTimes(24)
    expect(harness.sold).toEqual(['0.0015'])
    expect(harness.confirmOrder.mock.calls).toEqual([
      [
        {
          transactionHash: 'txid-1',
          targetAddress: 'deposit-address',
          targetAddressTag: undefined
        }
      ]
    ])
    expect(harness.exitScene).not.toHaveBeenCalled()

    // The next return closes it once, quietly:
    harness.flow.onShouldStartLoad(RETURN_URL)
    await harness.flow.onUrlChange(RETURN_URL)
    await flush()
    expect(harness.exitScene).toHaveBeenCalledTimes(1)
    expect(harness.toasts).toEqual([])
    expect(harness.sends).toHaveLength(1)
  })

  it.each<[string, EdgeMemoOption[], object]>([
    [
      'its own memo type',
      [{ type: 'number', memoName: 'destination tag' }],
      { type: 'number', value: '123', memoName: 'destination tag' }
    ],
    [
      'the first visible memo type',
      [{ type: 'hex', hidden: true }, { type: 'text' }],
      { type: 'text', value: '123' }
    ],
    ['no memo types', [], { type: 'text', value: '123' }],
    [
      'only hidden memo types',
      [{ type: 'hex', hidden: true }],
      { type: 'text', value: '123' }
    ]
  ])('sends the deposit tag for %s', async (_name, memoOptions, memo) => {
    const harness = makeHarness(
      [{ ...PAYABLE, walletAddressTag: '123' }],
      memoOptions
    )
    harness.flow.onShouldStartLoad(RETURN_URL)
    await flush()
    expect(harness.sends[0].spendInfo?.memos).toEqual([memo])
    await harness.finishSend(TX)
    expect(harness.confirmOrder.mock.calls[0][0]).toMatchObject({
      targetAddressTag: '123'
    })
  })

  it('opens one send scene for repeated returns and a poll in flight', async () => {
    const harness = makeHarness([PAYABLE])
    let answerPoll: ((order: BanxaOrderState) => void) | undefined
    harness.lookUpOrder.mockImplementationOnce(
      async () =>
        await new Promise<BanxaOrderState>(resolve => {
          answerPoll = resolve
        })
    )
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(5000)
    harness.flow.onShouldStartLoad(RETURN_URL)
    const reports = [
      harness.flow.onUrlChange(RETURN_URL),
      harness.flow.onUrlChange(RETURN_URL)
    ]
    await flush()
    answerPoll?.(PAYABLE)
    await flush()
    expect(harness.sends).toHaveLength(1)
    expect(harness.exitScene).not.toHaveBeenCalled()

    // Android loaded the return page itself, and it has nothing to show:
    await harness.finishSend(TX)
    await Promise.all(reports)
    expect(harness.exitScene).toHaveBeenCalledTimes(1)
  })

  it.each([
    [SendErrorBackPressed, []],
    [
      SendErrorNoTransaction,
      [lstrings.fiat_plugin_sell_failed_to_send_try_again]
    ]
  ])('closes after %s', async (message, toasts) => {
    const harness = makeHarness([PAYABLE])
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(5000)
    await harness.finishSend(new Error(message))
    expect(harness.exitScene).toHaveBeenCalledTimes(1)

    // A late report, and the poll that would have been next:
    await harness.flow.onUrlChange(RETURN_URL)
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(60000)
    expect(harness.exitScene).toHaveBeenCalledTimes(1)
    expect(harness.sends).toHaveLength(1)
    expect(harness.toasts).toEqual(toasts)
    expect(harness.errors).toEqual([])
    expect(harness.sold).toEqual([])
    expect(harness.confirmOrder).not.toHaveBeenCalled()
  })

  it('shows any other send failure', async () => {
    const harness = makeHarness([PAYABLE])
    harness.flow.onShouldStartLoad(RETURN_URL)
    await flush()
    const error = new Error('Broken wallet')
    await harness.finishSend(error)
    expect(harness.errors).toEqual([error])
    expect(harness.exitScene).toHaveBeenCalledTimes(1)
  })

  it('does not report a sent payment as failed', async () => {
    const harness = makeHarness([PAYABLE], [], new Error('Tracking failed'))
    harness.confirmOrder.mockRejectedValue(new Error('502'))
    harness.flow.onShouldStartLoad(RETURN_URL)
    await flush()
    await harness.finishSend(TX)
    expect(harness.sold).toEqual(['0.0015'])
    expect(harness.errors).toEqual([])
    expect(harness.toasts).toEqual([])
    // The checkout is over, so its page closes:
    expect(harness.exitScene).toHaveBeenCalledTimes(1)
    expect(harness.confirmOrder).toHaveBeenCalledTimes(1)
    expect(warnings).toEqual([
      'Failed to log Banxa sell: Error: Tracking failed',
      'Failed to confirm Banxa order order-1 with transaction txid-1: Error: 502'
    ])
  })

  it('closes after a return during the send', async () => {
    const harness = makeHarness([PAYABLE])
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(5000)
    expect(harness.sends).toHaveLength(1)
    harness.flow.onShouldStartLoad(RETURN_URL)
    await flush()
    expect(harness.exitScene).not.toHaveBeenCalled()
    await harness.finishSend(TX)
    expect(harness.exitScene).toHaveBeenCalledTimes(1)
  })

  it('stops waiting for a confirmation that hangs', async () => {
    const harness = makeHarness([PAYABLE])
    harness.confirmOrder.mockImplementation(async () => {
      await new Promise<void>(() => {})
    })
    harness.flow.onShouldStartLoad(RETURN_URL)
    await flush()
    await harness.finishSend(TX)
    expect(harness.exitScene).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(30000)
    expect(harness.exitScene).toHaveBeenCalledTimes(1)
  })

  it('sends no memo for an empty tag, and rounds the amount up', async () => {
    const harness = makeHarness([
      { ...PAYABLE, cryptoAmount: '0.0015000001', walletAddressTag: '' }
    ])
    harness.flow.onShouldStartLoad(RETURN_URL)
    await flush()
    expect(harness.sends[0].spendInfo).toEqual({
      tokenId: null,
      spendTargets: [
        { nativeAmount: '150001', publicAddress: 'deposit-address' }
      ]
    })
  })

  it('does not pay while the order names no deposit', async () => {
    // Before `waitingPayment` the address is the customer's own:
    const harness = makeHarness([
      order('inProgress', {
        cryptoAmount: '0.0015',
        walletAddress: 'my-address'
      })
    ])
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(20000)
    expect(harness.lookUpOrder).toHaveBeenCalledTimes(4)
    expect(harness.sends).toHaveLength(0)
  })

  it('polls one lookup at a time, and gives up on one that hangs', async () => {
    const harness = makeHarness([PAYABLE])
    harness.lookUpOrder.mockImplementationOnce(
      async () => await new Promise<BanxaOrderState>(() => {})
    )
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(10000)
    expect(harness.lookUpOrder).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(10000)
    expect(harness.sends).toHaveLength(1)
  })

  it('shows polls that keep failing, once per cause', async () => {
    const harness = makeHarness([
      new Error('offline'),
      new Error('offline'),
      order('pendingPayment'),
      new Error('offline')
    ])
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(5000 * 5)
    expect(harness.errors).toEqual([])
    await jest.advanceTimersByTimeAsync(5000 * 10)
    expect(harness.errors).toEqual([new Error('offline')])
    expect(warnings).toEqual([
      'Banxa order poll failed: Error: offline',
      'Banxa order poll failed: Error: offline'
    ])
  })

  /** The error of a lookup that our server has no time for. */
  const makeBusyError = async (): Promise<Error> => {
    mockFetchInfo.mockResolvedValue(
      makeReply(503, { success: false, message: 'Busy' })
    )
    const busy: unknown = await getBanxaOrder('banxa3', 'order-1').catch(
      (error: unknown) => error
    )
    if (busy instanceof Error) return busy
    throw new Error('The lookup did not fail')
  }

  it('does not count a busy server as a failing one', async () => {
    const busy = await makeBusyError()
    const offline = new Error('offline')
    const harness = makeHarness([busy, busy, offline, offline, PAYABLE])
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(5000 * 5)
    expect(harness.errors).toEqual([])
    expect(harness.sends).toHaveLength(1)
  })

  it.each([
    ['address', { walletAddress: '' }],
    ['amount', { cryptoAmount: ZERO }]
  ])('explains a payment that keeps missing its %s', async (_name, missing) => {
    const harness = makeHarness([{ ...PAYABLE, ...missing }])
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(5000 * 2)
    expect(harness.errors).toEqual([])
    await jest.advanceTimersByTimeAsync(5000 * 3)
    expect(harness.errors).toHaveLength(1)
    expect(harness.sends).toHaveLength(0)
    expect(warnings).toEqual([
      'Banxa order poll failed: Banxa order order-1 waits for a payment without an address or amount'
    ])
  })

  it('keeps polling quietly while our server is busy', async () => {
    const busy = await makeBusyError()
    const harness = makeHarness([busy, busy, busy, busy, PAYABLE])
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(5000 * 5)
    expect(harness.errors).toEqual([])
    expect(harness.sends).toHaveLength(1)
  })

  /** Starts a poll that answers when the test says. */
  const holdPoll = async (
    harness: ReturnType<typeof makeHarness>
  ): Promise<{
    answer: (order: BanxaOrderState) => void
    fail: (error: Error) => void
  }> => {
    let answer: ((order: BanxaOrderState) => void) | undefined
    let fail: ((error: Error) => void) | undefined
    harness.lookUpOrder.mockImplementationOnce(
      async () =>
        await new Promise<BanxaOrderState>((resolve, reject) => {
          answer = resolve
          fail = reject
        })
    )
    await harness.flow.onUrlChange(STATUS_URL)
    await jest.advanceTimersByTimeAsync(5000)
    if (answer == null || fail == null) throw new Error('No poll started')
    return { answer, fail }
  }

  it('does not pay when a poll answers after closing', async () => {
    const harness = makeHarness([PAYABLE])
    const poll = await holdPoll(harness)
    harness.flow.onClose()
    poll.answer(PAYABLE)
    await flush()
    expect(harness.sends).toHaveLength(0)
  })

  it('ignores a poll that fails after closing', async () => {
    const harness = makeHarness([PAYABLE])
    const poll = await holdPoll(harness)
    harness.flow.onClose()
    poll.fail(new Error('offline'))
    await flush()
    expect(warnings).toEqual([])
  })

  it('leaves a return in charge when a poll answers during it', async () => {
    const harness = makeHarness([order('cancelled')])
    const poll = await holdPoll(harness)
    let answerReturn: ((order: BanxaOrderState) => void) | undefined
    harness.lookUpOrder.mockImplementationOnce(
      async () =>
        await new Promise<BanxaOrderState>(resolve => {
          answerReturn = resolve
        })
    )
    harness.flow.onShouldStartLoad(RETURN_URL)
    await flush()
    poll.answer(PAYABLE)
    await flush()
    expect(harness.sends).toHaveLength(0)

    answerReturn?.(order('cancelled'))
    await flush()
    expect(harness.sends).toHaveLength(0)
    expect(harness.exitScene).toHaveBeenCalledTimes(1)
  })

  it('looks up and explains a cancelled order once', async () => {
    const harness = makeHarness([order('cancelled')])
    harness.flow.onShouldStartLoad(RETURN_URL)
    await Promise.all([
      harness.flow.onUrlChange(RETURN_URL),
      harness.flow.onUrlChange(RETURN_URL)
    ])
    await flush()
    expect(harness.lookUpOrder).toHaveBeenCalledTimes(1)
    expect(harness.toasts).toEqual([lstrings.fiat_plugin_sell_cancelled])
    expect(harness.exitScene).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['paymentReceived', []],
    ['inProgress', []],
    ['cryptoTransferred', []],
    ['coinTransferred', []],
    ['complete', []],
    ['extraVerification', []],
    ['somethingNew', []],
    ['cancelled', [lstrings.fiat_plugin_sell_cancelled]],
    ['declined', [lstrings.fiat_plugin_sell_failed_try_again]],
    ['expired', [lstrings.fiat_plugin_sell_failed_try_again]],
    ['refunded', [lstrings.fiat_plugin_sell_failed_try_again]]
  ])('closes on a return at %s', async (status, toasts) => {
    const harness = makeHarness([order(status)])
    harness.flow.onShouldStartLoad(RETURN_URL)
    await flush()
    expect(harness.lookUpOrder).toHaveBeenCalledTimes(1)
    expect(harness.exitScene).toHaveBeenCalledTimes(1)
    expect(harness.toasts).toEqual(toasts)
    expect(harness.sends).toHaveLength(0)
    expect(harness.sold).toEqual([])
    expect(warnings).toEqual(
      ['extraVerification', 'somethingNew'].includes(status)
        ? [`Banxa sell returned with order status ${status}`]
        : []
    )
  })

  it.each([
    ['still pending', order('pendingPayment'), []],
    [
      'unreachable',
      new Error('offline'),
      [lstrings.fiat_plugin_sell_failed_try_again]
    ],
    [
      'missing its amount',
      { ...PAYABLE, cryptoAmount: ZERO },
      [lstrings.fiat_plugin_sell_failed_try_again]
    ]
  ])(
    'gives up on a return when the order is %s',
    async (_name, reply, toasts) => {
      const harness = makeHarness([reply])
      harness.flow.onShouldStartLoad(RETURN_URL)
      await jest.advanceTimersByTimeAsync(10000)
      expect(harness.lookUpOrder).toHaveBeenCalledTimes(4)
      expect(harness.exitScene).toHaveBeenCalledTimes(1)
      expect(harness.toasts).toEqual(toasts)
      expect(harness.sends).toHaveLength(0)
    }
  )

  it('recovers from a failed lookup on return', async () => {
    const harness = makeHarness([new Error('503'), PAYABLE])
    harness.flow.onShouldStartLoad(RETURN_URL)
    await jest.advanceTimersByTimeAsync(2000)
    expect(harness.sends).toHaveLength(1)
  })

  it('does nothing once the customer closes the web view', async () => {
    const harness = makeHarness([order('pendingPayment'), PAYABLE])
    harness.flow.onShouldStartLoad(RETURN_URL)
    await flush()
    harness.flow.onClose()
    await jest.advanceTimersByTimeAsync(60000)
    expect(harness.lookUpOrder).toHaveBeenCalledTimes(1)
    expect(warnings).toEqual([])
    expect(harness.sends).toHaveLength(0)
    expect(harness.exitScene).not.toHaveBeenCalled()
    expect(harness.toasts).toEqual([])
  })
})
