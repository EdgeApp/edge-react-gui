import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeDisplayKeyPart } from 'edge-core-js'
import * as React from 'react'
import { Linking } from 'react-native'

import { walletListMenuAction } from '../../actions/WalletListMenuActions'
import { PublicKeysModal } from '../../components/modals/PublicKeysModal'
import { Airship } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import type { Dispatch, RootState } from '../../types/reduxTypes'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import type { FakeState } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

type PublicKeysProps = React.ComponentProps<typeof PublicKeysModal>

const WALLET_ID = 'wallet-1'
const openUrlSpy = jest.spyOn(Linking, 'openURL')

async function viewInExplorer(
  addresses: Array<{ publicAddress: string }>,
  currencyInfo: { pluginId: string; addressExplorer: string } = {
    pluginId: 'bitcoin',
    addressExplorer: 'https://explorer.example/address/%s'
  }
): Promise<void> {
  const getState: any = () => ({
    core: {
      account: {
        currencyWallets: {
          [WALLET_ID]: {
            currencyInfo,
            getAddresses: async () => addresses
          }
        }
      }
    }
  })
  const thunk = walletListMenuAction(
    fakeNavigation as any,
    WALLET_ID,
    'viewInExplorer',
    null,
    []
  )
  await thunk(jest.fn() as any, getState)
}

const HEDERA_INFO = {
  pluginId: 'hedera',
  addressExplorer: 'https://hashscan.io/mainnet/account/%s'
}

describe('walletListMenuAction viewInExplorer', () => {
  const showSpy = jest.spyOn(Airship, 'show')

  beforeEach(() => {
    openUrlSpy.mockReset()
    openUrlSpy.mockResolvedValue(undefined)
    showSpy.mockReset()
    showSpy.mockResolvedValue(undefined)
  })

  it('opens the first address, the one the Receive scene shows', async () => {
    await viewInExplorer([
      { publicAddress: 'first' },
      { publicAddress: 'second' }
    ])
    expect(openUrlSpy).toHaveBeenCalledTimes(1)
    expect(openUrlSpy).toHaveBeenCalledWith(
      'https://explorer.example/address/first'
    )
  })

  it('errors rather than opening a bare explorer URL', async () => {
    const message = lstrings.wallet_menu_explorer_no_address_error
    await expect(viewInExplorer([{ publicAddress: '' }])).rejects.toThrow(
      message
    )
    await expect(viewInExplorer([])).rejects.toThrow(message)
    expect(openUrlSpy).not.toHaveBeenCalled()
  })

  it('explains instead of opening Hashscan for an uncreated Hedera account', async () => {
    // QA C3: an unfunded wallet reports `0.0.<public key>`, which Hashscan
    // rejects as "Invalid account ID, address or alias".
    await viewInExplorer(
      [{ publicAddress: '0.0.302a300506032b65700321008c855c0be9a9189ce3' }],
      HEDERA_INFO
    )
    expect(showSpy).toHaveBeenCalledTimes(1)
    expect(openUrlSpy).not.toHaveBeenCalled()
  })

  it('opens Hashscan once the Hedera account has a numeric id', async () => {
    await viewInExplorer([{ publicAddress: '0.0.12345' }], HEDERA_INFO)
    expect(showSpy).not.toHaveBeenCalled()
    expect(openUrlSpy).toHaveBeenCalledWith(
      'https://hashscan.io/mainnet/account/0.0.12345'
    )
  })
})

describe('walletListMenuAction public keys', () => {
  const showSpy = jest.spyOn(Airship, 'show')

  const zpub: EdgeDisplayKeyPart = {
    name: 'bip84Xpub',
    value: 'zpub1',
    secret: false
  }
  const ypub: EdgeDisplayKeyPart = {
    name: 'bip49Xpub',
    value: 'ypub1',
    secret: false
  }

  beforeEach(() => {
    showSpy.mockReset()
    showSpy.mockResolvedValue(undefined)
  })

  /** Runs the menu action, and returns the props of the modal it shows. */
  async function viewKeys(
    option: 'viewXPub' | 'viewPrivateViewKey',
    parts: EdgeDisplayKeyPart[],
    xpubExplorer?: string
  ): Promise<PublicKeysProps> {
    const state: FakeState = {
      core: {
        account: {
          currencyWallets: {
            [WALLET_ID]: {
              id: WALLET_ID,
              name: 'My Wallet',
              currencyInfo: { xpubExplorer }
            }
          },
          getDisplayPublicKeyParts: async (walletId: string) => {
            expect(walletId).toBe(WALLET_ID)
            return parts
          }
        }
      }
    }
    // The fake navigation does not implement the tab and drawer methods:
    const navigation: any = fakeNavigation
    const dispatch: Dispatch = () => {
      throw new Error('Unexpected dispatch')
    }
    const thunk = walletListMenuAction(navigation, WALLET_ID, option, null, [])
    await thunk(dispatch, () => state as RootState)

    expect(showSpy).toHaveBeenCalledTimes(1)
    const element = showSpy.mock.calls[0][0](fakeAirshipBridge)
    if (!React.isValidElement<PublicKeysProps>(element)) {
      throw new Error('Expected a modal element')
    }
    expect(element.type).toBe(PublicKeysModal)
    return element.props
  }

  it('lists several xpubs under a plural title', async () => {
    const props = await viewKeys('viewXPub', [zpub, ypub])
    expect(props.title).toBe(lstrings.fragment_wallets_view_xpubs)
    expect(props.parts).toEqual([zpub, ypub])
    expect(props.warningMessage).toBeUndefined()
    expect(props.xpubExplorer).toBeUndefined()
  })

  it('keeps the singular title for one xpub, and passes its explorer', async () => {
    const explorer = 'https://explorer.example/xpub/%s'
    const props = await viewKeys('viewXPub', [zpub], explorer)
    expect(props.title).toBe(lstrings.fragment_wallets_view_xpub)
    expect(props.xpubExplorer).toBe(explorer)
  })

  it.each([
    { option: 'viewXPub' as const, secret: false },
    { option: 'viewPrivateViewKey' as const, secret: true }
  ])('marks unnamed text as secret for $option: $secret', async testCase => {
    const props = await viewKeys(testCase.option, [
      { name: 'unstructured', value: 'text', secret: true }
    ])
    expect(props.parts).toEqual([
      { name: 'unstructured', value: 'text', secret: testCase.secret }
    ])
  })

  it('keeps the view key title and warning for several parts', async () => {
    const props = await viewKeys('viewPrivateViewKey', [
      { name: 'privateViewKey', value: 'aa', secret: true },
      { name: 'publicSpendKey', value: 'bb', secret: false }
    ])
    expect(props.title).toBe(lstrings.fragment_wallets_view_private_view_key)
    expect(props.warningMessage).toContain('My Wallet')
  })

  it('leaves out blank keys', async () => {
    const props = await viewKeys('viewXPub', [{ ...ypub, value: ' ' }, zpub])
    expect(props.parts).toEqual([zpub])
    expect(props.title).toBe(lstrings.fragment_wallets_view_xpub)
  })

  it('errors instead of showing an empty list', async () => {
    const message = lstrings.wallet_menu_no_public_keys_error
    await expect(viewKeys('viewXPub', [])).rejects.toThrow(message)
    await expect(
      viewKeys('viewXPub', [{ ...zpub, value: '' }])
    ).rejects.toThrow(message)
    expect(showSpy).not.toHaveBeenCalled()
  })
})
