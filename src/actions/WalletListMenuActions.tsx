import type {
  EdgeAccount,
  EdgeCurrencyInfo,
  EdgeCurrencyWallet,
  EdgeTokenId
} from 'edge-core-js'
import * as React from 'react'
import { Linking } from 'react-native'
import { sprintf } from 'sprintf-js'

import { ButtonsModal } from '../components/modals/ButtonsModal'
import { PublicKeysModal } from '../components/modals/PublicKeysModal'
import { RawTextModal } from '../components/modals/RawTextModal'
import {
  EditWalletSettingsModal,
  type WalletSettingsResult
} from '../components/modals/WalletSettingsModal'
import {
  Airship,
  showError,
  showToast
} from '../components/services/AirshipInstance'
import { Paragraph } from '../components/themed/EdgeText'
import { deleteLoanAccount } from '../controllers/loan-manager/redux/actions'
import { lstrings } from '../locales/strings'
import type { ThunkAction } from '../types/reduxTypes'
import type { WalletsTabSceneProps } from '../types/routerTypes'
import { getCurrencyCode } from '../util/CurrencyInfoHelpers'
import { getWalletName } from '../util/CurrencyWalletHelpers'
import { logActivity } from '../util/logger'
import { copySensitiveText } from '../util/sensitiveClipboard'
import { validatePassword } from './AccountActions'
import { showDeleteWalletModal } from './DeleteWalletModalActions'
import { showResyncWalletModal } from './ResyncWalletModalActions'
import { toggleUserPausedWallet } from './SettingsActions'

export type WalletListMenuKey =
  | 'settings'
  | 'walletSettings'
  | 'delete'
  | 'resync'
  | 'exportWalletTransactions'
  | 'getSeed'
  | 'manageTokens'
  | 'signMessage'
  | 'viewXPub'
  | 'goToParent'
  | 'getRawKeys'
  | 'rawDelete'
  | 'togglePause'
  | 'viewInExplorer'
  | string // for split keys like splitbitcoincash, splitethereum, etc.

const HEDERA_PLUGIN_IDS = ['hedera', 'hederatestnet']

export function walletListMenuAction(
  navigation: WalletsTabSceneProps<
    'walletList' | 'walletDetails'
  >['navigation'],
  walletId: string,
  option: WalletListMenuKey,
  tokenId: EdgeTokenId,
  splitPluginIds: string[]
): ThunkAction<Promise<void>> {
  const switchString = option.startsWith('split') ? 'split' : option

  switch (switchString) {
    case 'settings': {
      return async (dispatch, getState) => {
        const state = getState()
        const { currencyWallets } = state.core.account
        navigation.navigate('currencySettings', {
          currencyInfo: currencyWallets[walletId].currencyInfo
        })
      }
    }
    case 'manageTokens': {
      return async (dispatch, getState) => {
        navigation.navigate('manageTokens', {
          walletId
        })
      }
    }

    case 'signMessage': {
      return async (dispatch, getState) => {
        navigation.navigate('signMessage', {
          walletId
        })
      }
    }

    case 'rawDelete': {
      return async (dispatch, getState) => {
        const state = getState()
        const { account } = state.core
        account
          .changeWalletStates({ [walletId]: { deleted: true } })
          .catch((error: unknown) => {
            showError(error)
          })
      }
    }
    case 'delete': {
      return async (dispatch, getState) => {
        const state = getState()
        const { account } = state.core
        const { currencyWallets } = state.core.account
        const wallet = currencyWallets[walletId]

        if (Object.values(currencyWallets).length === 1) {
          await Airship.show<'ok' | undefined>(bridge => (
            <ButtonsModal
              bridge={bridge}
              buttons={{ ok: { label: lstrings.string_ok_cap } }}
              title={lstrings.cannot_delete_last_wallet_modal_title}
            >
              <Paragraph>
                {lstrings.cannot_delete_last_wallet_modal_message_part_1}
              </Paragraph>
              <Paragraph>
                {lstrings.cannot_delete_last_wallet_modal_message_part_2}
              </Paragraph>
            </ButtonsModal>
          ))
          return
        }

        const type = wallet.type.replace('wallet:', '')
        let fioAddress = ''

        if (type === 'fio') {
          const engine = state.core.account.currencyWallets[walletId]
          if (engine != null) {
            try {
              const fioAddresses =
                await engine.otherMethods.getFioAddressNames()
              fioAddress = fioAddresses.length > 0 ? fioAddresses[0] : ''
            } catch (e: unknown) {
              fioAddress = ''
            }
          }
        }

        // Determine the modal's additional message
        let additionalMsg: string | undefined
        let tokenCurrencyCode: string | undefined
        if (tokenId == null) {
          if (fioAddress !== '') {
            additionalMsg =
              lstrings.fragmet_wallets_delete_fio_extra_message_mobile
          } else if (Object.keys(wallet.currencyConfig.allTokens).length > 0) {
            additionalMsg = lstrings.fragmet_wallets_delete_eth_extra_message
          }
        } else {
          tokenCurrencyCode = getCurrencyCode(wallet, tokenId)
        }
        // Prompt user for action from modal
        const resolveValue = await dispatch(
          showDeleteWalletModal(walletId, tokenCurrencyCode, additionalMsg)
        )

        // Archive wallet or token if user confirmed action
        if (resolveValue === 'confirm') {
          if (tokenId == null) {
            account
              .changeWalletStates({ [walletId]: { deleted: true } })
              .then(r => {
                logActivity(
                  `Archived Wallet ${account.username} -- ${getWalletName(
                    wallet
                  )} ${wallet.type} ${wallet.id}`
                )
              })
              .catch((error: unknown) => {
                showError(error)
              })

            // Remove loan accounts associated with the wallet
            if (state.loanManager.loanAccounts[walletId] != null) {
              await dispatch(deleteLoanAccount(walletId))
            }
          } else {
            const newlyEnabledTokenIds = wallet.enabledTokenIds.filter(
              id => id !== tokenId
            )
            wallet
              .changeEnabledTokenIds(newlyEnabledTokenIds)
              .then(() => {
                logActivity(
                  `Disable Token: ${getWalletName(wallet)} ${wallet.type} ${
                    wallet.id
                  } ${tokenId}`
                )
              })
              .catch((error: unknown) => {
                showError(error)
              })
          }
        }
      }
    }

    case 'resync': {
      return async dispatch => {
        await dispatch(showResyncWalletModal(walletId))
      }
    }

    case 'split': {
      return async () => {
        navigation.navigate('createWalletSelectCrypto', {
          disableLegacy: true,
          splitPluginIds,
          splitSourceWalletId: walletId
        })
      }
    }
    case 'viewPrivateViewKey': {
      return async (dispatch, getState) => {
        const { account } = getState().core
        const wallet = account.currencyWallets[walletId]
        await showPublicKeysModal(account, wallet, {
          title: lstrings.fragment_wallets_view_private_view_key,
          warningMessage: sprintf(
            lstrings.fragment_wallets_view_private_view_key_warning_s,
            getWalletName(wallet)
          )
        })
      }
    }

    case 'viewXPub': {
      return async (dispatch, getState) => {
        const { account } = getState().core
        const wallet = account.currencyWallets[walletId]
        await showPublicKeysModal(account, wallet, {
          title: lstrings.fragment_wallets_view_xpub,
          pluralTitle: lstrings.fragment_wallets_view_xpubs,
          // The core marks unnamed text as secret, since it can hold a private
          // view key. Wallets with one use `viewPrivateViewKey` instead:
          unstructuredIsPublic: true
        })
      }
    }

    case 'exportWalletTransactions': {
      return async (dispatch, getState) => {
        const state = getState()
        const { currencyWallets } = state.core.account
        const wallet = currencyWallets[walletId]
        navigation.navigate('transactionsExport', {
          sourceWallet: wallet,
          tokenId
        })
      }
    }

    case 'viewInExplorer': {
      return async (dispatch, getState) => {
        const state = getState()
        const wallet = state.core.account.currencyWallets[walletId]
        const addresses = await wallet.getAddresses({ tokenId: null })
        const publicAddress = addresses[0]?.publicAddress
        if (publicAddress == null || publicAddress === '') {
          throw new Error(lstrings.wallet_menu_explorer_no_address_error)
        }
        if (isUncreatedHederaAccount(wallet.currencyInfo, publicAddress)) {
          await Airship.show<'ok' | undefined>(bridge => (
            <ButtonsModal
              bridge={bridge}
              title={lstrings.wallet_menu_explorer_no_account_title}
              message={lstrings.wallet_menu_explorer_no_account_message}
              buttons={{ ok: { label: lstrings.string_ok } }}
            />
          ))
          return
        }
        await Linking.openURL(
          sprintf(wallet.currencyInfo.addressExplorer, publicAddress)
        )
      }
    }

    case 'getSeed': {
      return async (dispatch, getState) => {
        const state = getState()
        const { account } = state.core
        const { currencyWallets } = account
        const wallet = currencyWallets[walletId]

        const passwordValid =
          (await dispatch(
            validatePassword({
              title: lstrings.fragment_wallets_get_seed_title,
              submitLabel: lstrings.fragment_wallets_get_seed_wallet,
              warningMessage: lstrings.fragment_wallets_get_seed_warning_message
            })
          )) != null

        if (passwordValid) {
          const { name, id, type } = wallet
          logActivity(
            `Show Master Private Key: ${account.username} -- ${
              name ?? ''
            } -- ${type} -- ${id}`
          )
          const privateKey = await account.getDisplayPrivateKey(wallet.id)

          const buttonPressed = await Airship.show<'copy' | 'ok' | undefined>(
            bridge => (
              <ButtonsModal
                title={lstrings.fragment_wallets_get_seed_wallet}
                bridge={bridge}
                message={privateKey}
                buttons={{
                  ok: { label: lstrings.string_ok_cap },
                  copy: { label: lstrings.fragment_wallets_copy_seed }
                }}
              />
            )
          )
          if (buttonPressed === 'copy') {
            logActivity(
              `Copy Master Private Key: ${account.username} -- ${
                name ?? ''
              } -- ${type} -- ${id}`
            )
            await copySensitiveText(privateKey)
            showToast(lstrings.fragment_wallets_copied_seed_clears)
          }
        }
      }
    }

    case 'getRawKeys': {
      return async (dispatch, getState) => {
        const passwordValid =
          (await dispatch(
            validatePassword({
              title: lstrings.fragment_wallets_get_raw_keys_title,
              warningMessage:
                lstrings.fragment_wallets_get_raw_keys_warning_message,
              submitLabel: lstrings.string_get_raw_keys
            })
          )) != null
        if (passwordValid) {
          const state = getState()
          const { account } = state.core

          const rawKeys = await account.getRawPrivateKey(walletId)
          const keys = JSON.stringify(rawKeys, null, 2)
          await Airship.show(bridge => (
            <RawTextModal
              bridge={bridge}
              body={keys}
              title={lstrings.string_raw_keys}
              disableCopy
            />
          ))
        }
      }
    }

    case 'goToParent': {
      return async (dispatch, getState) => {
        navigation.navigate('walletDetails', {
          walletId,
          tokenId: null
        })
      }
    }

    case 'walletSettings': {
      return async (dispatch, getState) => {
        const state = getState()
        const { currencyWallets } = state.core.account
        const wallet = currencyWallets[walletId]

        await Airship.show<WalletSettingsResult | undefined>(bridge => (
          <EditWalletSettingsModal
            bridge={bridge}
            wallet={wallet}
            onNavigate={navigationPath => {
              if (navigationPath === 'currencySettings') {
                navigation.navigate('currencySettings', {
                  currencyInfo: wallet.currencyInfo
                })
              }
            }}
          />
        ))
      }
    }

    case 'togglePause': {
      return async (dispatch, getState) => {
        const state = getState()
        const { account } = state.core
        await dispatch(toggleUserPausedWallet(account, walletId))
      }
    }

    default:
      return async () => {}
  }
}

/**
 * Hedera engines report `0.0.<public key>` as the address until an account
 * exists on chain, then switch to the numeric `shard.realm.num` id.
 * Explorers only accept the numeric id.
 */
function isUncreatedHederaAccount(
  currencyInfo: EdgeCurrencyInfo,
  publicAddress: string
): boolean {
  return (
    HEDERA_PLUGIN_IDS.includes(currencyInfo.pluginId) &&
    !/^\d+\.\d+\.\d+$/.test(publicAddress)
  )
}

async function showPublicKeysModal(
  account: EdgeAccount,
  wallet: EdgeCurrencyWallet,
  opts: {
    title: string
    pluralTitle?: string
    /** Copy free-form text, which has no name, through the plain clipboard. */
    unstructuredIsPublic?: boolean
    warningMessage?: string
  }
): Promise<void> {
  const {
    title,
    pluralTitle = title,
    unstructuredIsPublic = false,
    warningMessage
  } = opts

  // A key can be blank if the plugin never derived it:
  const allParts = await account.getDisplayPublicKeyParts(wallet.id)
  const parts = allParts
    .filter(part => part.value.trim() !== '')
    .map(part =>
      unstructuredIsPublic && part.name === 'unstructured'
        ? { ...part, secret: false }
        : part
    )
  if (parts.length === 0) {
    throw new Error(lstrings.wallet_menu_no_public_keys_error)
  }

  await Airship.show(bridge => (
    <PublicKeysModal
      bridge={bridge}
      parts={parts}
      title={parts.length > 1 ? pluralTitle : title}
      warningMessage={warningMessage}
      xpubExplorer={wallet.currencyInfo.xpubExplorer}
    />
  ))
}
