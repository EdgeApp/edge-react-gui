import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeParsedUri } from 'edge-core-js'

import { launchDeepLink } from '../../actions/DeepLinkingActions'
import { Airship } from '../../components/services/AirshipInstance'
import { parseDeepLink } from '../../util/DeepLinkParser'
import { fakeDeepLinkState } from '../../util/fake/fakeDeepLinkState'
import {
  makeTestCurrencyInfo,
  makeTestWallet
} from '../../util/fake/fakeSearchTestData'

// A shielded address, since ZIP-321 allows a memo to no other:
const ADDRESS =
  'zs1z7rejlpsa98s2rrrfkwmaxu53e4ue0ulcrw0h4x5g8jl04tak0d3mm47vdtahatqrlkngh9sly'

/** A wallet that answers every link with `parsed`, or else rejects them all. */
function makeWallet(
  pluginId: string,
  parsed?: EdgeParsedUri
): {
  parseUri: jest.Mock<(uri: string) => Promise<EdgeParsedUri>>
  wallet: any
} {
  const parseUri = jest.fn(async (_uri: string): Promise<EdgeParsedUri> => {
    if (parsed == null) throw new Error('InvalidUriError')
    return parsed
  })
  const wallet = makeTestWallet(makeTestCurrencyInfo({ pluginId }))
  return { parseUri, wallet: Object.assign(wallet, { parseUri }) }
}

describe('zcash payment links', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  /**
   * Follows a link in an account with a Bitcoin and a Zcash wallet, whose
   * plugin reads the link as `parsed`.
   */
  async function follow(
    uri: string,
    parsed: EdgeParsedUri
  ): Promise<{ push: jest.Mock }> {
    jest.spyOn(Airship, 'show').mockImplementation(async () => undefined)
    const bitcoin = makeWallet('bitcoin')
    const zcash = makeWallet('zcash', parsed)
    const currencyWallets = {
      [bitcoin.wallet.id]: bitcoin.wallet,
      [zcash.wallet.id]: zcash.wallet
    }
    const state = fakeDeepLinkState({
      account: {
        activeWalletIds: Object.keys(currencyWallets),
        currencyWalletErrors: {},
        currencyWallets,
        loggedIn: true
      }
    })
    const getState = (): any => state
    const dispatch = async (action: any): Promise<unknown> =>
      typeof action === 'function' ? await action(dispatch, getState) : action
    const push = jest.fn()

    await dispatch(launchDeepLink({ push } as any, parseDeepLink(uri)))
    expect(zcash.parseUri).toHaveBeenCalledWith(uri)
    return { push }
  }

  it('C779448: opens Send with the address, amount and memo filled in', async () => {
    // The plugin gives the amount in zatoshis, and the memo decoded, as
    // `uniqueIdentifier`:
    const { push } = await follow(`zcash:${ADDRESS}?amount=0.05&memo=dGVzdA`, {
      currencyCode: 'ZEC',
      nativeAmount: '5000000',
      publicAddress: ADDRESS,
      uniqueIdentifier: 'test'
    })
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith(
      'send2',
      expect.objectContaining({
        walletId: 'wallet-zcash',
        tokenId: null,
        spendInfo: expect.objectContaining({
          tokenId: null,
          spendTargets: [
            { publicAddress: ADDRESS, nativeAmount: '5000000', memo: 'test' }
          ]
        })
      })
    )
  })
})
