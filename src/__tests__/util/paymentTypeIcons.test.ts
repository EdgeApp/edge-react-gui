import type { FiatPaymentType } from '../../plugins/gui/fiatPluginTypes'
import type { Theme } from '../../types/Theme'
import {
  getPaymentTypeIcon,
  getPaymentTypeThemeKey
} from '../../util/paymentTypeIcons'

describe('paymentTypeIcons', () => {
  const mockTheme = {
    paymentTypeLogoApplePay: { uri: 'apple-pay-icon.png' },
    paymentTypeLogoBancomatPay: { uri: 'bancomat-pay-icon.png' },
    paymentTypeLogoBancontact: { uri: 'bancontact-icon.png' },
    paymentTypeLogoBankTransfer: { uri: 'bank-transfer-icon.png' },
    paymentTypeLogoBelfius: { uri: 'belfius-icon.png' },
    paymentTypeLogoBlik: { uri: 'blik-icon.png' },
    paymentTypeLogoCashApp: { uri: 'cash-app-icon.png' },
    paymentTypeLogoCreditCard: { uri: 'credit-card-icon.png' },
    paymentTypeLogoEps: { uri: 'eps-icon.png' },
    paymentTypeLogoFasterPayments: { uri: 'faster-payments-icon.png' },
    paymentTypeLogoGooglePay: { uri: 'google-pay-icon.png' },
    paymentTypeLogoIdeal: { uri: 'ideal-icon.png' },
    paymentTypeLogoInterac: { uri: 'interac-icon.png' },
    paymentTypeLogoKlarna: { uri: 'klarna-icon.png' },
    paymentTypeLogoMbWay: { uri: 'mb-way-icon.png' },
    paymentTypeLogoMultibanco: { uri: 'multibanco-icon.png' },
    paymentTypeLogoNeteller: { uri: 'neteller-icon.png' },
    paymentTypeLogoPayid: { uri: 'payid-icon.png' },
    paymentTypeLogoPaypal: { uri: 'paypal-icon.png' },
    paymentTypeLogoPix: { uri: 'pix-icon.png' },
    paymentTypeLogoRevolut: { uri: 'revolut-icon.png' },
    paymentTypeLogoSkrill: { uri: 'skrill-icon.png' },
    paymentTypeLogoSwish: { uri: 'swish-icon.png' },
    paymentTypeLogoVenmo: { uri: 'venmo-icon.png' },
    paymentTypeLogoVietQr: { uri: 'vietqr-icon.png' }
  } as any

  // The eight domestic schemes and the Neteller and Skrill e-wallets, with
  // their theme keys and mock icons:
  const brandLogos: Array<[FiatPaymentType, keyof Theme, string]> = [
    ['bancomatpay', 'paymentTypeLogoBancomatPay', 'bancomat-pay-icon.png'],
    ['bancontact', 'paymentTypeLogoBancontact', 'bancontact-icon.png'],
    ['belfius', 'paymentTypeLogoBelfius', 'belfius-icon.png'],
    ['blik', 'paymentTypeLogoBlik', 'blik-icon.png'],
    ['eps', 'paymentTypeLogoEps', 'eps-icon.png'],
    ['mbway', 'paymentTypeLogoMbWay', 'mb-way-icon.png'],
    ['multibanco', 'paymentTypeLogoMultibanco', 'multibanco-icon.png'],
    ['neteller', 'paymentTypeLogoNeteller', 'neteller-icon.png'],
    ['skrill', 'paymentTypeLogoSkrill', 'skrill-icon.png'],
    ['swish', 'paymentTypeLogoSwish', 'swish-icon.png']
  ]

  describe('getPaymentTypeThemeKey', () => {
    it('should return correct theme key for known payment types', () => {
      expect(getPaymentTypeThemeKey('applepay')).toBe('paymentTypeLogoApplePay')
      expect(getPaymentTypeThemeKey('credit')).toBe('paymentTypeLogoCreditCard')
      expect(getPaymentTypeThemeKey('paypal')).toBe('paymentTypeLogoPaypal')
      expect(getPaymentTypeThemeKey('klarna')).toBe('paymentTypeLogoKlarna')
      expect(getPaymentTypeThemeKey('cashapp')).toBe('paymentTypeLogoCashApp')
      expect(getPaymentTypeThemeKey('vietqr')).toBe('paymentTypeLogoVietQr')
    })

    it.each(brandLogos)(
      'should return the brand logo key for %s',
      (paymentType, themeKey) => {
        expect(getPaymentTypeThemeKey(paymentType)).toBe(themeKey)
      }
    )

    it('should return bank transfer key for fallback payment types', () => {
      expect(getPaymentTypeThemeKey('ach')).toBe('paymentTypeLogoBankTransfer')
      expect(getPaymentTypeThemeKey('sepa')).toBe('paymentTypeLogoBankTransfer')
      expect(getPaymentTypeThemeKey('wire')).toBe('paymentTypeLogoBankTransfer')
    })
  })

  describe('getPaymentTypeIcon', () => {
    it('should return correct icon for known payment types', () => {
      expect(getPaymentTypeIcon('applepay', mockTheme)).toEqual({
        uri: 'apple-pay-icon.png'
      })
      expect(getPaymentTypeIcon('credit', mockTheme)).toEqual({
        uri: 'credit-card-icon.png'
      })
      expect(getPaymentTypeIcon('klarna', mockTheme)).toEqual({
        uri: 'klarna-icon.png'
      })
      expect(getPaymentTypeIcon('cashapp', mockTheme)).toEqual({
        uri: 'cash-app-icon.png'
      })
      expect(getPaymentTypeIcon('vietqr', mockTheme)).toEqual({
        uri: 'vietqr-icon.png'
      })
    })

    it.each(brandLogos)(
      'should return the brand logo for %s',
      (paymentType, themeKey, uri) => {
        expect(getPaymentTypeIcon(paymentType, mockTheme)).toEqual({ uri })
        expect(mockTheme[themeKey]).toEqual({ uri })
      }
    )

    it('should return bank transfer icon for fallback payment types', () => {
      expect(getPaymentTypeIcon('ach', mockTheme)).toEqual({
        uri: 'bank-transfer-icon.png'
      })
      expect(getPaymentTypeIcon('sepa', mockTheme)).toEqual({
        uri: 'bank-transfer-icon.png'
      })
    })

    it('should return undefined for invalid theme key', () => {
      const invalidTheme = {} as any
      expect(getPaymentTypeIcon('applepay', invalidTheme)).toBeUndefined()
    })
  })
})
