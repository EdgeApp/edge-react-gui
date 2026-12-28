import { gt, lt, mul, toFixed } from 'biggystring'
import {
  asArray,
  asEither,
  asJSON,
  asMaybe,
  asNumber,
  asObject,
  asOptional,
  asString,
  asValue
} from 'cleaners'
import type {
  EdgeCurrencyWallet,
  EdgeSpendInfo,
  EdgeTokenId
} from 'edge-core-js'
import { sprintf } from 'sprintf-js'

import { lstrings } from '../../../locales/strings'
import { getExchangeDenom } from '../../../selectors/DenominationSelectors'
import type { HomeAddress, SepaInfo } from '../../../types/FormTypes'
import type { StringMap } from '../../../types/types'
import { CryptoAmount } from '../../../util/CryptoAmount'
import { utf8 } from '../../../util/encoding'
import {
  makeResponseError,
  MAX_ERROR_BODY_LENGTH,
  removeIsoPrefix,
  truncateString
} from '../../../util/utils'
import { SendErrorBackPressed } from '../fiatPlugin'
import type {
  FiatDirection,
  FiatPaymentType,
  FiatPluginUi
} from '../fiatPluginTypes'
import {
  type FiatProvider,
  type FiatProviderApproveQuoteParams,
  type FiatProviderAssetMap,
  FiatProviderError,
  type FiatProviderFactory,
  type FiatProviderFactoryParams,
  type FiatProviderGetQuoteParams,
  type FiatProviderQuote
} from '../fiatProviderTypes'
import { getPublicAddress, makeCheckDue } from './common'
import { ProviderSupportStore } from './ProviderSupportStore'

const providerId = 'bity'
const storeId = 'com.bity'
const partnerIcon = 'logoBity.png'
const pluginDisplayName = 'Bity'
const providerDisplayName = pluginDisplayName
const supportEmail = 'support_edge@bity.com'
const supportedPaymentType: FiatPaymentType = 'sepa'
const partnerFee = 0.005

const noKycCurrencyCodes: Record<FiatDirection, FiatProviderAssetMap> = {
  buy: {
    providerId,
    fiat: {},
    crypto: {
      bitcoin: [{ tokenId: null }],
      ethereum: [{ tokenId: null }],
      litecoin: [{ tokenId: null }]
    }
  },
  sell: {
    providerId,
    fiat: {},
    crypto: {
      bitcoin: [{ tokenId: null }],
      // Add USDT and USDC for no-KYC sell
      ethereum: [
        { tokenId: null },
        { tokenId: 'dac17f958d2ee523a2206206994597c13d831ec7' },
        { tokenId: 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' }
      ]
    }
  }
}

const supportedRegionCodes = [
  'AT',
  'BE',
  'BG',
  'CH',
  'CZ',
  'DK',
  'EE',
  'FI',
  'FR',
  'DE',
  'GR',
  'HU',
  'IE', // Ireland
  'IT',
  'LV',
  'LT',
  'LU',
  'NL',
  'PL',
  'PT',
  'RO',
  'SK',
  'SI',
  'ES',
  'SE',
  'HR',
  'LI',
  'NO',
  'SM',
  'GB'
]

const CURRENCY_PLUGINID_MAP: StringMap = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  LTC: 'litecoin',
  USDC: 'ethereum',
  USDT: 'ethereum'
}

const EDGE_CLIENT_ID = '4949bf59-c23c-4d71-949e-f5fd56ff815b'

const asBityApiKeys = asObject({
  clientId: asMaybe(asString, EDGE_CLIENT_ID)
})

const asBityCurrencyTag = asValue('crypto', 'erc20', 'ethereum', 'fiat')
const asBityCurrency = asObject({
  tags: asArray(asBityCurrencyTag),
  code: asString,
  max_digits_in_decimal_part: asNumber
})
const asBityCurrencyResponse = asObject({ currencies: asArray(asBityCurrency) })

const asBityError = asObject({ code: asString, message: asString })
const asBityErrorResponse = asObject({ errors: asArray(asBityError) })

// const asCurrencyAmount = asObject({
//   amount: asString,
//   currency: asString
// })

// const asPriceBreakdown = asObject({
//   customer_trading_fee: asCurrencyAmount,
//   output_transaction_cost: asCurrencyAmount,
//   'non-verified_fee': asCurrencyAmount
// })

// Main cleaner for the input object
const asInputObject = asObject({
  // object_information_optional: asOptional(asBoolean), // optional field
  // type: asString,
  amount: asString,
  currency: asString,
  minimum_amount: asOptional(asString)
})

// Main cleaner for the output object
const asOutputObject = asObject({
  // type: asString,
  amount: asString,
  currency: asString,
  minimum_amount: asOptional(asString)
})

// Complete data cleaner
const asBityQuote = asObject({
  input: asInputObject,
  output: asOutputObject
  // price_breakdown: asPriceBreakdown
})

export type BityCurrency = ReturnType<typeof asBityCurrency>
export type BityCurrencyTag = ReturnType<typeof asBityCurrencyTag>

interface BityQuoteRequest {
  input: {
    amount?: string
    currency: string
  }
  output: {
    amount?: string
    currency: string
  }
}

interface BityBuyOrderRequest {
  client_value: number
  input: {
    amount: string
    currency: string
    type: 'bank_account'
    iban: string
    bic_swift: string
  }
  output: {
    currency: string
    type: 'crypto_address'
    crypto_address: string
  }
  partner_fee: { factor: number }
}

interface BitySellOrderRequest {
  client_value: number
  input: {
    amount: string
    currency: string
    type: 'crypto_address'
    crypto_address: string
  }
  output: {
    currency: string
    type: 'bank_account'
    iban: string
    bic_swift: string
    owner: {
      name: string
      street_name: string
      building_number: string
      town_name: string
      country: string
      country_subdivision: string
      post_code: string
    }
  }
  partner_fee: { factor: number }
}

const asBitySellApproveQuoteResponse = asObject({
  id: asString,
  input: asObject({
    amount: asString,
    currency: asString,
    crypto_address: asString
  }),
  output: asObject({
    amount: asString,
    currency: asString
  }),
  payment_details: asObject({
    crypto_address: asString,
    type: asValue('crypto_address')
  })
})

const asBityBuyApproveQuoteResponse = asObject({
  id: asString,
  input: asObject({
    amount: asString,
    currency: asString
  }),
  output: asObject({
    amount: asString,
    currency: asString,
    crypto_address: asString
  }),
  payment_details: asObject({
    iban: asString,
    swift_bic: asString,
    reference: asString,
    recipient_name: asString,
    recipient: asString
  })
})

const asBityApproveQuoteResponse = asEither(
  asBityBuyApproveQuoteResponse,
  asBitySellApproveQuoteResponse
)

type BityApproveQuoteResponse = ReturnType<typeof asBityApproveQuoteResponse>

class BityError extends Error {
  code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

type BityQuote = ReturnType<typeof asBityQuote>

/** Describes a failed order, with the reason if there is one. */
const getOrderErrorText = (error: unknown, isBuy: boolean): string => {
  const failed = isBuy
    ? lstrings.fiat_plugin_buy_failed_try_again
    : lstrings.fiat_plugin_sell_failed_try_again
  if (error instanceof BityError && error.code === 'exceeds_quota') {
    return sprintf(lstrings.error_kyc_required_s, error.message)
  }
  return error instanceof Error ? `${failed}\n\n${error.message}` : failed
}

/** Reads the errors in a failed reply, or none if the body is not Bity's. */
const parseBityErrors = (text: string): Array<ReturnType<typeof asBityError>> =>
  asMaybe(asJSON(asBityErrorResponse))(text)?.errors ?? []

const fetchBityQuote = async (
  bodyData: BityQuoteRequest
): Promise<BityQuote> => {
  const request = {
    method: 'POST',
    headers: {
      Host: 'exchange.api.bity.com',
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(bodyData)
  }
  const result = await fetch(
    'https://exchange.api.bity.com/v2/orders/estimate',
    request
  )
  if (!result.ok) {
    const text = await result.text()
    const errors = parseBityErrors(text)
    if (errors.some(error => error.code === 'amount_too_large')) {
      throw new FiatProviderError({ providerId, errorType: 'overLimit' })
    }
    const reason =
      errors.length > 0
        ? errors.map(error => error.message).join(', ')
        : truncateString(text, MAX_ERROR_BODY_LENGTH)
    throw new Error(`Bity: Unable to fetch quote: ${result.status} ${reason}`)
  }
  return asBityQuote(await result.json())
}

const approveBityQuote = async (
  wallet: EdgeCurrencyWallet,
  data: BityBuyOrderRequest | BitySellOrderRequest,
  clientId: string
): Promise<BityApproveQuoteResponse> => {
  const baseUrl = 'https://exchange.api.bity.com'
  const orderUrl = 'https://exchange.api.bity.com/v2/orders'
  const orderReq: RequestInit = {
    method: 'POST',
    headers: {
      Host: 'exchange.api.bity.com',
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'Client-Id': clientId
    },
    credentials: 'include',
    body: JSON.stringify(data)
  }

  const orderRes = await fetch(orderUrl, orderReq)

  if (orderRes.status !== 201) {
    const text = await orderRes.text()
    const [error] = parseBityErrors(text)
    if (error == null) {
      throw makeResponseError(
        'Bity: Unable to open order',
        orderRes.status,
        text
      )
    }
    throw new BityError(error.message, error.code)
  }
  // "location": "https://...bity.com/v2/orders/[orderid]"
  const locationHeader = orderRes.headers.get('Location')

  const locationUrl = baseUrl + locationHeader
  const locationReq: RequestInit = {
    method: 'GET',
    credentials: 'include'
  }
  const locationRes = await fetch(locationUrl, locationReq)

  if (locationRes.status !== 200) {
    const text = await locationRes.text()
    throw makeResponseError(
      `Bity: Unable to confirm order ${locationHeader}`,
      locationRes.status,
      text
    )
  }
  const orderData = await locationRes.json()

  if (orderData.message_to_sign != null) {
    const { body } = orderData.message_to_sign
    const publicAddress = await getPublicAddress(wallet, null)
    const signedMessage = isUtxoWallet(wallet)
      ? await wallet.signMessage(body, { otherParams: { publicAddress } })
      : await wallet.signBytes(utf8.parse(body), {
          otherParams: { publicAddress }
        })
    const signUrl = baseUrl + orderData.message_to_sign.signature_submission_url
    const request = {
      method: 'POST',
      headers: {
        Host: 'exchange.api.bity.com',
        'Content-Type': '*/*'
      },
      body: signedMessage
    }
    const signedTransactionResponse = await fetch(signUrl, request)
    // Bity must accept the signature before anyone pays for the order:
    if (signedTransactionResponse.status !== 204) {
      const text = await signedTransactionResponse.text()
      throw makeResponseError(
        `Bity: Unable to sign order ${orderData.id}`,
        signedTransactionResponse.status,
        text
      )
    }
    try {
      const detailRes = await fetch(`${orderUrl}/${orderData.id}`, {
        method: 'GET',
        credentials: 'include'
      })
      if (detailRes.status !== 200) {
        const text = await detailRes.text()
        throw makeResponseError(
          `Bity: Unable to fetch signed order ${orderData.id}`,
          detailRes.status,
          text
        )
      }
      return asBityApproveQuoteResponse(await detailRes.json())
    } catch (error: unknown) {
      if (orderData.payment_details == null) throw error
      // Bity accepted the signature, so the payment details it gave when the
      // order opened are enough to go on:
      console.warn('Bity signed order fetch error:', error)
    }
  }
  return asBityApproveQuoteResponse(orderData)
}

export const bityProvider: FiatProviderFactory = {
  providerId,
  storeId,
  makeProvider: async (
    params: FiatProviderFactoryParams
  ): Promise<FiatProvider> => {
    const { apiKeys, getTokenId } = params
    const clientId = asBityApiKeys(apiKeys).clientId

    const isCheckDue = makeCheckDue(1000 * 60 * 60) // 1 hour
    const supportedAssets = new ProviderSupportStore(providerId)

    // Bit supports buy and sell directions
    supportedAssets.add.direction('buy')
    supportedAssets.add.direction('sell')

    // Bity supports regions for all directions
    supportedRegionCodes.forEach(region => {
      supportedAssets.add.direction('*').region(region)
    })

    // Add supported payment types
    supportedAssets.add
      .direction('*')
      .region('*')
      .fiat('*')
      .payment(supportedPaymentType)

    const out: FiatProvider = {
      providerId,
      partnerIcon,
      pluginDisplayName,
      getSupportedAssets: async ({
        direction,
        paymentTypes,
        regionCode
      }): Promise<FiatProviderAssetMap> => {
        // Only one payment type is supported for getSupportedAssets query
        const payment = paymentTypes[0]
        // Region code is a combination of country and state/province
        const region =
          regionCode.stateProvinceCode == null
            ? regionCode.countryCode
            : `${regionCode.countryCode}:${regionCode.stateProvinceCode}`

        // Check region support
        if (!supportedAssets.is.direction('*').region(region).supported) {
          throw new FiatProviderError({
            providerId,
            errorType: 'regionRestricted'
          })
        }
        // Check payment type support
        if (
          !supportedAssets.is
            .direction('*')
            .region(region)
            .fiat('*')
            .payment(payment).supported
        ) {
          throw new FiatProviderError({
            providerId,
            errorType: 'paymentUnsupported'
          })
        }

        if (isCheckDue()) {
          const response = await fetch(
            `https://exchange.api.bity.com/v2/currencies`
          ).catch((error: unknown) => {
            console.warn('Bity getSupportedAssets fetch error:', error)
          })
          if (response?.ok !== true) {
            if (response != null) {
              console.warn(
                `Bity getSupportedAssets response error: ${response.status}`
              )
            }
            isCheckDue(true)
            return supportedAssets.getFiatProviderAssetMap({
              direction,
              region,
              payment
            })
          }

          const result = await response.json()
          let bityCurrencies: BityCurrency[] = []
          try {
            bityCurrencies = asBityCurrencyResponse(result).currencies
          } catch (error: unknown) {
            console.warn('Bity getSupportedAssets cleaner error:', error)
            return supportedAssets.getFiatProviderAssetMap({
              direction,
              region,
              payment
            })
          }

          for (const currency of bityCurrencies) {
            if (currency.tags.length === 1 && currency.tags[0] === 'fiat') {
              const fiatCurrencyCode = 'iso:' + currency.code.toUpperCase()
              supportedAssets.add
                .direction('*')
                .region('*')
                .fiat(fiatCurrencyCode)
                .payment('*')
              supportedAssets.addFiatInfo(fiatCurrencyCode, currency)
            } else if (currency.tags.includes('crypto')) {
              // Bity reports cryptos with a set of multiple tags such that there is
              // overlap, such as USDC being 'crypto', 'ethereum', 'erc20'.
              const pluginId =
                currency.tags.includes('erc20') &&
                currency.tags.includes('ethereum')
                  ? 'ethereum'
                  : CURRENCY_PLUGINID_MAP[currency.code]
              if (pluginId == null) continue

              const tokenId = getTokenId(pluginId, currency.code)
              if (tokenId === undefined) continue

              // If token is not in the no-KYC list do not add it
              const list = noKycCurrencyCodes[direction].crypto[pluginId]
              if (!list?.some(t => t.tokenId === tokenId)) {
                continue
              }

              const crypto = `${pluginId}:${tokenId}`
              supportedAssets.add
                .direction('*')
                .region('*')
                .fiat('*')
                .payment('*')
                .crypto(crypto)
              supportedAssets.addCryptoInfo(crypto, currency)
            }
          }
        }

        const assetMap = supportedAssets.getFiatProviderAssetMap({
          direction,
          region,
          payment
        })

        return assetMap
      },
      getQuote: async (
        params: FiatProviderGetQuoteParams
      ): Promise<FiatProviderQuote> => {
        const {
          amountType, // input amount type - fiat | crypto
          direction,
          exchangeAmount,
          fiatCurrencyCode,
          paymentTypes,
          regionCode,
          pluginId,
          tokenId,
          displayCurrencyCode
        } = params
        const isBuy = direction === 'buy'

        if (
          !supportedAssets.is
            .direction(direction)
            .region(regionCode.countryCode).supported
        )
          throw new FiatProviderError({
            providerId,
            errorType: 'regionRestricted',
            displayCurrencyCode
          })
        if (
          !supportedAssets.is
            .direction(direction)
            .region(regionCode.countryCode)
            .fiat('*')
            .payment(supportedPaymentType).supported
        )
          throw new FiatProviderError({
            providerId,
            errorType: 'regionRestricted',
            displayCurrencyCode
          })

        const cryptoOtherInfo = supportedAssets.getCryptoInfo(
          `${pluginId}:${tokenId}`
        )
        const cryptoCurrencyObj = asBityCurrency(cryptoOtherInfo)

        const fiatOtherInfo = supportedAssets.getFiatInfo(fiatCurrencyCode)
        const fiatCurrencyObj = asBityCurrency(fiatOtherInfo)

        if (cryptoCurrencyObj == null || fiatCurrencyObj == null)
          throw new Error('Bity: Could not query supported currencies')
        const cryptoCode = cryptoCurrencyObj.code
        const fiatCode = fiatCurrencyObj.code

        const inputCurrencyCode = isBuy ? fiatCode : cryptoCode
        const outputCurrencyCode = isBuy ? cryptoCode : fiatCode

        const amountPrecision =
          amountType === 'fiat'
            ? fiatCurrencyObj.max_digits_in_decimal_part
            : cryptoCurrencyObj.max_digits_in_decimal_part

        const amount = toFixed(exchangeAmount, amountPrecision)
        const isReverseQuote =
          (isBuy && amountType === 'crypto') ||
          (!isBuy && amountType === 'fiat')
        const quoteRequest: BityQuoteRequest = {
          input: {
            amount: isReverseQuote ? undefined : amount,
            currency: inputCurrencyCode
          },
          output: {
            amount: isReverseQuote ? amount : undefined,
            currency: outputCurrencyCode
          }
        }
        const bityQuote = await fetchBityQuote(quoteRequest)

        const minimumAmount = isReverseQuote
          ? bityQuote.output.minimum_amount
          : bityQuote.input.minimum_amount
        if (minimumAmount != null && lt(amount, minimumAmount)) {
          throw new FiatProviderError({
            // TODO: direction,
            providerId,
            errorType: 'underLimit',
            errorAmount: parseFloat(minimumAmount)
          })
        }

        // Because Bity only supports <=1k transactions w/o KYC and we have no
        // way to KYC a user, add a 1k limit
        if (amountType === 'fiat') {
          if (gt(exchangeAmount, '1000')) {
            throw new FiatProviderError({
              providerId,
              errorType: 'overLimit',
              errorAmount: 1000,
              displayCurrencyCode: removeIsoPrefix(fiatCurrencyCode)
            })
          }
        } else {
          // User entered a crypto amount. Get the crypto amount for 1k fiat
          // so we can compare crypto amounts.
          const kRequest: BityQuoteRequest = {
            input: {
              amount: isBuy ? '1000' : undefined,
              currency: isBuy ? fiatCode : cryptoCode
            },
            output: {
              amount: isBuy ? undefined : '1000',
              currency: isBuy ? cryptoCode : fiatCode
            }
          }

          const kBityQuote = await fetchBityQuote(kRequest)
          if (isBuy) {
            if (lt(kBityQuote.output.amount, exchangeAmount)) {
              throw new FiatProviderError({
                providerId,
                errorType: 'overLimit',
                errorAmount: parseFloat(kBityQuote.output.amount),
                displayCurrencyCode: kBityQuote.output.currency
              })
            }
          } else {
            if (lt(kBityQuote.input.amount, exchangeAmount)) {
              throw new FiatProviderError({
                providerId,
                errorType: 'overLimit',
                errorAmount: parseFloat(kBityQuote.input.amount),
                displayCurrencyCode: kBityQuote.input.currency
              })
            }
          }
        }

        // Check for a max amount limit from the API. This is mostly useless due to the
        // 1k limit above but do it anyway in case the API somehow returns a lower limit.
        //
        // When a quote is requested that is larger than the maximum amount,
        // Bity returns a quote at the maximum value
        const quoteCurrencyCode = removeIsoPrefix(
          amountType === 'fiat' ? fiatCurrencyCode : cryptoCode
        )
        let quoteAmount
        if (isBuy) {
          quoteAmount =
            amountType === 'fiat'
              ? bityQuote.input.amount
              : bityQuote.output.amount
        } else {
          quoteAmount =
            amountType === 'fiat'
              ? bityQuote.output.amount
              : bityQuote.input.amount
        }
        if (lt(quoteAmount, amount)) {
          throw new FiatProviderError({
            providerId,
            errorType: 'overLimit',
            errorAmount: parseFloat(quoteAmount),
            displayCurrencyCode: quoteCurrencyCode
          })
        }

        const paymentQuote: FiatProviderQuote = {
          providerId,
          partnerIcon,
          regionCode,
          paymentTypes,
          pluginDisplayName,
          displayCurrencyCode: params.displayCurrencyCode,
          isEstimate: false,
          fiatCurrencyCode: params.fiatCurrencyCode,
          fiatAmount: isBuy ? bityQuote.input.amount : bityQuote.output.amount,
          cryptoAmount: isBuy
            ? bityQuote.output.amount
            : bityQuote.input.amount,
          direction: params.direction,
          expirationDate: new Date(Date.now() + 50000),
          approveQuote: async (
            approveParams: FiatProviderApproveQuoteParams
          ): Promise<void> => {
            const { coreWallet, showUi } = approveParams
            // Either input or output always require SEPA info, depending on if
            // input or output are of type 'bank_account'.
            // Bity only checks SEPA info format validity.
            // Home address and KYC is only required for sell.

            const cryptoAddress = await getPublicAddress(coreWallet, null)

            /**
             * Opens the order and takes the user through paying for it. The
             * form stays open if Bity refuses the order, so the user can
             * correct it and submit again.
             */
            const runOrder = async (
              openOrder: () => Promise<BityApproveQuoteResponse>
            ): Promise<void> => {
              let approveQuoteRes: BityApproveQuoteResponse
              try {
                approveQuoteRes = await openOrder()
              } catch (e: unknown) {
                // TODO: Post-fiat-plugin-router implementation:
                // Route to the appropriate scene where the user needs to fix
                // their personal info depending on what was wrong with the
                // order, i.e. invalid bank or address info.
                console.warn('Bity order error:', e)
                await showUi.showError(getOrderErrorText(e, isBuy))
                return
              }

              try {
                if (isBuy) {
                  await completeBuyOrder(approveQuoteRes, showUi)
                } else {
                  await completeSellOrder(
                    approveQuoteRes,
                    coreWallet,
                    showUi,
                    fiatCurrencyCode,
                    tokenId
                  )
                }
              } catch (e: unknown) {
                if (e instanceof Error && e.message === SendErrorBackPressed) {
                  // Do nothing
                } else {
                  throw e
                }
              }

              await showUi.exitScene()
            }

            await showUi.sepaForm({
              headerTitle: lstrings.sepa_form_title,
              doneLabel: isBuy
                ? lstrings.submit
                : lstrings.string_next_capitalized,
              onDone: async (sepaInfo: SepaInfo) => {
                if (isBuy) {
                  await runOrder(
                    async () =>
                      await executeBuyOrderFetch(
                        coreWallet,
                        bityQuote,
                        fiatCode,
                        sepaInfo,
                        outputCurrencyCode,
                        cryptoAddress,
                        clientId
                      )
                  )
                  return
                }

                // Sell approval - Needs extra address input step
                await showUi.addressForm({
                  countryCode: regionCode.countryCode,
                  headerTitle: lstrings.home_address_title,
                  onSubmit: async (homeAddress: HomeAddress) => {
                    await runOrder(
                      async () =>
                        await executeSellOrderFetch(
                          coreWallet,
                          bityQuote,
                          inputCurrencyCode,
                          cryptoAddress,
                          outputCurrencyCode,
                          sepaInfo,
                          homeAddress,
                          clientId
                        )
                    )
                  },
                  onClose: () => {}
                })
              },
              onClose: () => {}
            })
          },
          closeQuote: async (): Promise<void> => {}
        }
        return paymentQuote
      },
      otherMethods: null
    }
    return out
  }
}

/**
 * Transition to the send scene pre-populted with the payment address from the
 * previously opened/approved sell order
 */
export const completeSellOrder = async (
  approveQuoteRes: BityApproveQuoteResponse,
  coreWallet: EdgeCurrencyWallet,
  showUi: FiatPluginUi,
  fiatCurrencyCode: string,
  tokenId: EdgeTokenId
): Promise<void> => {
  const {
    input,
    id,
    payment_details: paymentDetails,
    output
  } = asBitySellApproveQuoteResponse(approveQuoteRes)
  const { amount: inputAmount, currency: inputCurrencyCode } = input
  const { amount: fiatAmount } = output

  const { multiplier } = getExchangeDenom(coreWallet.currencyConfig, tokenId)
  const nativeAmount = mul(inputAmount, multiplier)

  if (nativeAmount == null) {
    // Should not happen - input currencies should be valid before
    // getting here.
    throw new Error(
      'Bity: Could not find input denomination: ' + inputCurrencyCode
    )
  }

  const spendInfo: EdgeSpendInfo = {
    tokenId,
    assetAction: {
      assetActionType: 'sell'
    },
    savedAction: {
      actionType: 'fiat',
      orderId: id,
      isEstimate: true,
      fiatPlugin: {
        providerId,
        providerDisplayName,
        supportEmail
      },
      payinAddress: paymentDetails.crypto_address,
      cryptoAsset: {
        pluginId: coreWallet.currencyInfo.pluginId,
        tokenId,
        nativeAmount
      },
      fiatAsset: {
        fiatCurrencyCode,
        fiatAmount
      }
    },
    spendTargets: [
      {
        nativeAmount,
        publicAddress: paymentDetails.crypto_address
      }
    ]
  }
  await showUi.send({ walletId: coreWallet.id, spendInfo, tokenId })
  await showUi.trackConversion('Sell_Success', {
    conversionValues: {
      conversionType: 'sell',
      destFiatCurrencyCode: fiatCurrencyCode,
      destFiatAmount: fiatAmount,
      sourceAmount: new CryptoAmount({
        currencyConfig: coreWallet.currencyConfig,
        tokenId,
        nativeAmount
      }),
      fiatProviderId: providerId,
      orderId: id
    }
  })
}

/**
 * Transition to the transfer scene to display the bank transfer information
 * from the previously opened/approved buy order
 */
const completeBuyOrder = async (
  approveQuoteRes: BityApproveQuoteResponse,
  showUi: FiatPluginUi
): Promise<void> => {
  const {
    input,
    output,
    id,
    payment_details: paymentDetails
  } = asBityBuyApproveQuoteResponse(approveQuoteRes)

  const { iban, swift_bic: swiftBic, recipient, reference } = paymentDetails

  await showUi.sepaTransferInfo({
    headerTitle: lstrings.payment_details,
    promptMessage: sprintf(lstrings.sepa_transfer_prompt_s, id),
    transferInfo: {
      input: {
        amount: input.amount,
        currency: input.currency
      },
      output: {
        amount: output.amount,
        currency: output.currency,
        walletAddress: output.crypto_address
      },
      paymentDetails: {
        id,
        iban,
        swiftBic,
        recipient,
        reference
      }
    },
    onDone: async () => {
      await showUi.exitScene()
    }
  })
}

/**
 * Physically opens the sell order, resulting in payment information detailing
 * where to send crypto (payment address) in order to complete the order.
 */
const executeSellOrderFetch = async (
  coreWallet: EdgeCurrencyWallet,
  bityQuote: BityQuote,
  inputCurrencyCode: string,
  cryptoAddress: string,
  outputCurrencyCode: string,
  sepaInfo: { name: string; iban: string; swift: string },
  homeAddress: {
    address: string
    address2: string | undefined
    city: string
    country: string
    state: string
    postalCode: string
  },
  clientId: string
): Promise<BityApproveQuoteResponse> => {
  return await approveBityQuote(
    coreWallet,
    {
      client_value: 0,
      input: {
        amount: bityQuote.input.amount,
        currency: inputCurrencyCode,
        type: 'crypto_address',
        crypto_address: cryptoAddress
      },
      output: {
        currency: outputCurrencyCode,
        type: 'bank_account',
        iban: sepaInfo.iban,
        bic_swift: sepaInfo.swift,
        owner: {
          name: sepaInfo.name,
          street_name: homeAddress.address,
          building_number: homeAddress.address2 ?? '',
          town_name: homeAddress.city,
          country: homeAddress.country,
          country_subdivision: homeAddress.state,
          post_code: homeAddress.postalCode
        }
      },
      partner_fee: { factor: partnerFee }
    },
    clientId
  )
}

/**
 * Physically opens the buy order, resulting in payment information detailing
 * where to send fiat (bank details) in order to complete the order.
 */
const executeBuyOrderFetch = async (
  coreWallet: EdgeCurrencyWallet,
  bityQuote: BityQuote,
  fiatCode: string,
  sepaInfo: { name: string; iban: string; swift: string },
  outputCurrencyCode: string,
  cryptoAddress: string,
  clientId: string
): Promise<BityApproveQuoteResponse> => {
  return await approveBityQuote(
    coreWallet,
    {
      client_value: 0,
      input: {
        amount: bityQuote.input.amount,
        currency: fiatCode,
        type: 'bank_account',
        iban: sepaInfo.iban,
        bic_swift: sepaInfo.swift
      },
      output: {
        currency: outputCurrencyCode,
        type: 'crypto_address',
        crypto_address: cryptoAddress
      },
      partner_fee: { factor: partnerFee }
    },
    clientId
  )
}

function isUtxoWallet(wallet: EdgeCurrencyWallet): boolean {
  return [
    'wallet:badcoin',
    'wallet:bitcoin',
    'wallet:bitcoincash',
    'wallet:bitcoincashtestnet',
    'wallet:bitcoingold',
    'wallet:bitcoingoldtestnet',
    'wallet:bitcoinsv',
    'wallet:bitcointestnet',
    'wallet:bitcointestnet4',
    'wallet:dash',
    'wallet:digibyte',
    'wallet:dogecoin',
    'wallet:eboost',
    'wallet:feathercoin',
    'wallet:groestlcoin',
    'wallet:litecoin',
    'wallet:qtum',
    'wallet:ravencoin',
    'wallet:smartcash',
    'wallet:ufo',
    'wallet:vertcoin',
    'wallet:zcoin'
  ].includes(wallet.currencyInfo.walletType)
}
