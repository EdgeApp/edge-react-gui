import { asValue } from 'cleaners'

import type { FiatPaymentType } from '../../gui/fiatPluginTypes'

export const asPaymentMethodId = asValue(
  'method-id-credit-card',
  'method-id-credit-card-out',
  'method-id-mass-pay-out',
  'method-id-mass-pay-credit-card-out',
  'method-id_bridgerpay_revolutpay',
  'method-id-trustly',
  'method-id_bridgerpay_directa24_pse',
  'method-id_bridgerpay_directa24_colombia_payout',
  'method-id_bridgerpay_directa24_spei',
  'method-id_bridgerpay_directa24_mexico_payout',
  'method-id_bridgerpay_directa24_pix',
  'method-id_bridgerpay_directa24_pix_payout'
)

export type PaymentMethodId = ReturnType<typeof asPaymentMethodId>

export const PAYMENT_METHOD_MAP: Record<PaymentMethodId, FiatPaymentType> = {
  'method-id-trustly': 'ach',
  'method-id-credit-card': 'credit',
  'method-id-credit-card-out': 'credit',
  'method-id-mass-pay-out': 'credit', // Legacy US card payout slug (now retired by Paybis)
  'method-id-mass-pay-credit-card-out': 'credit', // Current US card payout slug
  'method-id_bridgerpay_revolutpay': 'revolut',
  'method-id_bridgerpay_directa24_pse': 'pse',
  'method-id_bridgerpay_directa24_colombia_payout': 'colombiabank',
  'method-id_bridgerpay_directa24_spei': 'spei',
  'method-id_bridgerpay_directa24_mexico_payout': 'mexicobank',
  'method-id_bridgerpay_directa24_pix': 'pix',
  'method-id_bridgerpay_directa24_pix_payout': 'pix'
}
