import type { Disklet } from 'disklet'
import type { EdgeAccount, EdgeContext } from 'edge-core-js/types'
import { combineReducers } from 'redux'

import { showError } from '../components/services/AirshipInstance'
import type { Action } from '../types/reduxTypes'

/** Login dates this device knows, for telling a session from the one before. */
export interface LoginDates {
  /** The latest login for each account on this device, by `loginId`. */
  readonly lastLogins: ReadonlyMap<string, Date>

  /**
   * The login before the current session. `account.lastLogin` cannot answer
   * this, because the core updates it as part of logging in.
   */
  readonly priorLogin?: Date
}

export interface CoreState {
  readonly account: EdgeAccount
  readonly context: EdgeContext
  readonly disklet: Disklet
  readonly loginDates: LoginDates
  readonly otpErrorShown: boolean
  readonly enabledDetectedTokens: Record<string, string[]>
}

const flowHack: any = {}
const defaultContext: EdgeContext = flowHack
const defaultDisklet: Disklet = flowHack

const accountHack: any = {
  allKeys: [],
  activeWalletIds: [],
  currencyConfig: {},
  currencyWallets: {},
  rootLoginId: '',
  username: '',
  watch: () => () => {}
}
export const defaultAccount: EdgeAccount = accountHack

export const core = combineReducers<CoreState, Action>({
  account(state: EdgeAccount = defaultAccount, action: Action): EdgeAccount {
    switch (action.type) {
      case 'LOGIN':
        return action.data.account
      case 'LOGOUT':
        return defaultAccount
      default:
        return state
    }
  },

  context(state: EdgeContext = defaultContext, action: Action): EdgeContext {
    return action.type === 'CORE/CONTEXT/ADD_CONTEXT'
      ? action.data.context
      : state
  },

  disklet(state: Disklet = defaultDisklet, action: Action): Disklet {
    return action.type === 'CORE/CONTEXT/ADD_CONTEXT'
      ? action.data.disklet
      : state
  },

  loginDates(
    state: LoginDates = { lastLogins: new Map() },
    action: Action
  ): LoginDates {
    switch (action.type) {
      case 'CORE/CONTEXT/ADD_CONTEXT': {
        const lastLogins = new Map<string, Date>()
        for (const { lastLogin, loginId } of action.data.context.localUsers) {
          if (lastLogin != null) lastLogins.set(loginId, lastLogin)
        }
        return { lastLogins }
      }
      case 'LOGIN': {
        const { lastLogin, rootLoginId } = action.data.account
        return {
          lastLogins: new Map(state.lastLogins).set(rootLoginId, lastLogin),
          priorLogin: state.lastLogins.get(rootLoginId)
        }
      }
      case 'LOGOUT':
        return { lastLogins: state.lastLogins }
      default:
        return state
    }
  },

  otpErrorShown(state: boolean = false, action: Action): boolean {
    switch (action.type) {
      case 'OTP_ERROR_SHOWN':
        return true
      case 'LOGOUT':
        return false
      default:
        return state
    }
  },

  enabledDetectedTokens(
    state: Record<string, string[]> = {},
    action: Action
  ): Record<string, string[]> {
    switch (action.type) {
      case 'CORE/NEW_TOKENS': {
        const newState = { ...state }
        const { walletId, enablingTokenIds } = action.data

        if (enablingTokenIds.length === 0)
          showError(
            `enabledDetectedTokens: Received empty tokens array for ${walletId}`
          )

        if (newState[walletId] != null) {
          // Merge token arrays
          newState[walletId] = Array.from(
            new Set([...newState[walletId], ...enablingTokenIds])
          )
        } else {
          newState[walletId] = enablingTokenIds
        }

        return newState
      }
      case 'CORE/DISMISS_NEW_TOKENS': {
        // Clear out the new tokens array for this wallet
        const { [action.data.walletId]: _, ...newState } = state
        return newState
      }
      default:
        return state
    }
  }
})
