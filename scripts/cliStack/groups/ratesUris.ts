/** Rates, at the prices every stack has, and payment links. */
import {
  asArray,
  asBoolean,
  asNumber,
  asObject,
  asOptional,
  asString
} from 'cleaners'

import FIXED_RATES from '../../../e2e/fixtures/stack/fixedRates.json'
import { asAddressesAnswer } from '../../../e2e/rigs/peerWallets'
import { EXIT } from '../../../src/cli/client/exitCodes'
import { asWalletId } from '../answers'
import type { Group } from '../groups'

const asRate = asObject({
  targetFiat: asString,
  rate: asNumber,
  unavailable: asBoolean
})
const asRates = asObject({ crypto: asArray(asRate), fiat: asArray(asRate) })
const asLink = asObject({
  publicAddress: asString,
  nativeAmount: asOptional(asString)
})

export const group: Group = {
  name: 'ratesUris',
  engines: 1,
  proves: ['encode-uri', 'parse-uri', 'rates-query', 'rates-usd-to-native'],
  refuses: {},

  async run(ctx) {
    const { equal, refused, accounts } = ctx
    const device = ctx.device('one')

    // Rates need no account:
    equal('The stack prices every asset at 10,000 USD', FIXED_RATES, {
      default: 10000,
      overrides: []
    })
    const targets = ['iso:USD', 'iso:EUR']
    const rates = await device.read(
      [
        'rates-query',
        `--crypto=${JSON.stringify(
          targets.map(targetFiat => ({ pluginId: 'bitcoin', targetFiat }))
        )}`,
        `--fiat=${JSON.stringify([{ fiatCode: 'iso:EUR' }])}`
      ],
      asRates
    )
    equal('Bitcoin is exactly 10000 in USD and in EUR', rates, {
      crypto: targets.map(targetFiat => ({
        targetFiat,
        rate: 10000,
        unavailable: false
      })),
      fiat: [{ targetFiat: 'iso:USD', rate: 1, unavailable: false }]
    })
    equal(
      '25 USD is exactly 250000',
      await device.read(
        [
          'rates-usd-to-native',
          '--usd-amount=25',
          '--plugin-id=bitcoin',
          '--multiplier=100000000'
        ],
        asObject({ rate: asNumber, nativeAmount: asString })
      ),
      { rate: 10000, nativeAmount: '250000' }
    )

    // Links, with the address of a wallet of the run:
    await accounts.make(device)
    const makeWallet = async (
      pluginId: string
    ): Promise<{ wallet: string; address: string }> => {
      const { walletId } = await device.read(
        ['create-currency-wallet', `--wallet-type=wallet:${pluginId}`],
        asWalletId
      )
      const wallet = `--wallet-id=${walletId}`
      const { addresses } = await device.read(
        ['get-addresses', wallet],
        asAddressesAnswer
      )
      return { wallet, address: addresses[0].publicAddress }
    }
    const bitcoin = await makeWallet('bitcoin')
    const ethereum = await makeWallet('ethereum')

    for (const { name, wallet, address, nativeAmount, amount } of [
      {
        name: 'bitcoin',
        ...bitcoin,
        nativeAmount: '12345678',
        amount: '0.12345678'
      },
      {
        name: 'ethereum',
        ...ethereum,
        nativeAmount: '1234567890000000001',
        amount: '1.234567890000000001'
      }
    ]) {
      const { uri } = await device.read(
        [
          'encode-uri',
          wallet,
          `--public-address=${address}`,
          `--native-amount=${nativeAmount}`
        ],
        asObject({ uri: asString })
      )
      equal(
        `The ${name} link has the address and the amount`,
        uri,
        `${name}:${address}?amount=${amount}`
      )
      const link = await device.read(
        ['parse-uri', wallet, `--uri=${uri}`],
        asLink
      )
      equal(
        `Reading the ${name} link gives both back`,
        // The case of an ethereum address is only a checksum:
        name === 'ethereum'
          ? { ...link, publicAddress: link.publicAddress.toLowerCase() }
          : link,
        {
          publicAddress: name === 'ethereum' ? address.toLowerCase() : address,
          nativeAmount
        }
      )
    }

    for (const [label, wallet, uri] of [
      ['A bad bitcoin address', bitcoin.wallet, `${bitcoin.address}x`],
      ['A bad ethereum address', ethereum.wallet, `${ethereum.address}0`],
      ['An ethereum address in bitcoin', bitcoin.wallet, ethereum.address],
      ['A bitcoin address in ethereum', ethereum.wallet, bitcoin.address]
    ]) {
      refused(
        `${label} is refused`,
        await device.run(['parse-uri', wallet, `--uri=${uri}`]),
        'BAD_REQUEST',
        EXIT.VALIDATION
      )
    }
  }
}
