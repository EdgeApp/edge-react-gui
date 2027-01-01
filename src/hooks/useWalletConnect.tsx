import '@walletconnect/react-native-compat'

import type { SessionTypes } from '@walletconnect/types'
import {
  buildApprovedNamespaces,
  getSdkError,
  parseUri
} from '@walletconnect/utils'
import type { Web3WalletTypes } from '@walletconnect/web3wallet'
import type { Web3Wallet } from '@walletconnect/web3wallet/dist/types/client'
import type { EdgeCurrencyWallet, JsonObject } from 'edge-core-js'
import * as React from 'react'
import { sprintf } from 'sprintf-js'

import { pickDAppIconUri } from '../components/icons/DAppIcon'
import { FlashNotification } from '../components/navigation/FlashNotification'
import { Airship } from '../components/services/AirshipInstance'
import { SPECIAL_CURRENCY_INFO } from '../constants/WalletAndCurrencyConstants'
import { lstrings } from '../locales/strings'
import { useSelector } from '../types/reactRedux'
import type { WalletConnectChainId, WcConnectionInfo } from '../types/types'
import { getWalletName } from '../util/CurrencyWalletHelpers'
import { runWithTimeout, unixToLocaleDateTime } from '../util/utils'
import {
  forgetSessionWallet,
  readActiveSessionWallets,
  rememberSessionWallet,
  type SessionWallets
} from '../util/walletConnectSessionStore'
import { useHandler } from './useHandler'
import { useWatch } from './useWatch'

export const UNSUPPORTED_WC_VERSION = 'UNSUPPORTED_WC_VERSION'

interface WalletConnect {
  getActiveSessions: () => Promise<WcConnectionInfo[]>
  initSession: (uri: string) => Promise<Web3WalletTypes.SessionProposal>
  approveSession: (
    proposal: Web3WalletTypes.SessionProposal,
    walletId: string
  ) => Promise<void>
  rejectSession: (proposal: Web3WalletTypes.SessionProposal) => Promise<void>
  disconnectSession: (topic: string) => Promise<void>
  approveRequest: (
    topic: string,
    requestId: number,
    result: JsonObject | string
  ) => Promise<void>
  rejectRequest: (topic: string, requestId: number) => Promise<void>
}

export const walletConnectClient: { client: Web3Wallet | undefined } = {
  client: undefined
}

export const getClient = async (): Promise<Web3Wallet> => {
  if (walletConnectClient.client != null) return walletConnectClient.client
  return await new Promise(resolve => waitingClients.push(resolve))
}

export const waitingClients: Array<(client: Web3Wallet) => void> = []

/**
 * Access Wallet Connect
 */
export function useWalletConnect(): WalletConnect {
  const account = useSelector(state => state.core.account)
  const currencyWallets = useWatch(account, 'currencyWallets')

  // Utils
  const parseConnection = (
    session: SessionTypes.Struct,
    walletId: string
  ): WcConnectionInfo => {
    const { date, time } = unixToLocaleDateTime(session.expiry)
    const expiration = `${date} at ${time}`
    const connection = {
      dAppName: session.peer.metadata.name,
      dAppUrl: session.peer.metadata.url,
      expiration,
      walletName: getWalletName(currencyWallets[walletId]),
      walletId,
      uri: session.topic,
      icon: pickDAppIconUri(session.peer.metadata.icons)
    }
    return connection
  }

  // API
  const getActiveSessions = useHandler(async () => {
    const client = await getClient()
    const connections: WcConnectionInfo[] = []
    const sessions = client.getActiveSessions()
    const sessionWallets = await readActiveSessionWallets(account, () =>
      Object.keys(client.getActiveSessions())
    )
    const accountsLookup = makeAccountsLookup(currencyWallets)
    for (const sessionName of Object.keys(sessions)) {
      const session = sessions[sessionName]
      const walletId = await resolveSessionWalletId(
        session,
        sessionWallets,
        accountsLookup
      )
      if (walletId == null || currencyWallets[walletId] == null) continue

      const connection = parseConnection(session, walletId)
      connections.push(connection)
    }
    return connections
  })

  const initSession = useHandler(
    async (uri: string): Promise<Web3WalletTypes.SessionProposal> => {
      const client = await getClient()

      const parsedUri = parseUri(uri)
      if (parsedUri.version !== 2) {
        throw new Error(UNSUPPORTED_WC_VERSION)
      }

      // The timeout rejects without telling the promise inside it, so the
      // listener is removed out here:
      let removeListener = (): void => {}
      try {
        return await runWithTimeout(
          new Promise<Web3WalletTypes.SessionProposal>((resolve, reject) => {
            const handleProposal = (
              proposal: Web3WalletTypes.SessionProposal
            ): void => {
              // The client emits the proposals of every pairing, so wait for
              // the one that arrived on this link's topic. The history holds
              // that topic, and `pairingTopic` is only what the proposal says:
              const record = client.core.history.records.get(proposal.id)
              if (record?.topic === parsedUri.topic) {
                resolve(proposal)
              }
            }
            // `pair` can emit a stored proposal, so listen before calling it:
            client.on('session_proposal', handleProposal)
            removeListener = () => {
              client.off('session_proposal', handleProposal)
            }
            client.core.pairing
              .pair({ uri, activatePairing: true })
              .catch((error: unknown) => {
                reject(error)
              })
          }),
          20000
        )
      } finally {
        removeListener()
      }
    }
  )

  const approveSession = useHandler(
    async (proposal: Web3WalletTypes.SessionProposal, walletId: string) => {
      const client = await getClient()

      const wallet = currencyWallets[walletId]
      if (wallet == null) return

      const chainId =
        SPECIAL_CURRENCY_INFO[wallet.currencyInfo.pluginId]
          .walletConnectV2ChainId
      if (chainId == null) return

      // Returning here would let the caller report a connection that never
      // happened and leave the dapp waiting on an unanswered proposal.
      const address = await getWalletConnectAddress(wallet)
      if (address == null) {
        throw new Error('Wallet has no address to connect')
      }

      const supportedNamespaces = getSupportedNamespaces(chainId, address)

      // Check that we support all required methods. A dapp can require a
      // namespace this wallet does not serve at all, in which case there is
      // nothing to compare here and `buildApprovedNamespaces` below rejects
      // the proposal on its own.
      const requiredNamespace =
        proposal.params.requiredNamespaces[chainId.namespace]
      if (requiredNamespace != null) {
        const unsupportedMethods = requiredNamespace.methods.filter(method => {
          return !supportedNamespaces[chainId.namespace].methods.includes(
            method
          )
        })
        if (unsupportedMethods.length > 0) {
          throw new Error(
            `Required methods unimplemented: ${unsupportedMethods.join(',')}`
          )
        }
      }

      const session = await runWithTimeout(
        client.approveSession({
          id: proposal.id,
          namespaces: buildApprovedNamespaces({
            proposal: proposal.params,
            supportedNamespaces
          })
        }),
        20000
      )
      // The session is live from here on, so a failed write must not surface
      // as a failed connection: the caller would reject a proposal the dapp
      // already holds. Without the stored mapping, requests still resolve by
      // the session's address.
      await rememberSessionWallet(account, session.topic, walletId).catch(
        (error: unknown) => {
          console.log(
            'walletConnect rememberSessionWallet error',
            String(error)
          )
        }
      )
    }
  )

  const rejectSession = useHandler(
    async (proposal: Web3WalletTypes.SessionProposal): Promise<void> => {
      const client = await getClient()
      await client
        .rejectSession({
          id: proposal.id,
          reason: getSdkError('USER_REJECTED')
        })
        .catch((e: unknown) => {
          console.log('walletConnect rejectSession error', String(e))
        })
    }
  )

  const disconnectSession = useHandler(async (topic: string): Promise<void> => {
    const client = await getClient()
    const sessions = client.getActiveSessions()
    const session = sessions[topic]
    const dAppName =
      session?.peer.metadata.name ?? lstrings.wc_smartcontract_dapp

    // In testing, this method is pretty unreliable. May be worth replacing with something more manual.
    await runWithTimeout(
      client.disconnectSession({
        topic,
        reason: getSdkError('USER_DISCONNECTED')
      }),
      10000
    )
    // The session is already gone, so a failed write must not surface as a
    // failed disconnect. A leftover entry is pruned on the next read.
    await forgetSessionWallet(account, topic).catch((error: unknown) => {
      console.log('walletConnect forgetSessionWallet error', String(error))
    })
    Airship.show(bridge => (
      <FlashNotification
        bridge={bridge}
        message={sprintf(lstrings.wc_dapp_disconnected, dAppName)}
        onPress={() => {}}
      />
    )).catch((e: unknown) => {
      console.log(e)
    })
  })

  const approveRequest = useHandler(
    async (topic: string, id: number, result: JsonObject | string) => {
      const client = await getClient()
      await client
        .respondSessionRequest({
          topic,
          response: { id, jsonrpc: '2.0', result }
        })
        .catch((e: unknown) => {
          console.log('walletConnect approveRequest error', String(e))
        })
    }
  )

  const rejectRequest = useHandler(async (topic: string, id: number) => {
    const client = await getClient()
    await client
      .respondSessionRequest({
        topic,
        response: {
          id,
          jsonrpc: '2.0',
          error: getSdkError('USER_REJECTED_METHODS')
        }
      })
      .catch((e: unknown) => {
        console.log('walletConnect rejectRequest error', String(e))
      })
  })

  return React.useMemo(
    () => ({
      getActiveSessions,
      initSession,
      approveSession,
      rejectSession,
      disconnectSession,
      approveRequest,
      rejectRequest
    }),
    [
      getActiveSessions,
      initSession,
      approveSession,
      rejectSession,
      disconnectSession,
      approveRequest,
      rejectRequest
    ]
  )
}

// Utilities

/** The shape `buildApprovedNamespaces` expects, keyed by CAIP-2 namespace. */
type SupportedNamespaces = Record<
  string,
  {
    chains: string[]
    methods: string[]
    events: string[]
    accounts: string[]
  }
>

const getSupportedNamespaces = (
  chainId: WalletConnectChainId,
  addr: string
): SupportedNamespaces => {
  const { namespace, reference } = chainId

  let methods: string[]
  let events: string[] = ['chainChanged', 'accountsChanged']
  switch (namespace) {
    case 'eip155':
      methods = [
        'personal_sign',
        'eth_sign',
        'eth_signTypedData',
        'eth_signTypedData_v4',
        'eth_sendTransaction',
        'eth_signTransaction',
        'eth_sendRawTransaction'
      ]
      break

    case 'algorand':
      methods = ['algo_signTxn']
      break
    case 'bip122':
      // Proof of ownership only. `sendTransfer` and `signPsbt` are left out
      // deliberately: the UTXO plugin has no WalletConnect payload parser, so
      // advertising them would accept spend requests Edge cannot serve.
      methods = ['getAccountAddresses', 'signMessage']
      events = ['bip122_addressesChanged']
      break
    case 'cosmos':
      methods = ['cosmos_getAccounts', 'cosmos_signDirect', 'cosmos_signAmino']
  }

  return {
    [namespace]: {
      chains: [`${namespace}:${reference}`],
      methods,
      events,
      accounts: [`${namespace}:${reference}:${addr}`]
    }
  }
}

const getAccounts = async (
  currencyWallets: Record<string, EdgeCurrencyWallet>
): Promise<Map<string, string>> => {
  const map = new Map<string, string>()
  for (const walletId of Object.keys(currencyWallets)) {
    const wallet = currencyWallets[walletId]
    const chainId =
      SPECIAL_CURRENCY_INFO[wallet.currencyInfo.pluginId].walletConnectV2ChainId
    if (chainId == null) continue

    const address = await getWalletConnectAddress(wallet)
    if (address == null) continue

    const account = `${chainId.namespace}:${chainId.reference}:${address}`
    map.set(account, walletId)
  }
  return map
}

/**
 * The address a WalletConnect session advertises for a wallet. Native SegWit is
 * preferred where a chain offers it, since that is the address Edge shows the
 * user as their receive address and therefore the one a verifier expects to see
 * a proof-of-ownership signature against. Every other chain reports a single
 * address and is unaffected.
 */
export const getWalletConnectAddress = async (
  wallet: EdgeCurrencyWallet
): Promise<string | undefined> => {
  const addresses = await wallet.getAddresses({ tokenId: null })
  const address =
    addresses.find(address => address.addressType === 'segwitAddress') ??
    addresses.find(address => address.addressType === 'publicAddress') ??
    addresses[0]
  // A wallet that reports no address cannot take part in a session. Returning
  // undefined keeps it out of the account map instead of throwing, which would
  // take down session listing and request routing for every other wallet.
  return address?.publicAddress
}

/**
 * Defers the account map until a session fails to resolve from the stored
 * mapping, and builds it at most once however many sessions miss. `getAccounts`
 * makes a `getAddresses` bridge call for every WalletConnect-capable wallet, so
 * building it per session costs one round trip per wallet per session.
 */
export const makeAccountsLookup = (
  currencyWallets: Record<string, EdgeCurrencyWallet>
): AccountsLookup => {
  let accounts: Promise<Map<string, string>> | undefined
  return {
    currencyWallets,
    getAccounts: async () => {
      accounts ??= getAccounts(currencyWallets)
      return await accounts
    }
  }
}

export interface AccountsLookup {
  currencyWallets: Record<string, EdgeCurrencyWallet>
  /** The account-to-wallet map, built on first use. */
  getAccounts: () => Promise<Map<string, string>>
}

/**
 * The wallet that approved a session: the remembered mapping first, since it
 * survives receive-address rotation, then the address carried on the session.
 * A remembered wallet the account no longer holds (deleted, or restored from
 * the same keys under a new id) falls through to the address, which still
 * matches the restored wallet.
 */
export const resolveSessionWalletId = async (
  session: SessionTypes.Struct,
  sessionWallets: SessionWallets,
  accountsLookup: AccountsLookup
): Promise<string | undefined> => {
  const remembered = sessionWallets[session.topic]
  if (
    remembered != null &&
    accountsLookup.currencyWallets[remembered] != null
  ) {
    return remembered
  }
  return getWalletIdFromSessionNamespace(
    session.namespaces,
    await accountsLookup.getAccounts()
  )
}

export const getWalletIdFromSessionNamespace = (
  namespaces: SessionTypes.Namespaces,
  accounts: Map<string, string>
): string | undefined => {
  for (const networkName of Object.keys(namespaces)) {
    const [namespace, reference, address] =
      namespaces[networkName].accounts[0].split(':')
    const account = `${namespace}:${reference}:${address}`

    const walletId = accounts.get(account)
    if (walletId != null) return walletId
  }
}
