import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeDisplayKeyPart } from 'edge-core-js'
import type * as React from 'react'
import { Linking } from 'react-native'

import { validatePassword } from '../../actions/AccountActions'
import { walletListMenuAction } from '../../actions/WalletListMenuActions'
import { KeyPartsModal } from '../../components/modals/KeyPartsModal'
import { Airship } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'
import { logActivity } from '../../util/logger'

jest.mock('../../actions/AccountActions', () => ({
  validatePassword: jest.fn()
}))
jest.mock('../../util/logger', () => ({ logActivity: jest.fn() }))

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

describe('walletListMenuAction getSeed', () => {
  const PARTS: EdgeDisplayKeyPart[] = [
    { name: 'mnemonic', value: 'abandon ability able', secret: true },
    { name: 'format', value: 'bip49', secret: false }
  ]
  const getDisplayPrivateKeyParts = jest.fn(async (walletId: string) => PARTS)
  const showSpy = jest.spyOn(Airship, 'show')

  /** Runs the action, with the password modal giving `password`. */
  async function getSeed(password: string | undefined): Promise<void> {
    jest.mocked(validatePassword).mockReturnValue(async () => password)
    const getState: any = () => ({
      core: {
        account: {
          currencyWallets: {
            [WALLET_ID]: {
              id: WALLET_ID,
              name: 'My Bitcoin',
              type: 'wallet:bitcoin'
            }
          },
          getDisplayPrivateKeyParts,
          username: 'user'
        }
      }
    })
    const dispatch: any = async (thunk: any) => await thunk(dispatch, getState)
    await dispatch(
      walletListMenuAction(
        fakeNavigation as any,
        WALLET_ID,
        'getSeed',
        null,
        []
      )
    )
  }

  beforeEach(() => {
    jest.mocked(logActivity).mockClear()
    getDisplayPrivateKeyParts.mockClear()
    showSpy.mockReset()
    showSpy.mockResolvedValue(undefined)
  })

  it('shows and logs nothing without the password', async () => {
    await getSeed(undefined)

    expect(getDisplayPrivateKeyParts).not.toHaveBeenCalled()
    expect(showSpy).not.toHaveBeenCalled()
    expect(logActivity).not.toHaveBeenCalled()
  })

  it('shows the parts, and logs a copy by name and never by value', async () => {
    await getSeed('password')

    expect(getDisplayPrivateKeyParts.mock.calls).toEqual([[WALLET_ID]])
    expect(showSpy).toHaveBeenCalledTimes(1)
    const modal = showSpy.mock.calls[0][0](
      fakeAirshipBridge
    ) as React.ReactElement<React.ComponentProps<typeof KeyPartsModal>>
    expect(modal.type).toBe(KeyPartsModal)
    expect(modal.props).toMatchObject({
      parts: PARTS,
      showOk: true,
      title: lstrings.fragment_wallets_get_seed_wallet
    })

    for (const part of PARTS) modal.props.onCopyPart?.(part)
    expect(jest.mocked(logActivity).mock.calls).toEqual([
      [
        'Show Master Private Key: user -- My Bitcoin -- wallet:bitcoin -- wallet-1'
      ],
      [
        'Copy Master Private Key: user -- My Bitcoin -- wallet:bitcoin -- wallet-1 -- mnemonic'
      ],
      [
        'Copy Master Private Key: user -- My Bitcoin -- wallet:bitcoin -- wallet-1 -- format'
      ]
    ])
  })
})
