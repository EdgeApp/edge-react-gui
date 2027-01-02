import { describe, expect, it, jest } from '@jest/globals'
import { makeMemoryDisklet } from 'disklet'

import {
  type DeepLinkReadiness,
  getDeepLinkReadiness,
  launchDeepLink
} from '../actions/DeepLinkingActions'
import * as WalletShareActions from '../actions/WalletShareActions'
import * as AirshipInstance from '../components/services/AirshipInstance'
import { Airship } from '../components/services/AirshipInstance'
import { lstrings } from '../locales/strings'
import { defaultAccount } from '../reducers/CoreReducer'
import type { DeepLink } from '../types/DeepLinkTypes'
import { parseDeepLink } from '../util/DeepLinkParser'
import { fakeDeepLinkState } from '../util/fake/fakeDeepLinkState'
import { withE2eStacks } from '../util/fake/fakeE2eStack'

/**
 * Generates deep link unit tests using a simple table format.
 */
function makeLinkTests(tests: Record<string, DeepLink>): void {
  for (const link of Object.keys(tests)) {
    const expected = tests[link]
    it(link, function () {
      expect(parseDeepLink(link)).toEqual(expected)
    })
  }
}

describe('parseDeepLink', function () {
  describe('azteco', () => {
    expect(
      parseDeepLink('https://azte.co?c1=a&c2=b', { aztecoApiKey: 'someKey' })
    ).toEqual({
      type: 'azteco',
      uri: 'https://azte.co/partners/someKey?CODE_1=a&CODE_2=b&ADDRESS='
    })
  })

  describe('requestAddress', () => {
    makeLinkTests({
      'edge://reqaddr?codes=eth-btc&post=https%3A%2F%2Fbitwage.com&redir=https%3A%2F%2Fbitwage.com%2Fgetaddr&payer=bitwage':
        {
          type: 'requestAddress',
          assets: [
            { nativeCode: 'ETH', tokenCode: 'ETH' },
            { nativeCode: 'BTC', tokenCode: 'BTC' }
          ],
          post: 'https://bitwage.com',
          redir: 'https://bitwage.com/getaddr',
          payer: 'bitwage'
        },
      'edge://reqaddr?codes=eth-btc&redir=https%3A%2F%2Fbitwage.com%2Fgetaddr':
        {
          type: 'requestAddress',
          assets: [
            { nativeCode: 'ETH', tokenCode: 'ETH' },
            { nativeCode: 'BTC', tokenCode: 'BTC' }
          ],
          post: undefined,
          redir: 'https://bitwage.com/getaddr',
          payer: undefined
        },
      'edge://reqaddr?codes=eth-btc&redir=https%3A%2F%2Fbitwage.com%2Fgetaddr%2F':
        {
          type: 'requestAddress',
          assets: [
            { nativeCode: 'ETH', tokenCode: 'ETH' },
            { nativeCode: 'BTC', tokenCode: 'BTC' }
          ],
          post: undefined,
          redir: 'https://bitwage.com/getaddr/',
          payer: undefined
        },
      'edge://reqaddr?codes=eth-btc&redir=https%3A%2F%2Fbitwage.com%2Fgetaddr%3F':
        {
          type: 'requestAddress',
          assets: [
            { nativeCode: 'ETH', tokenCode: 'ETH' },
            { nativeCode: 'BTC', tokenCode: 'BTC' }
          ],
          post: undefined,
          redir: 'https://bitwage.com/getaddr?',
          payer: undefined
        },
      'edge://reqaddr?codes=eth&post=https%3A%2F%2Fbitwage.com': {
        type: 'requestAddress',
        assets: [{ nativeCode: 'ETH', tokenCode: 'ETH' }],
        post: 'https://bitwage.com',
        redir: undefined,
        payer: undefined
      },
      'edge://reqaddr?codes=ETH&redir=https%3A%2F%2Fbitwage.com%2Fgetaddr': {
        type: 'requestAddress',
        assets: [{ nativeCode: 'ETH', tokenCode: 'ETH' }],
        post: undefined,
        redir: 'https://bitwage.com/getaddr',
        payer: undefined
      },
      'edge://reqaddr?codes=ETH&redir=https%3A%2F%2Fbitwage.com%3FnoValueQuery':
        {
          type: 'requestAddress',
          assets: [{ nativeCode: 'ETH', tokenCode: 'ETH' }],
          post: undefined,
          redir: 'https://bitwage.com?noValueQuery',
          payer: undefined
        },
      'edge://reqaddr?codes=ETH&redir=https%3A%2F%2Fbitwage.com%2Fgetaddr&post=https%3A%2F%2Fbitwage.com':
        {
          type: 'requestAddress',
          assets: [{ nativeCode: 'ETH', tokenCode: 'ETH' }],
          post: 'https://bitwage.com',
          redir: 'https://bitwage.com/getaddr',
          payer: undefined
        },
      'edge://reqaddr?codes=ETH_usdc-BTC-DOGE_DOGE&redir=https://bitwage.com/getaddr%3Frequestid%3D123&payer=bitwage&post=https%3A%2F%2Fbitwage.com':
        {
          type: 'requestAddress',
          assets: [
            { nativeCode: 'ETH', tokenCode: 'USDC' },
            { nativeCode: 'BTC', tokenCode: 'BTC' },
            { nativeCode: 'DOGE', tokenCode: 'DOGE' }
          ],
          post: 'https://bitwage.com',
          redir: 'https://bitwage.com/getaddr?requestid=123',
          payer: 'bitwage'
        },
      'reqaddr://?codes=ETH_usdc-BTC-DOGE_DOGE-LTC-ETH_UNI&post=https%3A%2F%2Fbitwage.com&redir=https%3A%2F%2Fbitwage.com%2Fgetaddr%3Frequestid%3D123%26otherquery':
        {
          type: 'requestAddress',
          assets: [
            { nativeCode: 'ETH', tokenCode: 'USDC' },
            { nativeCode: 'BTC', tokenCode: 'BTC' },
            { nativeCode: 'DOGE', tokenCode: 'DOGE' },
            { nativeCode: 'LTC', tokenCode: 'LTC' },
            { nativeCode: 'ETH', tokenCode: 'UNI' }
          ],
          post: 'https://bitwage.com',
          redir: 'https://bitwage.com/getaddr?requestid=123&otherquery',
          payer: undefined
        }
    })
  })

  describe('edgeLogin', () => {
    makeLinkTests({
      'edge://edge/1234567890a': {
        type: 'edgeLogin',
        lobbyId: '1234567890a'
      },
      'airbitz://edge/1234567890a': {
        type: 'edgeLogin',
        lobbyId: '1234567890a'
      },
      'https://deep.edge.app/edge/1234567890a': {
        type: 'edgeLogin',
        lobbyId: '1234567890a'
      },
      'https://return.edge.app/edge/1234567890a': {
        type: 'edgeLogin',
        lobbyId: '1234567890a'
      }
    })

    it('Wrong host', () => {
      const result = parseDeepLink(
        'reqaddr://?codes=eth&post=https%3A%2F%2Fjgiugdfigfdiudhfd.com'
      )
      expect(result.type).toBe('requestAddress')
    })
  })

  describe('walletShare', () => {
    makeLinkTests({
      'https://deep.edge.app/request-wallets/1234567890a': {
        type: 'walletShareRequest',
        lobbyId: '1234567890a',
        hasDetails: false
      },
      'https://deep.edge.app/share-wallets/1234567890a': {
        type: 'walletShareOffer',
        lobbyId: '1234567890a'
      },
      'edge://request-wallets/1234567890a': {
        type: 'walletShareRequest',
        lobbyId: '1234567890a',
        hasDetails: false
      },
      'edge://share-wallets/1234567890a': {
        type: 'walletShareOffer',
        lobbyId: '1234567890a'
      },
      // The sharing nickname rides in the link, never in the lobby:
      'https://deep.edge.app/request-wallets/1234567890a?name=Ada%20Lovelace': {
        type: 'walletShareRequest',
        lobbyId: '1234567890a',
        displayName: 'Ada Lovelace',
        hasDetails: false
      },
      // This request is for one type of wallet, which the link does not name:
      'https://deep.edge.app/request-wallets/1234567890a?name=Bob&details=1': {
        type: 'walletShareRequest',
        lobbyId: '1234567890a',
        displayName: 'Bob',
        hasDetails: true
      },
      'edge://request-wallets/1234567890a?details=1': {
        type: 'walletShareRequest',
        lobbyId: '1234567890a',
        hasDetails: true
      },
      'https://deep.edge.app/request-wallets/1234567890a?details=0': {
        type: 'walletShareRequest',
        lobbyId: '1234567890a',
        hasDetails: false
      },
      'edge://share-wallets/1234567890a?name=Bob': {
        type: 'walletShareOffer',
        lobbyId: '1234567890a',
        displayName: 'Bob'
      }
    })

    it('Missing lobby id', () => {
      expect(() =>
        parseDeepLink('https://deep.edge.app/request-wallets/')
      ).toThrow(SyntaxError)
      expect(() =>
        parseDeepLink('https://deep.edge.app/share-wallets')
      ).toThrow(SyntaxError)
    })
  })

  describe('passwordRecovery', function () {
    makeLinkTests({
      'edge://recovery?token=1234567890a': {
        type: 'passwordRecovery',
        passwordRecoveryKey: '1234567890a'
      },
      'airbitz://recovery?token=1234567890a': {
        type: 'passwordRecovery',
        passwordRecoveryKey: '1234567890a'
      },
      'https://deep.edge.app/recovery#1234567890a': {
        type: 'passwordRecovery',
        passwordRecoveryKey: '1234567890a'
      },
      'edge://recovery#1234567890a': {
        type: 'passwordRecovery',
        passwordRecoveryKey: '1234567890a'
      }
    })
  })

  describe('pay', () => {
    makeLinkTests({
      'edge://pay/bitcoin/1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF?amount=0.001': {
        type: 'other',
        protocol: 'bitcoin',
        uri: 'bitcoin:1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF?amount=0.001'
      }
    })
  })

  describe('paymentRedirect', () => {
    makeLinkTests({
      // Real-world MoonPay "Send with Edge" sell link (extra params ignored):
      'https://edge.app/redirect/payment/?transactionId=6ae325aa-d930-47cd-9ef0-d26e03b68f3c&baseCurrencyCode=btc&baseCurrencyAmount=0.00212&depositWalletAddress=bc1qqp44yqt9nzrca7cw4hrl2hu5nmpw5fg0r32z62&paymentMethod=moonpay_balance':
        {
          type: 'paymentRedirect',
          currencyCode: 'btc',
          depositAddress: 'bc1qqp44yqt9nzrca7cw4hrl2hu5nmpw5fg0r32z62',
          amount: '0.00212',
          addressTag: undefined,
          providerId: undefined,
          asset: undefined,
          transactionId: '6ae325aa-d930-47cd-9ef0-d26e03b68f3c'
        },
      // A link we built names the provider and a native asset in the path:
      'https://deep.edge.app/redirect/payment/moonpay/arbitrum/?transactionId=order-1&baseCurrencyCode=eth_arbitrum&baseCurrencyAmount=0.5&depositWalletAddress=0xdeposit':
        {
          type: 'paymentRedirect',
          currencyCode: 'eth_arbitrum',
          depositAddress: '0xdeposit',
          amount: '0.5',
          addressTag: undefined,
          providerId: 'moonpay',
          asset: { pluginId: 'arbitrum', tokenId: null },
          transactionId: 'order-1'
        },
      // A token asset segment, also on the legacy apex host and edge://:
      'https://edge.app/redirect/payment/moonpay/ethereum_a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48/?transactionId=order-2&baseCurrencyCode=usdc&depositWalletAddress=0xdeposit':
        {
          type: 'paymentRedirect',
          currencyCode: 'usdc',
          depositAddress: '0xdeposit',
          amount: undefined,
          addressTag: undefined,
          providerId: 'moonpay',
          asset: {
            pluginId: 'ethereum',
            tokenId: 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
          },
          transactionId: 'order-2'
        },
      // The token id is percent-encoded in the path, and keeps its own
      // underscores and separators once decoded:
      'edge://redirect/payment/moonpay/sui_0x2%3A%3Amy_coin%3A%3AMY_COIN/?transactionId=order-3&baseCurrencyCode=mycoin&depositWalletAddress=0xdeposit':
        {
          type: 'paymentRedirect',
          currencyCode: 'mycoin',
          depositAddress: '0xdeposit',
          amount: undefined,
          addressTag: undefined,
          providerId: 'moonpay',
          asset: { pluginId: 'sui', tokenId: '0x2::my_coin::MY_COIN' },
          transactionId: 'order-3'
        },
      // A malformed asset segment (empty half, or bad percent-encoding) drops
      // the asset without throwing, and the rest of the link survives:
      'edge://redirect/payment/moonpay/ethereum_/?transactionId=order-4&baseCurrencyCode=usdc&depositWalletAddress=0xdeposit':
        {
          type: 'paymentRedirect',
          currencyCode: 'usdc',
          depositAddress: '0xdeposit',
          amount: undefined,
          addressTag: undefined,
          providerId: 'moonpay',
          asset: undefined,
          transactionId: 'order-4'
        },
      'https://deep.edge.app/redirect/payment/moonpay/ethereum_%E0%A4%A/?transactionId=order-5&baseCurrencyCode=usdc&depositWalletAddress=0xdeposit':
        {
          type: 'paymentRedirect',
          currencyCode: 'usdc',
          depositAddress: '0xdeposit',
          amount: undefined,
          addressTag: undefined,
          providerId: 'moonpay',
          asset: undefined,
          transactionId: 'order-5'
        },
      // A provider segment with no asset segment:
      'edge://redirect/payment/moonpay/?transactionId=order-6&baseCurrencyCode=btc&depositWalletAddress=bc1qexample':
        {
          type: 'paymentRedirect',
          currencyCode: 'btc',
          depositAddress: 'bc1qexample',
          amount: undefined,
          addressTag: undefined,
          providerId: 'moonpay',
          asset: undefined,
          transactionId: 'order-6'
        },
      // XRP needs a destination tag, carried as depositWalletAddressTag:
      'edge://redirect/payment/?baseCurrencyCode=xrp&baseCurrencyAmount=10&depositWalletAddress=rEXAMPLExrpADDRESS&depositWalletAddressTag=123456':
        {
          type: 'paymentRedirect',
          currencyCode: 'xrp',
          depositAddress: 'rEXAMPLExrpADDRESS',
          amount: '10',
          addressTag: '123456'
        },
      // deep.edge.app is an already-claimed universal-link host:
      'https://deep.edge.app/redirect/payment/?baseCurrencyCode=ltc&baseCurrencyAmount=1.5&depositWalletAddress=ltc1qexample':
        {
          type: 'paymentRedirect',
          currencyCode: 'ltc',
          depositAddress: 'ltc1qexample',
          amount: '1.5',
          addressTag: undefined
        },
      // A non-numeric or empty baseCurrencyAmount is dropped (left undefined) so
      // the Send scene opens without a bogus/zero amount, instead of pre-filling
      // '0' or throwing from biggystring after the wallet picker:
      'edge://redirect/payment/?baseCurrencyCode=btc&depositWalletAddress=bc1qexample&baseCurrencyAmount=':
        {
          type: 'paymentRedirect',
          currencyCode: 'btc',
          depositAddress: 'bc1qexample',
          amount: undefined,
          addressTag: undefined
        },
      'edge://redirect/payment/?baseCurrencyCode=btc&depositWalletAddress=bc1qexample&baseCurrencyAmount=notanumber':
        {
          type: 'paymentRedirect',
          currencyCode: 'btc',
          depositAddress: 'bc1qexample',
          amount: undefined,
          addressTag: undefined
        },
      // A present-but-blank destination tag is treated as absent (no memo
      // forwarded to the Send scene), not an empty-string uniqueIdentifier:
      'edge://redirect/payment/?baseCurrencyCode=xrp&depositWalletAddress=rEXAMPLExrpADDRESS&depositWalletAddressTag=':
        {
          type: 'paymentRedirect',
          currencyCode: 'xrp',
          depositAddress: 'rEXAMPLExrpADDRESS',
          amount: undefined,
          addressTag: undefined
        },
      // A present-but-blank required param degrades to a no-op, same as when it
      // is absent (a blank address/asset must not open the Send flow):
      'edge://redirect/payment/?baseCurrencyCode=btc&depositWalletAddress=': {
        type: 'noop'
      },
      'edge://redirect/payment/?baseCurrencyCode=&depositWalletAddress=bc1qexample':
        { type: 'noop' },
      // Missing params degrade to a no-op instead of an "Unknown deep link
      // format" error (edge://) or a browser-opened dead apex page. Both the
      // claimed and legacy apex hosts behave identically:
      'https://edge.app/redirect/payment/?baseCurrencyCode=btc': {
        type: 'noop'
      },
      'edge://redirect/payment/?baseCurrencyCode=btc': { type: 'noop' },
      'https://deep.edge.app/redirect/payment/': { type: 'noop' }
    })
  })

  describe('redirect terminal states', () => {
    makeLinkTests({
      // The provider terminal redirects (success/fail/cancel) carry no
      // actionable payload, so an externally-tapped link opens the app via a
      // no-op on every host: edge://, the claimed deep.edge.app, and the legacy
      // apex edge.app (old orders may still point there).
      'edge://redirect/success/': { type: 'noop' },
      'edge://redirect/fail/': { type: 'noop' },
      'edge://redirect/cancel/': { type: 'noop' },
      'https://deep.edge.app/redirect/success/': { type: 'noop' },
      'https://deep.edge.app/redirect/fail/': { type: 'noop' },
      'https://deep.edge.app/redirect/cancel/': { type: 'noop' },
      'https://edge.app/redirect/success/': { type: 'noop' },
      'https://edge.app/redirect/fail/': { type: 'noop' },
      'https://edge.app/redirect/cancel/': { type: 'noop' }
    })
  })

  describe('plugin', function () {
    makeLinkTests({
      'edge://plugin/simplex/rabbit/hole?param=alice': {
        type: 'plugin',
        pluginId: 'simplex',
        path: '/rabbit/hole',
        query: { param: 'alice' }
      },
      'edge://plugin/simplex/?param=alice': {
        type: 'plugin',
        pluginId: 'simplex',
        path: '/',
        query: { param: 'alice' }
      },
      'edge://plugin/simplex?param=alice': {
        type: 'plugin',
        pluginId: 'simplex',
        path: '',
        query: { param: 'alice' }
      },
      'edge://plugin/simplex': {
        type: 'plugin',
        pluginId: 'simplex',
        path: '',
        query: {}
      },
      'https://deep.edge.app/plugin/simplex/rabbit/hole?param=alice': {
        type: 'plugin',
        pluginId: 'simplex',
        path: '/rabbit/hole',
        query: { param: 'alice' }
      },
      'edge-ret://plugins/simplex/rabbit/hole?param=alice': {
        type: 'plugin',
        pluginId: 'simplex',
        path: '/rabbit/hole',
        query: { param: 'alice' }
      }
    })
  })

  describe('fiatPlugin', function () {
    makeLinkTests({
      'https://deep.edge.app/plugin/creditcard/buy/moonpay/applepay/rabbit/hole?param=alice':
        {
          type: 'fiatPlugin',
          pluginId: 'creditcard',
          providerId: 'moonpay',
          direction: 'buy',
          paymentType: 'applepay'
        }
    })
  })
  describe('fiatProvider', function () {
    makeLinkTests({
      'https://deep.edge.app/fiatprovider/buy/moonpay?param=alice': {
        type: 'fiatProvider',
        providerId: 'moonpay',
        direction: 'buy',
        path: '',
        query: { param: 'alice' },
        uri: 'edge://fiatprovider/buy/moonpay?param=alice'
      },
      'https://return.edge.app/fiatprovider/buy/moonpay?param=alice': {
        type: 'fiatProvider',
        providerId: 'moonpay',
        direction: 'buy',
        path: '',
        query: { param: 'alice' },
        uri: 'edge://fiatprovider/buy/moonpay?param=alice'
      }
    })
  })

  describe('rampCreate', function () {
    makeLinkTests({
      'edge://buy': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: undefined,
        paymentType: undefined
      },
      'edge://buy/': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: undefined,
        paymentType: undefined
      },
      'edge://buy/moonpay': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: 'moonpay',
        paymentType: undefined
      },
      'edge://buy/moonpay/venmo': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: 'moonpay',
        paymentType: 'venmo'
      },
      'edge://buy/moonpay/cashapp': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: 'moonpay',
        paymentType: 'cashapp'
      },
      'edge://sell': {
        type: 'rampCreate',
        direction: 'sell',
        providerId: undefined,
        paymentType: undefined
      },
      'edge://sell/banxa/ach': {
        type: 'rampCreate',
        direction: 'sell',
        providerId: 'banxa',
        paymentType: 'ach'
      },
      'https://deep.edge.app/buy/moonpay/venmo': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: 'moonpay',
        paymentType: 'venmo'
      },
      'https://deep.edge.app/sell/moonpay': {
        type: 'rampCreate',
        direction: 'sell',
        providerId: 'moonpay',
        paymentType: undefined
      },
      // An unrecognized payment type must not break the link. The flow still
      // opens with the provider pinned, just without a payment-type pin:
      'edge://buy/moonpay/carrierpigeon': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: 'moonpay',
        paymentType: undefined
      },
      // `af` attribution stays independent of the pinning, wrapping the link:
      'https://deep.edge.app/buy/moonpay/cashapp?af=moonpay': {
        type: 'affiliate',
        installerId: 'moonpay',
        link: {
          type: 'rampCreate',
          direction: 'buy',
          providerId: 'moonpay',
          paymentType: 'cashapp'
        }
      }
    })
  })

  describe('ramp', function () {
    makeLinkTests({
      'edge://ramp/buy/paybis?transactionStatus=success': {
        type: 'ramp',
        providerId: 'paybis',
        direction: 'buy',
        path: '',
        query: { transactionStatus: 'success' },
        uri: 'edge://ramp/buy/paybis?transactionStatus=success'
      },
      'https://deep.edge.app/ramp/buy/paybis?transactionStatus=success': {
        type: 'ramp',
        providerId: 'paybis',
        direction: 'buy',
        path: '',
        query: { transactionStatus: 'success' },
        uri: 'edge://ramp/buy/paybis?transactionStatus=success'
      },
      'https://return.edge.app/ramp/buy/paybis?transactionStatus=success': {
        type: 'ramp',
        providerId: 'paybis',
        direction: 'buy',
        path: '',
        query: { transactionStatus: 'success' },
        uri: 'edge://ramp/buy/paybis?transactionStatus=success'
      },
      'edge://ramp/sell/paybis?transactionStatus=fail': {
        type: 'ramp',
        providerId: 'paybis',
        direction: 'sell',
        path: '',
        query: { transactionStatus: 'fail' },
        uri: 'edge://ramp/sell/paybis?transactionStatus=fail'
      }
    })
  })

  describe('promotion', function () {
    makeLinkTests({
      'edge://promotion/bob': {
        type: 'promotion',
        installerId: 'bob'
      },
      'https://deep.edge.app/promotion/bob': {
        type: 'promotion',
        installerId: 'bob'
      },
      'https://dl.edge.app/bob': {
        type: 'promotion',
        installerId: 'bob'
      },
      'https://dl.edge.app/?af=bob': {
        type: 'promotion',
        installerId: 'bob'
      },
      'https://dl.edge.app': {
        type: 'promotion',
        installerId: ''
      },
      'https://deep.edge.app/?af=bob': {
        type: 'promotion',
        installerId: 'bob'
      },
      'https://deep.edge.app/promotion/bob?af=bob': {
        type: 'promotion',
        installerId: 'bob'
      }
    })
  })

  describe('affiliate', function () {
    makeLinkTests({
      'https://deep.edge.app/pay/bitcoincash/abc123?af=zano-telegram': {
        type: 'affiliate',
        installerId: 'zano-telegram',
        link: {
          type: 'other',
          protocol: 'bitcoincash',
          uri: 'bitcoincash:abc123'
        }
      },
      'https://deep.edge.app/plugin/simplex/rabbit/hole?af=bob&param=alice': {
        type: 'affiliate',
        installerId: 'bob',
        link: {
          type: 'plugin',
          pluginId: 'simplex',
          path: '/rabbit/hole',
          query: { param: 'alice' }
        }
      }
    })

    // Lookalike hosts must NOT be treated as deep.edge.app:
    it('https://deep.edge.appsomething.com/?af=evil', () => {
      expect(
        parseDeepLink('https://deep.edge.appsomething.com/?af=evil')
      ).toEqual({
        type: 'other',
        protocol: 'https',
        uri: 'https://deep.edge.appsomething.com/?af=evil'
      })
    })
  })

  describe('send', () => {
    makeLinkTests({
      'edge://send?stealth=true': {
        type: 'send',
        asset: undefined,
        stealth: true
      },
      'edge://send?stealth=true&asset=bitcoin': {
        type: 'send',
        asset: { pluginId: 'bitcoin', tokenId: null },
        stealth: true
      },
      'https://deep.edge.app/send?asset=ethereum_0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48&stealth=true':
        {
          type: 'send',
          asset: {
            pluginId: 'ethereum',
            tokenId: 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
          },
          stealth: true
        },
      'edge://send': {
        type: 'send',
        asset: undefined,
        stealth: false
      },
      'edge://send?stealth=1&asset=monero': {
        type: 'send',
        asset: { pluginId: 'monero', tokenId: null },
        stealth: false
      },
      'edge://send?stealth=true&asset=ethereum_': {
        type: 'send',
        asset: undefined,
        stealth: true
      }
    })
  })

  describe('swap', () => {
    makeLinkTests({
      'edge://swap': {
        type: 'swap'
      }
    })
  })

  describe('exchange', () => {
    makeLinkTests({
      // Every example from the link spec:
      'https://deep.edge.app/exchange/buy?buyAsset=bitcoin': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: undefined,
        paymentType: undefined,
        asset: { pluginId: 'bitcoin', tokenId: null },
        promoId: undefined
      },
      'https://deep.edge.app/exchange/sell?sellAsset=ethereum': {
        type: 'rampCreate',
        direction: 'sell',
        providerId: undefined,
        paymentType: undefined,
        asset: { pluginId: 'ethereum', tokenId: null },
        promoId: undefined
      },
      'https://deep.edge.app/exchange/sell?sellAsset=arbitrum': {
        type: 'rampCreate',
        direction: 'sell',
        providerId: undefined,
        paymentType: undefined,
        asset: { pluginId: 'arbitrum', tokenId: null },
        promoId: undefined
      },
      'https://deep.edge.app/exchange/swap?buyAsset=bitcoin&sellAsset=ethereum_0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48':
        {
          type: 'swap',
          buyAsset: { pluginId: 'bitcoin', tokenId: null },
          sellAsset: {
            pluginId: 'ethereum',
            tokenId: 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
          },
          promoId: undefined
        },
      'https://deep.edge.app/exchange/swap?sellAsset=ethereum_0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48&promoId=bob':
        {
          type: 'swap',
          buyAsset: undefined,
          sellAsset: {
            pluginId: 'ethereum',
            tokenId: 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
          },
          promoId: 'bob'
        },

      // The `edge://` form is equivalent:
      'edge://exchange/buy?buyAsset=bitcoin': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: undefined,
        paymentType: undefined,
        asset: { pluginId: 'bitcoin', tokenId: null },
        promoId: undefined
      },

      // No asset leaves the flow open for the user to fill in:
      'edge://exchange/swap': {
        type: 'swap',
        buyAsset: undefined,
        sellAsset: undefined,
        promoId: undefined
      },
      'edge://exchange/buy?promoId=bob': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: undefined,
        paymentType: undefined,
        asset: undefined,
        promoId: 'bob'
      },

      // A buy names its asset with `buyAsset`, so a `sellAsset` on the same
      // link has no side to select and is ignored:
      'edge://exchange/buy?sellAsset=ethereum': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: undefined,
        paymentType: undefined,
        asset: undefined,
        promoId: undefined
      },

      // Partner-authored links degrade instead of dead-ending:
      'edge://exchange/buy?buyAsset=&promoId=': {
        type: 'rampCreate',
        direction: 'buy',
        providerId: undefined,
        paymentType: undefined,
        asset: undefined,
        promoId: undefined
      },
      'edge://exchange/swap?sellAsset=_0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48':
        {
          type: 'swap',
          buyAsset: undefined,
          sellAsset: undefined,
          promoId: undefined
        },
      'edge://exchange/swap?sellAsset=ethereum_': {
        type: 'swap',
        buyAsset: undefined,
        sellAsset: undefined,
        promoId: undefined
      }
    })

    it('normalizes a checksummed 0x token id to the core form', () => {
      // Edge token ids are the contract address lowercased with `0x` dropped,
      // but the links people author paste the checksummed address.
      expect(
        parseDeepLink(
          'edge://exchange/swap?buyAsset=ethereum_0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
        )
      ).toEqual({
        type: 'swap',
        buyAsset: {
          pluginId: 'ethereum',
          tokenId: 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
        },
        sellAsset: undefined,
        promoId: undefined
      })
    })

    it('leaves a non-hex token id untouched', () => {
      // Solana mints and Cardano policy ids are case-sensitive base58, so only
      // the `0x` form is rewritten.
      const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
      expect(
        parseDeepLink(`edge://exchange/swap?buyAsset=solana_${mint}`)
      ).toEqual({
        type: 'swap',
        buyAsset: { pluginId: 'solana', tokenId: mint },
        sellAsset: undefined,
        promoId: undefined
      })
    })

    it('rejects an unknown direction', () => {
      expect(() =>
        parseDeepLink('edge://exchange/lend?buyAsset=bitcoin')
      ).toThrow()
    })

    it('keeps the affiliate wrapper around an exchange link', () => {
      expect(
        parseDeepLink(
          'https://deep.edge.app/exchange/buy?buyAsset=bitcoin&af=bob'
        )
      ).toEqual({
        type: 'affiliate',
        installerId: 'bob',
        link: {
          type: 'rampCreate',
          direction: 'buy',
          providerId: undefined,
          paymentType: undefined,
          asset: { pluginId: 'bitcoin', tokenId: null },
          promoId: undefined
        }
      })
    })
  })

  describe('walletConnect', () => {
    const fullExample =
      'wc:57827c96-ba26-437a-8e7e-2c11112c9663@1?bridge=https%3A%2F%2Fx.bridge.walletconnect.org&key=252a4350e8381e6a935df363bc4132454f573528aed9b0270659752e0f977f2c'
    const shortExample = 'wc:57827c96-ba26-437a-8e7e-2c11112c9663@1'

    makeLinkTests({
      [fullExample]: {
        type: 'walletConnect',
        uri: fullExample
      },
      [shortExample]: {
        type: 'walletConnect',
        uri: shortExample
      },
      'edge://wc/wc?uri=wc%3A57827c96-ba26-437a-8e7e-2c11112c9663%401%3Fbridge%3Dhttps%253A%252F%252Fx.bridge.walletconnect.org%26key%3D252a4350e8381e6a935df363bc4132454f573528aed9b0270659752e0f977f2c':
        {
          type: 'walletConnect',
          uri: fullExample
        },
      'https://deep.edge.app/wc/wc?uri=wc%3A57827c96-ba26-437a-8e7e-2c11112c9663%401%3Fbridge%3Dhttps%253A%252F%252Fx.bridge.walletconnect.org%26key%3D252a4350e8381e6a935df363bc4132454f573528aed9b0270659752e0f977f2c':
        {
          type: 'walletConnect',
          uri: fullExample
        }
    })
  })

  describe('zcash ZIP-321', () => {
    // Transparent-only address: the GUI routes this to the zcash wallet's
    // parseUri, which extracts the address and amount.
    const tAddress = 'tmKZ8RrXqfPwhDxN7d8r4wQ3iyc3LwhTSpf'
    const sAddress =
      'zs1z7rejlpsa98s2rrrfkwmaxu53e4ue0ulcrw0h4x5g8jl04tak0d3mm47vdtahatqrlkngh9sly'
    const uAddress =
      'u1l8xunezsvhq8fgzfl7404m450nwnd76zshscn6nfys7vyz2ywyh4cc5daaq0c7q2su5lqfh23sp7jpe57qa6jukhvz5skp7y34zwlexc'

    makeLinkTests({
      [`zcash:${tAddress}?amount=0.001`]: {
        type: 'other',
        protocol: 'zcash',
        uri: `zcash:${tAddress}?amount=0.001`
      },
      [`zcash:${sAddress}?amount=0.05&memo=dGVzdA&label=lunch&message=hello`]: {
        type: 'other',
        protocol: 'zcash',
        uri: `zcash:${sAddress}?amount=0.05&memo=dGVzdA&label=lunch&message=hello`
      },
      [`zcash:${uAddress}?amount=0.001&memo=dGVzdA`]: {
        type: 'other',
        protocol: 'zcash',
        uri: `zcash:${uAddress}?amount=0.001&memo=dGVzdA`
      },
      // Unknown query params without the `req-` prefix are ignored per spec.
      [`zcash:${tAddress}?amount=0.001&future=anything`]: {
        type: 'other',
        protocol: 'zcash',
        uri: `zcash:${tAddress}?amount=0.001&future=anything`
      }
    })

    it('rejects unknown req- params', () => {
      expect(() =>
        parseDeepLink(`zcash:${tAddress}?amount=0.001&req-future=1`)
      ).toThrow(/Unrecognized required ZIP-321 parameter/)
    })

    it('rejects indexed req- params', () => {
      expect(() =>
        parseDeepLink(`zcash:${tAddress}?amount=0.001&req-future.1=1`)
      ).toThrow(/Unrecognized required ZIP-321 parameter: req-future/)
    })

    it('rejects multi-recipient indexed form', () => {
      expect(() =>
        parseDeepLink(
          `zcash:?address=${tAddress}&amount=0.1&address.1=${sAddress}&amount.1=0.2`
        )
      ).toThrow(/Multi-recipient ZIP-321/)
    })

    it('rejects a single recipient encoded as top-level address param', () => {
      expect(() =>
        parseDeepLink(`zcash:?address=${tAddress}&amount=0.001`)
      ).toThrow(/Multi-recipient ZIP-321/)
    })
  })
})

describe('parseDeepLink e2eStack', function () {
  it('accepts a test stack link in a flagged build, in both forms', async () => {
    await withE2eStacks(true, () => {
      for (const link of [
        'edge://e2e/stack?name=p07',
        'https://deep.edge.app/e2e/stack?name=p07'
      ])
        expect(parseDeepLink(link)).toEqual({ type: 'e2eStack', name: 'p07' })
    })
  })

  it('refuses every e2e link as unknown without the flag', async () => {
    await withE2eStacks(false, () => {
      for (const link of [
        'edge://e2e/stack?name=p07',
        'https://deep.edge.app/e2e/stack?name=p07',
        'edge://e2e/stack?name=x07',
        'edge://e2e/other?name=p07',
        'edge://e2e'
      ])
        expect(() => parseDeepLink(link)).toThrow('Unknown deep link format')
    })
  })

  it('refuses a bad or missing stack name', async () => {
    await withE2eStacks(true, () => {
      for (const link of [
        'edge://e2e/stack?name=p7',
        'edge://e2e/stack?name=p007',
        'edge://e2e/stack?name=x07',
        'edge://e2e/stack?name=',
        'edge://e2e/stack'
      ])
        expect(() => parseDeepLink(link)).toThrow('Invalid test stack name')
    })
  })

  it('refuses any other e2e path as unknown', async () => {
    await withE2eStacks(true, () => {
      for (const link of [
        'edge://e2e/other?name=p07',
        'edge://e2e',
        'edge://e2e/stack/?name=p07',
        'edge://e2e/stack/extra?name=p07',
        'https://deep.edge.app/e2e/stack/extra?name=p07'
      ])
        expect(() => parseDeepLink(link)).toThrow('Unknown deep link format')
    })
  })
})

describe('parseDeepLink e2eComponent', function () {
  it('accepts a component link in a flagged build, in both forms', async () => {
    await withE2eStacks(true, () => {
      for (const link of [
        'edge://e2e/component?name=text-inputs',
        'https://deep.edge.app/e2e/component?name=text-inputs'
      ])
        expect(parseDeepLink(link)).toEqual({
          type: 'e2eComponent',
          name: 'text-inputs'
        })
    })
  })

  it('refuses it as unknown without the flag', async () => {
    await withE2eStacks(false, () => {
      for (const link of [
        'edge://e2e/component?name=text-inputs',
        'edge://e2e/component?name=nothing',
        'edge://e2e/component'
      ])
        expect(() => parseDeepLink(link)).toThrow('Unknown deep link format')
    })
  })

  it('refuses an unknown, empty or missing name', async () => {
    await withE2eStacks(true, () => {
      for (const link of [
        'edge://e2e/component?name=nothing',
        'edge://e2e/component?name=toString',
        'edge://e2e/component?name=',
        'edge://e2e/component'
      ])
        expect(() => parseDeepLink(link)).toThrow('Invalid test component name')
    })
  })

  it('refuses any longer path as unknown', async () => {
    await withE2eStacks(true, () => {
      for (const link of [
        'edge://e2e/component/?name=text-inputs',
        'edge://e2e/component/extra?name=text-inputs'
      ])
        expect(() => parseDeepLink(link)).toThrow('Unknown deep link format')
    })
  })

  it('asks for a restart when the app is already running', async () => {
    const showSpy = jest
      .spyOn(AirshipInstance, 'showError')
      .mockImplementation(() => {})
    try {
      const link: DeepLink = { type: 'e2eComponent', name: 'text-inputs' }
      expect(getDeepLinkReadiness(link)).toBe('loggedOut')
      const navigation: any = {
        navigate: jest.fn(),
        push: jest.fn(),
        replace: jest.fn()
      }
      const state = fakeDeepLinkState()
      expect(
        await launchDeepLink(navigation, link)(jest.fn() as any, () => state)
      ).toBe(true)
      expect(showSpy.mock.calls).toEqual([
        [lstrings.e2e_component_restart_message, { trackError: false }]
      ])
      for (const method of ['navigate', 'push', 'replace'])
        expect(navigation[method]).not.toHaveBeenCalled()
    } finally {
      showSpy.mockRestore()
    }
  })
})

describe('launchDeepLink wallet shares', function () {
  it('starts the matching side of the share', async () => {
    const share = jest
      .spyOn(WalletShareActions, 'shareWalletsToLobby')
      .mockResolvedValue(undefined)
    const accept = jest
      .spyOn(WalletShareActions, 'acceptOfferedWallets')
      .mockResolvedValue(undefined)
    try {
      const account: any = {
        activeWalletIds: [],
        currencyWallets: {},
        currencyWalletErrors: {},
        loggedIn: true,
        watch: () => () => {}
      }
      const state: any = {
        core: { account, context: { clientId: '1111111111111111' } },
        ui: { settings: { defaultIsoFiat: 'iso:USD' } }
      }
      const dispatch: any = jest.fn()
      const open = async (uri: string): Promise<void> => {
        const navigation: any = { navigate: jest.fn(), push: jest.fn() }
        const launch = launchDeepLink(navigation, parseDeepLink(uri))
        expect(await launch(dispatch, () => state)).toBe(true)
      }

      await open('https://deep.edge.app/request-wallets/1234567890a?name=Bob')
      expect(share.mock.calls).toEqual([
        [
          account,
          dispatch,
          {
            type: 'walletShareRequest',
            lobbyId: '1234567890a',
            displayName: 'Bob',
            hasDetails: false
          }
        ]
      ])
      expect(accept).not.toHaveBeenCalled()

      await open('edge://share-wallets/1234567890b?name=Alice')
      expect(accept.mock.calls).toEqual([
        [account, dispatch, '1234567890b', 'Alice']
      ])
      expect(share).toHaveBeenCalledTimes(1)
    } finally {
      share.mockRestore()
      accept.mockRestore()
    }
  })
})

describe('launchDeepLink e2eStack', function () {
  /** The welcome screen of a cleared app: no account, the app's disklet. */
  const makeLoggedOutState = (): any => ({
    core: {
      account: defaultAccount,
      context: { clientId: '1111111111111111', localUsers: [] },
      disklet: makeMemoryDisklet()
    },
    ui: { settings: { defaultIsoFiat: 'iso:USD' } }
  })

  it('saves the stack at the welcome screen and asks for a restart', async () => {
    const shown: any[] = []
    const showSpy = jest
      .spyOn(Airship, 'show')
      .mockImplementation(async (render: any) => {
        shown.push(render({}).props)
        return 'ok'
      })
    try {
      await withE2eStacks(true, async () => {
        const state = makeLoggedOutState()
        const link = parseDeepLink('edge://e2e/stack?name=p07')
        expect(getDeepLinkReadiness(link)).toBe('loggedOut')
        const navigation: any = { navigate: jest.fn(), push: jest.fn() }
        expect(
          await launchDeepLink(navigation, link)(jest.fn() as any, () => state)
        ).toBe(true)
        expect(
          JSON.parse(await state.core.disklet.getText('e2eStack.json'))
        ).toEqual({ name: 'p07' })
        expect(shown.map(props => [props.title, props.message])).toEqual([
          ['Test stack set: p07', 'Close and reopen the app to use it.']
        ])
        expect(navigation.navigate).not.toHaveBeenCalled()
        expect(navigation.push).not.toHaveBeenCalled()
      })
    } finally {
      showSpy.mockRestore()
    }
  })
})

describe('parseDeepLink other branches', function () {
  makeLinkTests({
    'dev:walletList?foo=bar': {
      type: 'scene',
      sceneName: 'walletList',
      query: { foo: 'bar' }
    },
    'bitcoin:?r=https://bitpay.com/i/abc': {
      type: 'paymentProto',
      uri: 'https://bitpay.com/i/abc'
    },
    'edge://modal/fundAccount': { type: 'modal', modalName: 'fundAccount' },
    'edge://https/bitpay.com/i/abc': {
      type: 'other',
      uri: 'https:/bitpay.com/i/abc',
      protocol: 'bitpay'
    },
    'https://edge.app/rewards?data={{REWARDS:ethereum:a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48}}':
      {
        type: 'rewards',
        pluginId: 'ethereum',
        tokenId: 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
      },
    'https://edge.app/rewards?data={{REWARDS:bitcoin}}': {
      type: 'rewards',
      pluginId: 'bitcoin',
      tokenId: null
    },
    'https://edge.app/rewards?data={{OTHER:bitcoin}}': {
      type: 'other',
      protocol: 'https',
      uri: 'https://edge.app/rewards?data={{OTHER:bitcoin}}'
    }
  })

  it('refuses an unknown modal name', () => {
    expect(() => parseDeepLink('edge://modal/bogus')).toThrow(
      'Unknown modal name: bogus'
    )
  })

  it('refuses an https link that is not bitpay, and an unknown host', () => {
    for (const link of ['edge://https/example.com/x', 'edge://nothing/here'])
      expect(() => parseDeepLink(link)).toThrow('Unknown deep link format')
  })

  it('refuses a request for address without codes', () => {
    expect(() =>
      parseDeepLink('edge://reqaddr?post=https%3A%2F%2Fbitwage.com')
    ).toThrow('No currency codes found in request for address')
  })
})

describe('getDeepLinkReadiness', function () {
  /**
   * Every member of the `DeepLink` union, paired with the app state it must
   * wait for. A new link type will not compile until it appears here.
   */
  const cases: Array<[DeepLink, DeepLinkReadiness]> = [
    [{ type: 'noop' }, 'loggedOut'],
    [{ type: 'passwordRecovery', passwordRecoveryKey: 'key' }, 'loggedOut'],
    [{ type: 'e2eComponent', name: 'text-inputs' }, 'loggedOut'],
    [{ type: 'e2eStack', name: 'p07' }, 'loggedOut'],

    [{ type: 'edgeLogin', lobbyId: 'lobby' }, 'account'],
    [
      {
        type: 'fiatProvider',
        direction: 'buy',
        providerId: 'simplex',
        path: '',
        query: {},
        uri: 'edge://fiatprovider/buy/simplex'
      },
      'account'
    ],
    [{ type: 'price-change', pluginId: 'bitcoin', body: 'up' }, 'account'],
    [
      {
        type: 'ramp',
        direction: 'buy',
        providerId: 'simplex',
        path: '',
        query: {},
        uri: 'edge://ramp/buy/simplex'
      },
      'account'
    ],
    [
      { type: 'rampCreate', direction: 'buy', providerId: 'moonpay' },
      'account'
    ],
    [{ type: 'scene', sceneName: 'walletList', query: undefined }, 'account'],
    [{ type: 'swap' }, 'account'],

    [{ type: 'promotion', installerId: 'bob' }, 'referral'],
    [
      { type: 'affiliate', installerId: 'bob', link: { type: 'swap' } },
      'referral'
    ],

    [{ type: 'azteco', uri: 'https://azte.co/partners/key' }, 'wallets'],
    [{ type: 'fiatPlugin', pluginId: 'moonpay', direction: 'buy' }, 'wallets'],
    [{ type: 'modal', modalName: 'fundAccount' }, 'wallets'],
    [{ type: 'other', protocol: 'bitcoin', uri: 'bitcoin:addr' }, 'wallets'],
    [{ type: 'paymentProto', uri: 'https://pay.example/i/abc' }, 'wallets'],
    [
      {
        type: 'paymentRedirect',
        currencyCode: 'btc',
        depositAddress: 'addr'
      },
      'wallets'
    ],
    [{ type: 'plugin', pluginId: 'custom', path: '/', query: {} }, 'wallets'],
    [
      {
        type: 'requestAddress',
        assets: [{ nativeCode: 'BTC', tokenCode: 'BTC' }],
        post: 'https://example.com'
      },
      'wallets'
    ],
    [{ type: 'rewards', pluginId: 'bitcoin', tokenId: null }, 'wallets'],
    [{ type: 'send', stealth: true }, 'wallets'],
    [{ type: 'walletConnect', uri: 'wc:topic@2' }, 'wallets'],

    // An `exchange` link that names an asset opens the wallet picker, so it
    // has to wait for the wallets the picker lists:
    [
      {
        type: 'rampCreate',
        direction: 'buy',
        asset: { pluginId: 'bitcoin', tokenId: null }
      },
      'wallets'
    ],
    [
      {
        type: 'swap',
        sellAsset: { pluginId: 'ethereum', tokenId: null }
      },
      'wallets'
    ],
    [{ type: 'swap', promoId: 'bob' }, 'account'],
    [{ type: 'walletShareOffer', lobbyId: 'lobby' }, 'wallets'],
    [
      { type: 'walletShareRequest', lobbyId: 'lobby', hasDetails: false },
      'wallets'
    ]
  ]

  for (const [link, expected] of cases) {
    it(`${link.type} needs ${expected}`, function () {
      expect(getDeepLinkReadiness(link)).toBe(expected)
    })
  }

  it('an affiliate link inherits its inner link when that is stricter', function () {
    expect(
      getDeepLinkReadiness({
        type: 'affiliate',
        installerId: 'bob',
        link: { type: 'other', protocol: 'bitcoin', uri: 'bitcoin:addr' }
      })
    ).toBe('wallets')
  })
})
