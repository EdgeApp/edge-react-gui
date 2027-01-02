import type { EdgeAccount } from 'edge-core-js'
import * as React from 'react'
import { Keyboard } from 'react-native'

import { TextInputModal } from '../components/modals/TextInputModal'
import { lstrings } from '../locales/strings'
import type { Dispatch } from '../types/reduxTypes'
import { getLocalAccountSettings, writeNickname } from './LocalSettingsActions'
import { isLoggedIn, showShareSheet } from './WalletShareSheets'

/** Longer than any keyboard takes to close. */
const KEYBOARD_HIDE_MS = 1000

/**
 * The name this device shows the other party when sharing wallets.
 *
 * Device-local, like the spam filter: another device signed into the same
 * account chooses its own. Empty until the user picks one.
 */
export async function getWalletShareNickname(
  account: EdgeAccount
): Promise<string> {
  const settings = await getLocalAccountSettings(account)
  return settings.nickname
}

/**
 * Lets go of the text field of a modal that has just answered.
 *
 * Android hands the focus of a field that goes away to the next one it finds,
 * which can be the search bar of the wallet list behind, and that opens the
 * search. A modal answers before it slides out, so this comes in time.
 *
 * Resolves once the keyboard is gone. A modal that opens while the keyboard
 * closes takes it to be open, and then stops short of the screen's bottom.
 */
export async function releaseFocus(): Promise<void> {
  if (!Keyboard.isVisible()) {
    Keyboard.dismiss()
    return
  }
  await new Promise<void>(resolve => {
    const finish = (): void => {
      clearTimeout(timer)
      subscription.remove()
      resolve()
    }
    const subscription = Keyboard.addListener('keyboardDidHide', finish)
    // The next step has to come, even if the system never reports this:
    const timer = setTimeout(finish, KEYBOARD_HIDE_MS)
    Keyboard.dismiss()
  })
}

/**
 * Asks for a nickname and saves it. Resolves to the saved name, or undefined
 * if the user backed out or logged out.
 *
 * Blank input is not saved, so dismissing the keyboard on an empty field
 * leaves any previous name alone rather than clearing it.
 */
export async function editWalletShareNickname(
  account: EdgeAccount,
  dispatch: Dispatch,
  initialValue: string
): Promise<string | undefined> {
  const entered = await showShareSheet<string>(account, dispatch, bridge => (
    <TextInputModal
      bridge={bridge}
      title={lstrings.wallet_share_nickname_title}
      inputLabel={lstrings.wallet_share_nickname_hint}
      initialValue={initialValue}
      autoCorrect={false}
      autoCapitalize="words"
      autoFocus
      returnKeyType="done"
      maxLength={64}
    />
  ))
  await releaseFocus()
  if (entered == null) return undefined

  const nickname = entered.trim()
  if (nickname === '') return undefined
  // A logout empties the settings in memory, and this would fill them again:
  if (!isLoggedIn(account, dispatch)) return undefined
  try {
    await writeNickname(account, nickname)
  } catch (error: unknown) {
    if (isLoggedIn(account, dispatch)) throw error
  }
  return isLoggedIn(account, dispatch) ? nickname : undefined
}

/**
 * The nickname, asking for one first if this device has none.
 * Undefined means the user declined or logged out, which abandons whatever
 * needed it.
 */
export async function ensureWalletShareNickname(
  account: EdgeAccount,
  dispatch: Dispatch
): Promise<string | undefined> {
  const nickname = await getWalletShareNickname(account)
  if (!isLoggedIn(account, dispatch)) return undefined
  if (nickname !== '') return nickname
  return await editWalletShareNickname(account, dispatch, '')
}
