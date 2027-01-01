import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type { EdgeAccount } from 'edge-core-js'
import type * as React from 'react'
import { Linking } from 'react-native'
import { sprintf } from 'sprintf-js'

import { doRequestAddress } from '../../actions/ScanActions'
import type { WalletListResult } from '../../components/modals/WalletListModal'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import type { RequestAddressLink } from '../../types/DeepLinkTypes'
import type { EdgeAsset } from '../../types/types'
import {
  makeFakeWalletAccount,
  makeSharedCodeConfigs
} from '../../util/fake/fakeSharedCodes'

const makeLink = (...codes: string[]): RequestAddressLink => ({
  type: 'requestAddress',
  assets: codes.map(code => ({ nativeCode: code, tokenCode: code })),
  redir: 'https://shop.example.com/paid'
})

interface PickerProps {
  allowedAssets?: EdgeAsset[]
}

/**
 * Follows a request. Answers its question with `answer`, then each picker with
 * the wallet of the first asset the picker allows. Returns what each picker
 * was asked to allow.
 */
async function follow(
  account: EdgeAccount,
  link: RequestAddressLink,
  answer: 'yes' | 'no'
): Promise<Array<EdgeAsset[] | undefined>> {
  const allowed: Array<EdgeAsset[] | undefined> = []
  let isAsked = false
  jest
    .spyOn(AirshipInstance.Airship, 'show')
    .mockImplementation(async (render: any): Promise<any> => {
      if (!isAsked) {
        isAsked = true
        return answer
      }
      const { props }: React.ReactElement<PickerProps> = render({})
      allowed.push(props.allowedAssets)
      const [asset] = props.allowedAssets ?? []
      if (asset == null) return undefined
      const result: WalletListResult = {
        type: 'wallet',
        walletId: asset.pluginId,
        tokenId: asset.tokenId
      }
      return result
    })
  await doRequestAddress({} as any, account, jest.fn() as any, link)
  return allowed
}

describe('doRequestAddress', () => {
  let openUrl: jest.SpiedFunction<typeof Linking.openURL>
  let showError: jest.SpiedFunction<typeof AirshipInstance.showError>

  beforeEach(() => {
    // React Native's own `Linking` mock outlives `restoreAllMocks`:
    jest.clearAllMocks()
    jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true)
    openUrl = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
    showError = jest
      .spyOn(AirshipInstance, 'showError')
      .mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('offers the chain each shared code means, and gives its address', async () => {
    const allowed = await follow(
      makeFakeWalletAccount(makeSharedCodeConfigs()),
      makeLink('BTC', 'ETH', 'BNB', 'POL'),
      'yes'
    )

    expect(allowed).toEqual([
      [{ pluginId: 'bitcoin', tokenId: null }],
      [{ pluginId: 'ethereum', tokenId: null }],
      [{ pluginId: 'binancesmartchain', tokenId: null }],
      [{ pluginId: 'polygon', tokenId: null }]
    ])
    expect(openUrl).toHaveBeenCalledTimes(1)
    const opened = new URL(openUrl.mock.calls[0][0])
    expect(opened.origin + opened.pathname).toBe(
      'https://shop.example.com/paid'
    )
    expect(Object.fromEntries(opened.searchParams)).toEqual({
      BTC_BTC: 'bitcoin-address',
      ETH_ETH: 'ethereum-address',
      BNB_BNB: 'binancesmartchain-address',
      POL_POL: 'polygon-address'
    })
    expect(showError).not.toHaveBeenCalled()
  })

  it('calls a code unsupported when its chain is not loaded', async () => {
    const allowed = await follow(
      makeFakeWalletAccount(makeSharedCodeConfigs({ ETH: ['abstract'] })),
      makeLink('ETH'),
      'yes'
    )

    expect(allowed).toEqual([])
    expect(openUrl).not.toHaveBeenCalled()
    expect(showError.mock.calls).toEqual([
      [
        sprintf(
          lstrings.reqaddr_error_unsupported_chains,
          config.appName,
          'ETH'
        )
      ]
    ])
  })

  it('opens no picker and no page after a No', async () => {
    const allowed = await follow(
      makeFakeWalletAccount(makeSharedCodeConfigs()),
      makeLink('BTC', 'ETH'),
      'no'
    )

    expect(allowed).toEqual([])
    expect(openUrl).not.toHaveBeenCalled()
    expect(showError.mock.calls).toEqual([
      [lstrings.reqaddr_error_no_wallets_selected]
    ])
  })
})
