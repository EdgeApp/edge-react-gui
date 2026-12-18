/**
 * Live contract test for MoonPay `GET /v1/transactions/:id`.
 *
 * Run with the package.json `nettest` script. Needs the network,
 * `MOONPAY_API_KEY` (MoonPay's publishable `pk_live_` key) and
 * `MOONPAY_PENDING_TX_ID` (a buy order that is still pending); without them
 * the case is skipped with a printed reason. `MOONPAY_API_URL` overrides the
 * default `https://api.moonpay.com`.
 *
 * Pins the odd-input catalog entry "MoonPay GET /v1/transactions/:id:
 * pending buy has null quoteCurrencyAmount": right after the widget
 * redirect, MoonPay reports the crypto amount and the fees as null, and the
 * buy tracking must still parse the order.
 */
import { describe, expect, it } from '@jest/globals'

import { getMoonpayBuyApiAmounts } from '../../../plugins/ramps/moonpay/moonpayBuyTracking'
import { asMoonpayTransaction } from '../../../plugins/ramps/moonpay/moonpayRampTypes'

const apiKey = process.env.MOONPAY_API_KEY
const apiUrl = process.env.MOONPAY_API_URL ?? 'https://api.moonpay.com'
const pendingTxId = process.env.MOONPAY_PENDING_TX_ID

const itWithKey = apiKey == null || pendingTxId == null ? it.skip : it
if (apiKey == null || pendingTxId == null) {
  console.log(
    'MoonPay transaction nettest skipped: MOONPAY_API_KEY or MOONPAY_PENDING_TX_ID is not set'
  )
}

describe('MoonPay GET /v1/transactions/:id', () => {
  itWithKey(
    'parses a pending buy order',
    async () => {
      const response = await fetch(
        `${apiUrl}/v1/transactions/${pendingTxId ?? ''}?apiKey=${apiKey ?? ''}`
      )
      if (!response.ok) {
        throw new Error(
          `GET /v1/transactions/${pendingTxId ?? ''} returned ${
            response.status
          }: ${await response.text()}`
        )
      }
      const reply: unknown = await response.json()

      // The case only means something while the order is still pending: a
      // settled order has its amounts filled in and would pass without
      // exercising the null replies this test pins.
      const raw = reply as { status?: unknown; quoteCurrencyAmount?: unknown }
      if (raw.status !== 'pending' || raw.quoteCurrencyAmount !== null) {
        throw new Error(
          `MOONPAY_PENDING_TX_ID must name a pending order with a null quoteCurrencyAmount (got status ${String(
            raw.status
          )}, quoteCurrencyAmount ${String(raw.quoteCurrencyAmount)})`
        )
      }

      const moonpayTx = asMoonpayTransaction(reply)
      console.log('Pending order amounts:', {
        quoteCurrencyAmount: moonpayTx.quoteCurrencyAmount,
        feeAmount: moonpayTx.feeAmount,
        networkFeeAmount: moonpayTx.networkFeeAmount,
        extraFeeAmount: moonpayTx.extraFeeAmount
      })

      const api = getMoonpayBuyApiAmounts(moonpayTx)
      expect(moonpayTx.quoteCurrencyAmount).toBeUndefined()
      expect(api.cryptoAmount).toBeUndefined()
    },
    30000
  )
})
