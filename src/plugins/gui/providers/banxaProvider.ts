// import { div, gt, lt, mul, toFixed } from 'biggystring'
import { gt, lt, mul } from 'biggystring'
import {
  asArray,
  asEither,
  asMaybe,
  asNumber,
  asObject,
  asString,
  asValue
} from 'cleaners'
import type { EdgeTokenId } from 'edge-core-js'
import URL from 'url-parse'

import type { SendScene2Params } from '../../../components/scenes/SendScene2'
import { lstrings } from '../../../locales/strings'
import { getExchangeDenom } from '../../../selectors/DenominationSelectors'
import type { FiatProviderLink } from '../../../types/DeepLinkTypes'
import type { StringMap } from '../../../types/types'
import { attestedJsonHeaders } from '../../../util/attestation'
import { CryptoAmount } from '../../../util/CryptoAmount'
import { getLoginSession, makeLoginCache } from '../../../util/loginSession'
import { fetchInfo } from '../../../util/network'
import { removeIsoPrefix } from '../../../util/utils'
import { SendErrorBackPressed, SendErrorNoTransaction } from '../fiatPlugin'
import type { FiatDirection, FiatPaymentType } from '../fiatPluginTypes'
import {
  type FiatProvider,
  type FiatProviderApproveQuoteParams,
  type FiatProviderAssetMap,
  FiatProviderError,
  type FiatProviderExactRegions,
  type FiatProviderFactory,
  type FiatProviderFactoryParams,
  type FiatProviderGetQuoteParams,
  type FiatProviderGetTokenId,
  type FiatProviderQuote
} from '../fiatProviderTypes'
import { addTokenToArray } from '../util/providerUtils'
import {
  type BoundBanxaOrder,
  describeError,
  handleBanxaBuyReturn,
  makeBanxaSellFlow,
  placeBoundBanxaOrder,
  readOlderBanxaReply
} from './banxaOrders'
import {
  addExactRegion,
  ignoreWhileRunning,
  isDailyCheckDue,
  isReturnUrl,
  makeFailureTracker,
  NOT_SUCCESS_TOAST_HIDE_MS,
  RETURN_URL_CANCEL,
  RETURN_URL_FAIL,
  RETURN_URL_SUCCESS,
  validateExactRegion
} from './common'
const providerId = 'banxa'
const storeId = 'banxa'
const partnerIcon = 'banxa.png'
const pluginDisplayName = 'Banxa'

const TESTNET_ADDRESS = 'bc1qv752cnr3rcht3yyfq2nn6nv7zwczqjmcm80y6w'

type AllowedPaymentTypes = Record<
  FiatDirection,
  Partial<Record<FiatPaymentType, boolean>>
>

const allowedPaymentTypes: AllowedPaymentTypes = {
  buy: {
    applepay: true,
    credit: true,
    googlepay: true,
    ideal: true,
    interac: true,
    iobank: true,
    payid: true,
    sepa: false, // Leave this to Bity for now
    turkishbank: true
  },
  sell: {
    ach: true,
    directtobank: true,
    fasterpayments: true,
    interac: true,
    iobank: true,
    payid: true,
    sepa: false, // Leave this to Bity for now
    turkishbank: true
  }
}

const asBanxaApiKeys = asObject({
  apiKey: asString,
  hmacUser: asString,
  partnerUrl: asString
})

const asBanxaCryptoCoin = asObject({
  coin_code: asString,
  blockchains: asArray(
    asObject({
      code: asString
    })
  )
})

const asBanxaCryptoCoins = asObject({
  data: asObject({
    coins: asArray(asBanxaCryptoCoin)
  })
})

const asBanxaFiat = asObject({
  fiat_code: asString
})

const asBanxaFiats = asObject({
  data: asObject({
    fiats: asArray(asBanxaFiat)
  })
})

const asBanxaTxLimit = asObject({
  fiat_code: asString,
  min: asString,
  max: asString
})

const asBanxaPaymentType = asValue(
  'BRDGACHSELL',
  'CLEARJCNSELLFP',
  'CLEARJCNSELLSEPA',
  'CLEARJUNCTION',
  'CLEARJUNCTIONFP',
  'DCINTERAC',
  'DCINTERACSELL',
  'DIRECTCREDIT',
  'DLOCALPIX',
  'DLOCALZAIO',
  'IDEAL',
  'MANUALPAYMENT',
  'MONOOVAPAYID',
  'PRIMERAP',
  'PRIMERCC',
  'PRIMERGP',
  'WORLDPAYGOOGLE',
  'ZHACHSELL'
)

const asBanxaStatus = asValue('ACTIVE', 'INACTIVE')

const asBanxaPaymentMethod = asObject({
  id: asNumber,
  paymentType: asMaybe(asBanxaPaymentType),
  name: asString,
  status: asBanxaStatus,
  type: asString,
  supported_fiat: asArray(asString),
  supported_coin: asArray(asString),
  transaction_limits: asArray(asBanxaTxLimit)
})

const asBanxaPricesResponse = asObject({
  data: asObject({
    spot_price: asString,
    prices: asArray(
      asObject({
        payment_method_id: asNumber,
        type: asString,
        spot_price_fee: asString,
        spot_price_including_fee: asString,
        coin_amount: asString,
        coin_code: asString,
        fiat_amount: asString,
        fiat_code: asString,
        fee_amount: asString,
        network_fee: asString
      })
    )
  })
})

const asBanxaQuote = asObject({
  id: asString,
  // account_id: asString,
  // account_reference: asString,
  // order_type: asString,
  // fiat_code: asString,
  // fiat_amount: asNumber,
  // coin_code: asString,
  // coin_amount: asNumber,
  // wallet_address: asString,
  // blockchain: asObject({ code: asString }),
  // created_at: asString,
  checkout_url: asString
})

const asBanxaError = asObject({
  errors: asObject({
    // code: asNumber,
    // status: asNumber,
    title: asString
  })
})

const asBanxaQuoteResponse = asEither(
  asObject({
    data: asObject({
      order: asBanxaQuote
    })
  }),
  asBanxaError
)

const asBanxaOrderStatus = asValue(
  'pendingPayment',
  'waitingPayment',
  'paymentReceived',
  'inProgress',
  'coinTransferred',
  'cancelled',
  'declined',
  'expired',
  'complete',
  'refunded'
)

const asBanxaOrderResponse = asObject({
  data: asObject({
    order: asObject({
      id: asString, // "b445de966b55fa23c79aaeeb0f75577d",
      // account_id: asString, // "9fa7a88710e2265c532e87aade064a9e",
      // account_reference: asString, // "0f060f09-0009-4800-800a-05030b0f0207",
      // order_type: asString, // "CRYPTO-SELL",
      // payment_type: asString, // null,
      // ref: asMaybe(asNumber), // null,
      // fiat_code: asString, // "AUD",
      // fiat_amount: asNumber, // 500,
      // coin_code: asString, // "BTC",
      coin_amount: asNumber, // 0,
      wallet_address: asMaybe(asString), // null,
      wallet_address_tag: asMaybe(asString), // null,
      // fee: asMaybe(asNumber), // null,
      // fee_tax: asMaybe(asNumber), // null,
      // payment_fee: asMaybe(asNumber), // null,
      // payment_fee_tax: asMaybe(asNumber), // null,
      // commission: asMaybe(asNumber), // null,
      // tx_hash: asString, // null,
      // tx_confirms: asMaybe(asNumber), // null,
      // created_date: asString, // "20-Sep-2023",
      // created_at: asString, // "20-Sep-2023 23:01:19",
      status: asBanxaOrderStatus // "pendingPayment",
      // completed_at: asString, // null,
      // merchant_fee: asMaybe(asNumber), // null,
      // merchant_commission: asMaybe(asNumber), // null,
      // meta_data: asString, // null,
      // blockchain: asObject({
      //   id: asNumber, // 1,
      //   code: asString, // "BTC",
      //   description: asString // "Bitcoin"
      // })
      // network_fee: asMaybe(asNumber) // null
    })
  })
})

const asBanxaPaymentMethods = asObject({
  data: asObject({
    payment_methods: asArray(asBanxaPaymentMethod)
  })
})

const asBanxaCountry = asObject({
  country_code: asString
  // country_name: asString
})

const asBanxaCountries = asObject({
  data: asObject({
    countries: asArray(asBanxaCountry)
  })
})

const asBanxaState = asObject({
  state_code: asString
  // state_name: asString
})

const asBanxaStates = asObject({
  data: asObject({
    states: asArray(asBanxaState)
  })
})

interface BanxaPaymentIdLimit {
  id: number
  paymentType: BanxaPaymentType
  type: FiatPaymentType
  min: string
  max: string
}
type BanxaPaymentMap = Record<
  string,
  Record<string, Record<number, BanxaPaymentIdLimit>>
>

interface BanxaProviderConfig {
  allowedCountryCodes: FiatProviderExactRegions
  allowedCurrencyCodes: Record<FiatDirection, FiatProviderAssetMap>
  banxaPaymentsMap: Record<FiatDirection, BanxaPaymentMap>
  lastChecked: number
}

type BanxaTxLimit = ReturnType<typeof asBanxaTxLimit>
type BanxaCryptoCoin = ReturnType<typeof asBanxaCryptoCoin>
type BanxaPaymentType = ReturnType<typeof asBanxaPaymentType>
type BanxaPaymentMethods = ReturnType<typeof asBanxaPaymentMethods>

// https://support.banxa.com/en/support/solutions/articles/44002459218-supported-cryptocurrencies-and-blockchains
// This maps the Banxa blockchain codes to Edge pluginIds
const CURRENCY_PLUGINID_MAP: StringMap = {
  'AVAX-C': 'avalanche',
  BCH: 'bitcoincash',
  BNB: 'binancechain',
  BSC: 'binancesmartchain',
  BTC: 'bitcoin',
  CELO: 'celo',
  DASH: 'dash',
  DGB: 'digibyte',
  DOGE: 'dogecoin',
  DOT: 'polkadot',
  EOS: 'eos',
  ETC: 'ethereumclassic',
  ETH: 'ethereum',
  FIL: 'filecoin',
  HBAR: 'hedera',
  LTC: 'litecoin',
  MATIC: 'polygon',
  QTUM: 'qtum',
  RVN: 'ravencoin',
  SOL: 'solana',
  SUI: 'sui',
  TON: 'ton',
  XLM: 'stellar',
  XRP: 'ripple',
  XTZ: 'tezos'
}

const COIN_TO_CURRENCY_CODE_MAP: StringMap = { BTC: 'BTC' }

const TESTNET_PLUGINID_MAP: StringMap = {
  ...CURRENCY_PLUGINID_MAP,
  BTC: 'bitcointestnet'
}
const TESTNET_CURRENCY_CODE_MAP: StringMap = { BTC: 'TESTBTC' }

const asInfoCreateHmacResponse = asObject({ signature: asString })

/** What Banxa supports, by its API URL. */
const getProviderConfig = makeLoginCache(
  (): BanxaProviderConfig => ({
    allowedCountryCodes: {},
    allowedCurrencyCodes: {
      buy: { providerId, fiat: {}, crypto: {} },
      sell: { providerId, fiat: {}, crypto: {} }
    },
    banxaPaymentsMap: { buy: {}, sell: {} },
    lastChecked: 0
  })
)

export const banxaProvider: FiatProviderFactory = {
  providerId,
  storeId,
  makeProvider: async (
    params: FiatProviderFactoryParams
  ): Promise<FiatProvider> => {
    const {
      apiKeys,
      getTokenId,
      io: { makeUuid, store }
    } = params
    const { apiKey, hmacUser, partnerUrl: url } = asBanxaApiKeys(apiKeys)
    const testnet = url.includes('sandbox')
    const pluginIds = testnet ? TESTNET_PLUGINID_MAP : CURRENCY_PLUGINID_MAP
    const currencyCodes = testnet
      ? TESTNET_CURRENCY_CODE_MAP
      : COIN_TO_CURRENCY_CODE_MAP
    const providerConfig = getProviderConfig(url)
    const { allowedCountryCodes, allowedCurrencyCodes, banxaPaymentsMap } =
      providerConfig

    let banxaUsername = await store.getItem('username').catch(() => {})
    if (banxaUsername == null || banxaUsername === '') {
      banxaUsername = await makeUuid()
      await store.setItem('username', banxaUsername)
    }
    const customerId = banxaUsername

    const out: FiatProvider = {
      providerId,
      partnerIcon,
      pluginDisplayName,
      getSupportedAssets: async ({
        direction,
        paymentTypes,
        regionCode
      }): Promise<FiatProviderAssetMap> => {
        // Return nothing if paymentTypes are not supported by this provider
        if (
          !paymentTypes.some(
            paymentType => allowedPaymentTypes[direction][paymentType] === true
          )
        )
          throw new FiatProviderError({
            providerId,
            errorType: 'paymentUnsupported'
          })

        const paymentsMap = banxaPaymentsMap[direction]

        // XXX Hack. Banxa doesn't return any payment methods for sell unless the source asset is
        // specified. BTC is most supported so we add that for the query of sell payment methods
        let paymentMethodsPath
        if (direction === 'buy') {
          paymentMethodsPath = 'api/payment-methods'
        } else {
          paymentMethodsPath = 'api/payment-methods?source=BTC'
        }

        if (isDailyCheckDue(providerConfig.lastChecked)) {
          const promises = [
            banxaFetch({
              method: 'GET',
              url,
              hmacUser,
              path: 'api/countries',
              apiKey
            }).then(response => {
              const countries = asBanxaCountries(response)
              for (const { country_code: countryCode } of countries.data
                .countries) {
                if (countryCode !== 'US') {
                  addExactRegion(allowedCountryCodes, countryCode)
                }
              }
            }),

            banxaFetch({
              method: 'GET',
              url,
              hmacUser,
              path: 'api/countries/us/states',
              apiKey
            }).then(response => {
              const states = asBanxaStates(response)
              for (const { state_code: stateCode } of states.data.states) {
                addExactRegion(allowedCountryCodes, 'US', stateCode)
              }
            }),

            banxaFetch({
              method: 'GET',
              url,
              hmacUser,
              path: `api/coins/sell`,
              apiKey
            }).then(response => {
              const cryptoCurrencies = asBanxaCryptoCoins(response)
              for (const coin of cryptoCurrencies.data.coins) {
                for (const chain of coin.blockchains) {
                  const currencyPluginId = pluginIds[chain.code]
                  if (currencyPluginId != null) {
                    const edgeCurrencyCode =
                      currencyCodes[coin.coin_code] ?? coin.coin_code
                    addToAllowedCurrencies(
                      allowedCurrencyCodes,
                      getTokenId,
                      currencyPluginId,
                      'sell',
                      edgeCurrencyCode,
                      coin
                    )
                  }
                }
              }
            }),

            banxaFetch({
              method: 'GET',
              url,
              hmacUser,
              path: `api/fiats/sell`,
              apiKey
            }).then(response => {
              const fiatCurrencies = asBanxaFiats(response)
              for (const fiat of fiatCurrencies.data.fiats) {
                allowedCurrencyCodes.sell.fiat['iso:' + fiat.fiat_code] = true
              }
            }),

            banxaFetch({
              method: 'GET',
              url,
              hmacUser,
              path: `api/coins/buy`,
              apiKey
            }).then(response => {
              const cryptoCurrencies = asBanxaCryptoCoins(response)
              for (const coin of cryptoCurrencies.data.coins) {
                for (const chain of coin.blockchains) {
                  const currencyPluginId = pluginIds[chain.code]
                  if (currencyPluginId != null) {
                    const edgeCurrencyCode =
                      currencyCodes[coin.coin_code] ?? coin.coin_code
                    addToAllowedCurrencies(
                      allowedCurrencyCodes,
                      getTokenId,
                      currencyPluginId,
                      'buy',
                      edgeCurrencyCode,
                      coin
                    )
                  }
                }
              }
            }),

            banxaFetch({
              method: 'GET',
              url,
              hmacUser,
              path: `api/fiats/buy`,
              apiKey
            }).then(response => {
              const fiatCurrencies = asBanxaFiats(response)
              for (const fiat of fiatCurrencies.data.fiats) {
                allowedCurrencyCodes.buy.fiat['iso:' + fiat.fiat_code] = true
              }
            }),

            banxaFetch({
              method: 'GET',
              url,
              hmacUser,
              path: paymentMethodsPath,
              apiKey
            }).then(response => {
              const banxaPayments = asBanxaPaymentMethods(response)
              buildPaymentsMap(banxaPayments, paymentsMap)
            })
          ]
          await Promise.all(promises)
          providerConfig.lastChecked = Date.now()
        }

        validateExactRegion(providerId, regionCode, allowedCountryCodes)
        return allowedCurrencyCodes[direction]
      },
      getQuote: async (
        params: FiatProviderGetQuoteParams
      ): Promise<FiatProviderQuote> => {
        const {
          pluginId,
          regionCode,
          exchangeAmount,
          amountType,
          paymentTypes,
          fiatCurrencyCode,
          direction,
          tokenId
        } = params
        validateExactRegion(providerId, regionCode, allowedCountryCodes)

        if (
          !paymentTypes.some(
            paymentType => allowedPaymentTypes[direction][paymentType] === true
          )
        )
          throw new FiatProviderError({
            providerId,
            errorType: 'paymentUnsupported'
          })

        // Check if the region, payment type, and fiat/crypto codes are supported
        const fiatCode = removeIsoPrefix(fiatCurrencyCode)

        let banxaCrypto
        try {
          banxaCrypto = edgeToBanxaCrypto(
            pluginIds,
            allowedCurrencyCodes,
            pluginId,
            direction,
            tokenId
          )
        } catch (e: any) {
          throw new FiatProviderError({
            providerId,
            errorType: 'assetUnsupported'
          })
        }

        const { banxaChain, banxaCoin } = banxaCrypto

        // TODO: Support returning multiple quotes for each payment type. Right now return quote for just
        // the first matchine payment type. Only need to return multiple quotes if the quote amounts are different per
        // payment type
        let paymentObj: BanxaPaymentIdLimit | undefined
        let paymentType: FiatPaymentType | undefined
        let hasFetched = false
        while (true) {
          for (const pt of paymentTypes) {
            paymentObj = getPaymentIdLimit(
              banxaPaymentsMap,
              direction,
              fiatCode,
              banxaCoin,
              pt
            )
            if (paymentObj != null) {
              paymentType = pt
              break
            }
          }

          // Success
          if (paymentObj != null && paymentType != null) {
            break
          }

          // If the user is buying, all the payment methods were already queried at getSupportedAssets
          if (direction === 'buy' || hasFetched) {
            throw new FiatProviderError({
              providerId,
              errorType: 'paymentUnsupported'
            })
          } else {
            // Fetch the payment methods for this specific source crypto asset
            const pmResponse = await banxaFetch({
              method: 'GET',
              url,
              hmacUser,
              path: `api/payment-methods?source=${banxaCoin}`,
              apiKey
            })
            const banxaPayments = asBanxaPaymentMethods(pmResponse)
            buildPaymentsMap(banxaPayments, banxaPaymentsMap.sell)
            hasFetched = true
          }
        }

        const checkMinMax = (
          amount: string,
          paymentIdLimit: BanxaPaymentIdLimit,
          displayCurrencyCode?: string
        ): void => {
          if (gt(amount, paymentIdLimit.max)) {
            throw new FiatProviderError({
              providerId,
              errorType: 'overLimit',
              errorAmount: parseFloat(paymentIdLimit.max),
              displayCurrencyCode
            })
          } else if (lt(amount, paymentIdLimit.min)) {
            throw new FiatProviderError({
              providerId,
              errorType: 'underLimit',
              errorAmount: parseFloat(paymentIdLimit.min),
              displayCurrencyCode
            })
          }
        }

        const queryParams: any = {
          account_reference: banxaUsername,
          payment_method_id: paymentObj.id
        }

        if (direction === 'buy') {
          queryParams.source = fiatCode
          queryParams.target = banxaCoin
          if (amountType === 'fiat') {
            queryParams.source_amount = exchangeAmount
            checkMinMax(exchangeAmount, paymentObj, fiatCode)
          } else {
            queryParams.target_amount = exchangeAmount
          }
        } else {
          queryParams.source = banxaCoin
          queryParams.target = fiatCode
          if (amountType === 'fiat') {
            queryParams.target_amount = exchangeAmount
            checkMinMax(exchangeAmount, paymentObj, fiatCode)
          } else {
            queryParams.source_amount = exchangeAmount
          }
        }

        const response = await banxaFetch({
          method: 'GET',
          url,
          hmacUser,
          path: 'api/prices',
          apiKey,
          queryParams
        })
        const banxaPrices = asBanxaPricesResponse(response)
        const priceQuote = banxaPrices.data.prices[0]

        checkMinMax(priceQuote.fiat_amount, paymentObj, fiatCode)
        const chosenPaymentTypes: FiatPaymentType[] = []
        chosenPaymentTypes.push(paymentType)

        const paymentQuote: FiatProviderQuote = {
          providerId,
          regionCode,
          direction,
          paymentTypes: chosenPaymentTypes,
          partnerIcon,
          pluginDisplayName,
          displayCurrencyCode: params.displayCurrencyCode,
          isEstimate: false,
          fiatCurrencyCode: params.fiatCurrencyCode,
          fiatAmount: priceQuote.fiat_amount,
          cryptoAmount: priceQuote.coin_amount,
          expirationDate: new Date(Date.now() + 50000),
          // A second tap must not create a second order:
          approveQuote: ignoreWhileRunning(
            async (
              approveParams: FiatProviderApproveQuoteParams
            ): Promise<void> => {
              const { showUi, coreWallet } = approveParams
              const session = getLoginSession()
              const success = await showUi.requestPermission(
                ['camera'],
                pluginDisplayName,
                true
              )
              if (!success) {
                await showUi.showToast(
                  lstrings.fiat_plugin_cannot_continue_camera_permission
                )
                return
              }
              const addresses = await coreWallet.getAddresses({ tokenId: null })
              const [defaultAddress] = addresses
              if (defaultAddress == null)
                throw new Error('Banxa missing receive address')
              const segwitAddress = addresses.find(
                row => row.addressType === 'segwitAddress'
              )
              const receivePublicAddress =
                segwitAddress?.publicAddress ?? defaultAddress.publicAddress

              const bodyParams: any = {
                payment_method_id: paymentObj?.id ?? '',
                account_reference: banxaUsername,
                source: queryParams.source,
                target: queryParams.target,
                blockchain: banxaChain,
                return_url_on_success:
                  direction === 'buy'
                    ? `https://deep.edge.app/fiatprovider/buy/banxa?status=success`
                    : RETURN_URL_SUCCESS,
                return_url_on_cancelled:
                  direction === 'buy'
                    ? `https://deep.edge.app/fiatprovider/buy/banxa?status=cancelled`
                    : RETURN_URL_CANCEL,
                return_url_on_failure:
                  direction === 'buy'
                    ? `https://deep.edge.app/fiatprovider/buy/banxa?status=failure`
                    : RETURN_URL_FAIL
              }
              if (direction === 'buy') {
                if (testnet && banxaChain === 'BTC') {
                  bodyParams.wallet_address = TESTNET_ADDRESS
                } else {
                  bodyParams.wallet_address = receivePublicAddress
                }
              } else {
                if (testnet && banxaChain === 'BTC') {
                  bodyParams.refund_address = TESTNET_ADDRESS
                } else {
                  bodyParams.refund_address = receivePublicAddress
                }
              }

              if (queryParams.source_amount != null) {
                bodyParams.source_amount = queryParams.source_amount
              } else {
                bodyParams.target_amount = queryParams.target_amount
              }

              const walletAddress: string =
                bodyParams.wallet_address ?? bodyParams.refund_address
              const createOrder = async (): Promise<
                | { boundOrder: BoundBanxaOrder }
                | { boundOrder?: undefined; response: unknown }
              > => {
                const boundOrder = await placeBoundBanxaOrder({
                  hmacUser,
                  direction,
                  testnet,
                  banxaCoin,
                  banxaChain,
                  fiatCode,
                  sourceAmount: bodyParams.source_amount,
                  targetAmount: bodyParams.target_amount,
                  paymentType: paymentObj?.paymentType,
                  customerId,
                  buyRedirectUrl:
                    'https://deep.edge.app/fiatprovider/buy/banxa',
                  walletAddress,
                  wallet: coreWallet,
                  tokenId
                })
                if (boundOrder != null) return { boundOrder }

                // The info server does not offer bound orders:
                const response = await banxaFetch({
                  method: 'POST',
                  url,
                  hmacUser,
                  path: 'api/orders',
                  apiKey,
                  bodyParams
                })
                return { response }
              }
              const created = await showUi.showToastSpinner(
                lstrings.fiat_plugin_finalizing_quote,
                createOrder()
              )
              // The customer logged out while Banxa answered:
              if (getLoginSession() !== session) return

              if (created.boundOrder != null) {
                const {
                  checkoutUrl,
                  confirmOrder,
                  lookUpOrder,
                  makeCryptoAmount,
                  orderId
                } = created.boundOrder

                if (direction === 'buy') {
                  // The link handler stays registered after its first link:
                  let returned = false
                  await showUi.openExternalWebView({
                    providerId,
                    url: checkoutUrl,
                    deeplinkHandler: async link => {
                      if (link.direction !== 'buy' || returned) return
                      returned = true
                      await handleBanxaBuyReturn({
                        lookUpOrder,
                        quotedCryptoAmount: priceQuote.coin_amount,
                        onSuccess: async cryptoAmount => {
                          await showUi.trackConversion('Buy_Success', {
                            conversionValues: {
                              conversionType: 'buy',
                              sourceFiatCurrencyCode: fiatCurrencyCode,
                              sourceFiatAmount: priceQuote.fiat_amount,
                              destAmount: makeCryptoAmount(cryptoAmount),
                              fiatProviderId: providerId,
                              orderId
                            }
                          })
                        },
                        showToast: showUi.showToast,
                        exitScene: showUi.exitScene
                      })
                    }
                  })
                  return
                }

                await showUi.openWebView(
                  makeBanxaSellFlow({
                    checkoutUrl,
                    orderId,
                    wallet: coreWallet,
                    tokenId,
                    lookUpOrder,
                    confirmOrder,
                    send: showUi.send,
                    onSent: async cryptoAmount => {
                      await showUi.trackConversion('Sell_Success', {
                        conversionValues: {
                          conversionType: 'sell',
                          destFiatCurrencyCode: fiatCurrencyCode,
                          destFiatAmount: priceQuote.fiat_amount,
                          sourceAmount: makeCryptoAmount(cryptoAmount),
                          fiatProviderId: providerId,
                          orderId
                        }
                      })
                    },
                    showToast: showUi.showToast,
                    showError: showUi.showError,
                    exitScene: showUi.exitScene
                  })
                )
                return
              }

              const banxaQuote = asBanxaQuoteResponse(created.response)

              if ('errors' in banxaQuote) {
                throw new Error(banxaQuote.errors.title)
              }

              let interval: ReturnType<typeof setInterval> | undefined
              let insideInterval = false
              let closed = false
              const pollFailures = makeFailureTracker({
                name: 'Older Banxa order poll',
                describe: describeError,
                show: showUi.showError
              })
              const stopPolling = (): void => {
                closed = true
                pollFailures.finish()
                clearInterval(interval)
              }

              if (direction === 'buy') {
                // The link handler stays registered after its first link:
                let returned = false
                const handleBuyDeeplinkAsync = async (
                  link: FiatProviderLink
                ): Promise<void> => {
                  if (link.direction !== 'buy' || returned) return
                  returned = true

                  const orderResponse = await banxaFetch({
                    method: 'GET',
                    url,
                    hmacUser,
                    path: `api/orders/${banxaQuote.data.order.id}`,
                    apiKey
                  })
                  const order = asBanxaOrderResponse(orderResponse)
                  // Banxa will incorrectly add their query string parameters
                  // to the url with a simple concatenation of '?orderId=...',
                  // and this will break our query string.
                  const status = link.query.status?.replace('?', '')

                  switch (status) {
                    case 'success': {
                      await showUi.trackConversion('Buy_Success', {
                        conversionValues: {
                          conversionType: 'buy',
                          sourceFiatCurrencyCode: fiatCurrencyCode,
                          sourceFiatAmount: priceQuote.fiat_amount,
                          destAmount: new CryptoAmount({
                            currencyConfig: coreWallet.currencyConfig,
                            tokenId,
                            exchangeAmount: order.data.order.coin_amount
                          }),
                          fiatProviderId: providerId,
                          orderId: banxaQuote.data.order.id
                        }
                      })
                      await showUi.exitScene()
                      break
                    }
                    case 'cancelled': {
                      await showUi.showToast(
                        lstrings.fiat_plugin_buy_cancelled,
                        NOT_SUCCESS_TOAST_HIDE_MS
                      )
                      await showUi.exitScene()
                      break
                    }
                    case 'failure': {
                      await showUi.showToast(
                        lstrings.fiat_plugin_buy_failed_try_again,
                        NOT_SUCCESS_TOAST_HIDE_MS
                      )
                      await showUi.exitScene()
                      break
                    }
                    default: {
                      await showUi.showToast(
                        lstrings.fiat_plugin_buy_unknown_status,
                        NOT_SUCCESS_TOAST_HIDE_MS
                      )
                      await showUi.exitScene()
                    }
                  }
                }
                await showUi.openExternalWebView({
                  providerId,
                  url: banxaQuote.data.order.checkout_url,
                  deeplinkHandler: handleBuyDeeplinkAsync
                })
              } else {
                const { checkout_url: checkoutUrl, id } = banxaQuote.data.order
                const banxaUrl = new URL(checkoutUrl)
                const { origin: banxaOrigin } = banxaUrl
                const handleUrlChangeAsync = async (
                  changeUrl: string
                ): Promise<void> => {
                  if (isReturnUrl(changeUrl, 'success')) {
                    stopPolling()
                    await showUi.exitScene()
                  } else if (isReturnUrl(changeUrl, 'cancel')) {
                    stopPolling()
                    await showUi.showToast(
                      lstrings.fiat_plugin_sell_cancelled,
                      NOT_SUCCESS_TOAST_HIDE_MS
                    )
                    await showUi.exitScene()
                  } else if (isReturnUrl(changeUrl, 'fail')) {
                    stopPolling()
                    await showUi.showToast(
                      lstrings.fiat_plugin_sell_failed_try_again,
                      NOT_SUCCESS_TOAST_HIDE_MS
                    )
                    await showUi.exitScene()
                  } else if (changeUrl.startsWith(`${banxaOrigin}/status/`)) {
                    interval ??= setInterval(() => {
                      ;(async () => {
                        if (insideInterval || closed) return
                        insideInterval = true
                        try {
                          const orderResponse = await banxaFetch({
                            method: 'GET',
                            url,
                            hmacUser,
                            path: `api/orders/${id}`,
                            apiKey
                          })
                          if (closed) return
                          const order = asBanxaOrderResponse(orderResponse)
                          pollFailures.finish()
                          const {
                            coin_amount: coinAmount,
                            status,
                            wallet_address: publicAddress
                          } = order.data.order
                          const { multiplier } = getExchangeDenom(
                            coreWallet.currencyConfig,
                            tokenId
                          )
                          const nativeAmount = mul(
                            coinAmount.toString(),
                            multiplier
                          )
                          if (status === 'waitingPayment') {
                            // Launch the SendScene to make payment
                            const sendParams: SendScene2Params = {
                              walletId: coreWallet.id,
                              tokenId,
                              spendInfo: {
                                tokenId,
                                spendTargets: [
                                  {
                                    nativeAmount,
                                    publicAddress
                                  }
                                ]
                              },
                              lockTilesMap: {
                                address: true,
                                amount: true,
                                wallet: true
                              },
                              hiddenFeaturesMap: {
                                address: true
                              }
                            }
                            const edgeTx = await showUi.send(sendParams)

                            // At this point we'll call it success
                            stopPolling()

                            await showUi.trackConversion('Sell_Success', {
                              conversionValues: {
                                conversionType: 'sell',
                                destFiatCurrencyCode: fiatCurrencyCode,
                                destFiatAmount: priceQuote.fiat_amount,
                                sourceAmount: new CryptoAmount({
                                  currencyConfig: coreWallet.currencyConfig,
                                  tokenId,
                                  exchangeAmount: coinAmount
                                }),
                                fiatProviderId: providerId,
                                orderId: id
                              }
                            })

                            // Below is an optional step
                            const { txid } = edgeTx
                            // Post the txid back to Banxa
                            const bodyParams = {
                              tx_hash: txid,
                              source_address:
                                segwitAddress?.publicAddress ??
                                defaultAddress.publicAddress,
                              destination_address: publicAddress
                            }
                            await banxaFetch({
                              method: 'POST',
                              url,
                              hmacUser,
                              path: `api/orders/${id}/confirm`,
                              apiKey,
                              bodyParams
                            }).catch((e: unknown) => {
                              console.warn(
                                `Failed to confirm Banxa order ${id} with transaction ${txid}: ${describeError(
                                  e
                                )}`
                              )
                            })
                          }
                        } catch (e: unknown) {
                          if (
                            e instanceof Error &&
                            e.message === SendErrorBackPressed
                          ) {
                            await showUi.exitScene()
                          } else if (
                            e instanceof Error &&
                            e.message === SendErrorNoTransaction
                          ) {
                            await showUi.exitScene()
                            await showUi.showToast(
                              lstrings.fiat_plugin_sell_failed_to_send_try_again
                            )
                          } else if (!closed) {
                            pollFailures.fail(e)
                          }
                        } finally {
                          insideInterval = false
                        }
                      })().catch((error: unknown) => {
                        console.warn(
                          `Failed to handle Banxa order status: ${String(
                            error
                          )}`
                        )
                      })
                    }, 3000)
                  }
                }
                await showUi.openWebView({
                  url: checkoutUrl,
                  onClose: stopPolling,
                  onUrlChange: handleUrlChangeAsync
                })
              }
            }
          ),
          closeQuote: async (): Promise<void> => {}
        }
        return paymentQuote
      },
      otherMethods: null
    }
    return out
  }
}

const generateHmac = async (
  apiKey: string,
  hmacUser: string,
  data: string,
  nonce: string
): Promise<string> => {
  const body = JSON.stringify({ data })
  const response = await fetchInfo(
    `v1/createHmac/${hmacUser}`,
    {
      method: 'POST',
      headers: await attestedJsonHeaders(),
      body
    },
    3000
  )
  // A missing/rejected attestation token returns 403 here; fail loudly rather
  // than parsing an error body as a signature.
  if (!response.ok) throw new Error('Banxa failed to create HMAC signature')
  const reply = await response.json()
  const { signature } = asInfoCreateHmacResponse(reply)

  return `${apiKey}:${signature}:${nonce}`
}

const banxaFetch = async (params: {
  method: 'POST' | 'GET'
  url: string
  path: string
  apiKey: string
  hmacUser: string
  bodyParams?: object
  queryParams?: object
}): Promise<unknown> => {
  const { hmacUser, method, url, path, apiKey, bodyParams, queryParams } =
    params
  const urlObj = new URL(url + '/' + path, true)
  const body = bodyParams != null ? JSON.stringify(bodyParams) : undefined

  if (method === 'GET' && typeof queryParams === 'object') {
    urlObj.set('query', queryParams)
  }

  const hmacpath = urlObj.href.replace(urlObj.origin + '/', '')

  const nonce = Date.now().toString()
  let hmacData = method + '\n' + hmacpath + '\n' + nonce
  hmacData += method === 'POST' ? '\n' + (body ?? '') : ''

  const hmac = await generateHmac(apiKey, hmacUser, hmacData, nonce)
  const options = {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${hmac}`
    },
    body
  }
  return await readOlderBanxaReply(path, await fetch(urlObj.href, options))
}

const addToAllowedCurrencies = (
  allowedCurrencyCodes: Record<FiatDirection, FiatProviderAssetMap>,
  getTokenId: FiatProviderGetTokenId,
  pluginId: string,
  direction: FiatDirection,
  currencyCode: string,
  coin: BanxaCryptoCoin
): void => {
  allowedCurrencyCodes[direction].crypto[pluginId] ??= []
  const tokens = allowedCurrencyCodes[direction].crypto[pluginId]
  const tokenId = getTokenId(pluginId, currencyCode)
  if (tokenId === undefined) return
  addTokenToArray({ tokenId, otherInfo: coin }, tokens)
}

const typeMap: Record<BanxaPaymentType, FiatPaymentType> = {
  BRDGACHSELL: 'ach',
  CLEARJCNSELLFP: 'fasterpayments',
  CLEARJCNSELLSEPA: 'sepa',
  CLEARJUNCTION: 'sepa',
  CLEARJUNCTIONFP: 'fasterpayments',
  DCINTERAC: 'interac',
  DCINTERACSELL: 'interac',
  DIRECTCREDIT: 'directtobank',
  DLOCALPIX: 'pix',
  DLOCALZAIO: 'iobank',
  IDEAL: 'ideal',
  MANUALPAYMENT: 'turkishbank',
  MONOOVAPAYID: 'payid',
  PRIMERAP: 'applepay',
  PRIMERCC: 'credit',
  PRIMERGP: 'googlepay',
  WORLDPAYGOOGLE: 'googlepay',
  ZHACHSELL: 'ach'
}

// While this could use Array.find(), this is an inner loop routine used hundreds of times interating over
// hundreds entries, so I'm opting for a more optimal for loop
const findLimit = (
  fiatCode: string,
  banxaLimits: BanxaTxLimit[]
): BanxaTxLimit | undefined => {
  for (const limit of banxaLimits) {
    if (limit.fiat_code === fiatCode) {
      return limit
    }
  }
}

const buildPaymentsMap = (
  banxaPayments: BanxaPaymentMethods,
  banxaPaymentsMap: BanxaPaymentMap
): void => {
  const { payment_methods: methods } = banxaPayments.data
  for (const pm of methods) {
    const { paymentType } = pm
    if (paymentType == null) continue
    const pt = typeMap[paymentType]
    if (pm.status !== 'ACTIVE') {
      continue
    }
    if (pt != null) {
      for (const fiat of pm.supported_fiat) {
        banxaPaymentsMap[fiat] ??= {}
        for (const coin of pm.supported_coin) {
          banxaPaymentsMap[fiat][coin] ??= {}

          const limit = findLimit(fiat, pm.transaction_limits)
          // Find the min/max from the
          if (limit == null) {
            console.error(
              `Missing limits for id:${pm.id} ${pm.paymentType} ${fiat}`
            )
          } else {
            // There shouldn't be an existing payment for this fiat/coin combo
            const newMap: BanxaPaymentIdLimit = {
              id: pm.id,
              paymentType,
              min: limit.min,
              max: limit.max,
              type: pt
            }
            if (banxaPaymentsMap[fiat][coin][pm.id] != null) {
              if (
                JSON.stringify(banxaPaymentsMap[fiat][coin][pm.id]) !==
                JSON.stringify(newMap)
              ) {
                console.error(
                  `Payment already exists with different values: ${fiat} ${coin} ${pt}`
                )
                continue
              }
            }
            banxaPaymentsMap[fiat][coin][pm.id] = newMap
          }
        }
      }
    }
  }
}

const getPaymentIdLimit = (
  banxaPaymentsMap: Record<FiatDirection, BanxaPaymentMap>,
  direction: FiatDirection,
  fiat: string,
  banxaCoin: string,
  type: FiatPaymentType
): BanxaPaymentIdLimit | undefined => {
  try {
    const payments = banxaPaymentsMap[direction][fiat][banxaCoin]
    const paymentId = Object.values(payments).find(p => p.type === type)
    return paymentId
  } catch (e) {
    return undefined
  }
}

// Takes an EdgeAsset and returns the corresponding Banxa chain code and coin code
const edgeToBanxaCrypto = (
  pluginIds: StringMap,
  allowedCurrencyCodes: Record<FiatDirection, FiatProviderAssetMap>,
  pluginId: string,
  direction: FiatDirection,
  tokenId: EdgeTokenId
): { banxaChain: string; banxaCoin: string } => {
  const tokens = allowedCurrencyCodes[direction].crypto[pluginId]
  if (tokens == null)
    throw new Error(`edgeToBanxaCrypto ${pluginId} not allowed`)
  const providerToken = tokens.find(t => t.tokenId === tokenId)
  const banxaCoin = asBanxaCryptoCoin(providerToken?.otherInfo)
  if (banxaCoin == null)
    throw new Error(`edgeToBanxaCrypto ${pluginId} ${tokenId} not allowed`)
  for (const chain of banxaCoin.blockchains) {
    const edgePluginId = pluginIds[chain.code]
    if (edgePluginId === pluginId) {
      return { banxaChain: chain.code, banxaCoin: banxaCoin.coin_code }
    }
  }
  throw new Error(`edgeToBanxaCrypto No matching pluginId ${pluginId}`)
}
