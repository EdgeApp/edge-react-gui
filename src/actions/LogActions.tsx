import { uncleaner } from 'cleaners'
import type { EdgeDataDump, EdgeTokenMap } from 'edge-core-js'
import * as React from 'react'
import { Platform } from 'react-native'
import {
  getBrand,
  getBuildNumber,
  getDeviceId,
  getVersion
} from 'react-native-device-info'
import { base16, base64 } from 'rfc4648'

import packageJson from '../../package.json'
import { ButtonsModal } from '../components/modals/ButtonsModal'
import { LogsModal } from '../components/modals/LogsModal'
import {
  Airship,
  showError,
  showToast
} from '../components/services/AirshipInstance'
import {
  asActionProgram,
  asActionProgramState
} from '../controllers/action-queue/cleaners'
import type {
  ActionProgram,
  ActionProgramState
} from '../controllers/action-queue/types'
import { lstrings } from '../locales/strings'
import type { ThunkAction } from '../types/reduxTypes'
import { getCurrencyCode } from '../util/CurrencyInfoHelpers'
import { stackOr } from '../util/e2eStack'
import { base58 } from '../util/encoding'
import { clearLogs, logWithType, readLogs } from '../util/logger'
import { getOsVersion } from '../util/rnUtils'
import { getExchangeRateCacheDump } from './ExchangeRateActions'

/**
 * Where log uploads go: the saved test stack's logs server, else production.
 * A function, not a constant, because the saved stack is read asynchronously
 * from the app's documents. It is read once per launch, so every upload goes
 * to this launch's stack until the app restarts.
 */
export async function logsUri(): Promise<string> {
  const [server] = await stackOr('logs', ['https://logs1.edge.app'])
  return `${server}/v1/log/`
}

// The logs server answers 400 with this body when a log is dated more than
// five minutes away from its own clock:
const LOGS_CLOCK_REFUSAL = 'Time Out of Sync'

/**
 * The logs server refused an upload because the device clock is wrong. The
 * message is ready to show to the user as-is.
 */
export class LogsClockError extends Error {
  constructor() {
    super(lstrings.settings_modal_send_logs_clock_error)
    this.name = 'LogsClockError'
  }
}

export interface MultiLogOutput {
  activity: LogOutput
  info: LogOutput
}

export interface LogOutput {
  isoDate: string
  uniqueId: string
  userMessage: string
  deviceInfo: string
  appVersion: string
  OS: string
  acctRepoId?: string
  accounts: Accounts[]
  loggedInUser?: LoggedInUser
  data: string
}

interface Accounts {
  /** This is really the "loginId", not the "userId" username hash. */
  userId: string

  username: string
}

interface LoggedInUser {
  /** This is really the "loginId", not the "userId" username hash. */
  userId: string

  userName: string
  wallets: WalletData[]
  actions: ActionData[]
}

interface WalletData {
  created?: string
  currencyCode?: string
  customTokens?: EdgeTokenMap
  imported?: boolean
  repoId?: string
  pluginDump?: EdgeDataDump
}

// Modeled from ActionQueueItem type but separate in order to avoid
// be explicit about what information is shared.
interface ActionData {
  program: ActionProgram
  state: ActionProgramState
}

export function showSendLogsModal(): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const state = getState()
    const { isConnected } = state.network
    if (!isConnected) {
      showError(lstrings.network_alert_title)
      return
    }
    const logs = await dispatch(getLogOutput())
    await Airship.show(bridge => <LogsModal bridge={bridge} logs={logs} />)
  }
}

export function showClearLogsModal(): ThunkAction<Promise<void>> {
  return async (dispatch, _getState) => {
    Airship.show<string | number | undefined>(bridge => (
      <ButtonsModal
        bridge={bridge}
        title={lstrings.settings_button_clear_logs}
        message={lstrings.settings_modal_clear_logs_message}
        buttons={{
          yes: {
            label: 'Clear',
            type: 'secondary',
            onPress: async () => {
              await clearAllLogs()
              showToast(lstrings.settings_modal_clear_logs_success)
              return true
            }
          },
          no: {
            label: 'Cancel',
            type: 'tertiary'
          }
        }}
      />
    )).catch((error: unknown) => {
      showError(error)
    })
  }
}

export async function clearAllLogs(): Promise<void> {
  await clearLogs('activity')
  await logWithType('activity', 'CLEARED ACTIVITY LOGS')
  await clearLogs('info')
  await logWithType('info', 'CLEARED INFO LOGS')
}

export function getLogOutput(): ThunkAction<Promise<MultiLogOutput>> {
  return async (dispatch, getState) => {
    const id = Math.floor(Math.random() * 0xffffff).toString(16)
    const infoId = id + '_info'
    const activityId = id + '_activity'

    const logOutput: LogOutput = {
      isoDate: new Date().toISOString(),
      uniqueId: infoId,
      userMessage: '',
      deviceInfo: `${getBrand()} ${getDeviceId()}`,
      appVersion: packageJson.version,
      OS: `${Platform.OS} ${getOsVersion()}`,
      accounts: [],
      data: ''
    }

    const activityOutput: LogOutput = { ...logOutput }
    activityOutput.uniqueId = activityId

    const state = getState()
    const { actionQueue, core } = state
    const { account, context } = core

    if (context != null) {
      // Get local accounts
      for (const user of context.localUsers) {
        logOutput.accounts.push({
          userId: base64.stringify(base58.parse(user.loginId)),
          username: user.username ?? '<undefined>'
        })
      }
    }

    if (account.loggedIn) {
      const { currencyWallets, rootLoginId, username } = account
      const { actionQueueMap } = actionQueue

      const { syncKey } = await account.getRawPrivateKey(account.id)

      logOutput.loggedInUser = {
        userId: base64.stringify(base58.parse(rootLoginId)),
        userName: username ?? '<undefined>',
        wallets: [],
        actions: []
      }
      logOutput.acctRepoId = getRepoId(syncKey)
      logOutput.data += '***Account Wallet Summary***\n'

      //
      // Wallet Data
      //

      for (const walletId of Object.keys(currencyWallets)) {
        // Wallet TX summary
        const wallet = currencyWallets[walletId]
        const { enabledTokenIds } = wallet
        const tokenIds = [null, ...enabledTokenIds]
        for (const tokenId of tokenIds) {
          try {
            const txs = await wallet.getNumTransactions({ tokenId })
            const currencyCode = getCurrencyCode(wallet, tokenId)
            logOutput.data += `${currencyCode}: ${txs} txs\n`
          } catch (e) {
            logOutput.data += `Error checking tokenId ${tokenId} in wallet ${
              wallet.id
            }: ${String(e)}`
          }
        }
        const { imported, syncKey } = await account.getRawPrivateKey(wallet.id)

        // Wallet info
        if (wallet != null && logOutput.loggedInUser != null) {
          const currencyCode = wallet.currencyInfo.currencyCode ?? ''
          logOutput.loggedInUser.wallets.push({
            created: wallet.created?.toISOString(),
            currencyCode,
            customTokens: wallet.currencyConfig.customTokens,
            imported,
            repoId: getRepoId(syncKey),
            pluginDump: await wallet.dumpData().catch((error: unknown) => ({
              walletId: wallet.id,
              walletType: wallet.type,
              data: { dumpError: { message: String(error) } }
            }))
          })
        }
      }

      //
      // Action Data
      //

      for (const actionQueueItem of Object.values(actionQueueMap)) {
        const actionData = {
          program: uncleaner(asActionProgram)(actionQueueItem.program),
          state: uncleaner(asActionProgramState)(actionQueueItem.state)
        }
        logOutput.loggedInUser.actions.push(actionData)
      }
    }

    logOutput.data += `App version: ${packageJson.version}
App build: ${getVersion()}.${getBuildNumber()}
os: ${Platform.OS} ${Platform.Version}
device: ${getBrand()} ${getDeviceId()}
`

    // Include the current exchange-rate cache, so support can see which
    // rate pairs the app is subscribed to and which rates it actually has:
    const rateCache = getExchangeRateCacheDump()
    logOutput.data += `***Exchange Rate Cache***\n${
      rateCache == null ? 'not loaded' : JSON.stringify(rateCache)
    }\n`

    // Get activity logs
    const activityLogs = await readLogs('activity')
    activityOutput.data += activityLogs ?? ''

    // Get info logs
    const infoLogs = await readLogs('info')
    logOutput.data += infoLogs ?? ''

    return { activity: activityOutput, info: logOutput }
  }
}

function getRepoId(key: string): string {
  if (typeof key === 'string') {
    return base16.stringify(base64.parse(key)).toLowerCase()
  }

  return 'Invalid syncKey type'
}

export const sendLogs = async (
  logs: LogOutput,
  underDuress: boolean
): Promise<void> => {
  console.log('====== SENDING LOGS REQUEST ======')

  if (underDuress) {
    logs.userMessage += ' (DURESS MODE)'
  }

  // TEMPORARY, for the sync check on paul/upgradeNativesPhoneTest only: a
  // message that is an address sends the logs there, not to production.
  const target = /^https:\/\/[a-z0-9.-]+\.edgetest\.co$/.exec(
    logs.userMessage.trim().toLowerCase()
  )
  const uri = target != null ? `${target[0]}/v1/log/` : await logsUri()
  await fetch(uri, {
    method: 'PUT',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(logs)
  })
    .then(async response => {
      if (!response.ok) {
        const text = await response.text()
        if (response.status === 400 && text.trim() === LOGS_CLOCK_REFUSAL) {
          throw new LogsClockError()
        }
        throw Error(`${uri} returned status ${response.status}`)
      }
      console.log(`====== SENDING LOGS SUCCESS ======`, response)
      return response
    })
    .catch((error: unknown) => {
      console.log(`====== SENDING LOGS FAILURE ======`, uri, error)
      throw error
    })
}
