import type {
  EdgeAccount,
  EdgeCurrencyInfo,
  EdgeCurrencyWallet,
  EdgePendingWalletShare
} from 'edge-core-js'
import * as React from 'react'

import { ButtonsModal } from '../components/modals/ButtonsModal'
import { StorageShareSelectModal } from '../components/modals/StorageShareSelectModal'
import {
  type WalletShareChoice,
  WalletShareChooserModal
} from '../components/modals/WalletShareChooserModal'
import { WalletShareConfirmModal } from '../components/modals/WalletShareConfirmModal'
import {
  WalletShareConnectModal,
  type WalletShareTarget
} from '../components/modals/WalletShareConnectModal'
import { WalletShareModeModal } from '../components/modals/WalletShareModeModal'
import { WalletShareReceivedModal } from '../components/modals/WalletShareReceivedModal'
import { WalletShareReceiveModal } from '../components/modals/WalletShareReceiveModal'
import { WalletShareSelectModal } from '../components/modals/WalletShareSelectModal'
import type {
  CurrencyShareEntry,
  WalletShareEntry
} from '../components/rows/WalletShareSummaryRow'
import {
  Airship,
  showError,
  showToastSpinner
} from '../components/services/AirshipInstance'
import { lstrings } from '../locales/strings'
import type { WalletShareRequestLink } from '../types/DeepLinkTypes'
import type { Dispatch } from '../types/reduxTypes'
import { parseDeepLink } from '../util/DeepLinkParser'
import { raceTimeout, TIMED_OUT } from '../util/raceTimeout'
import {
  isStorageWalletType,
  makeStorageWallet,
  type StorageWallet
} from '../util/storageWallets'
import { isShareClosedError } from '../util/walletShareErrors'
import { showScanModal } from './ScanActions'
import {
  editWalletShareNickname,
  ensureWalletShareNickname,
  releaseFocus
} from './WalletShareNickname'

/** How long received wallets get to open before the summary goes without them. */
const WALLET_OPEN_MS = 20000

/**
 * False once the user logs out. A logout closes every sheet, and nothing may
 * open over the login screen after that.
 */
const isLoggedIn = (account: EdgeAccount, dispatch: Dispatch): boolean =>
  dispatch((_, getState) => getState().core.account === account)

/**
 * Entry point from the wallet list header: name this device, pick a side,
 * then run it.
 *
 * The nickname is asked for once and remembered, so the chooser is the first
 * thing a returning user sees.
 */
export async function startWalletShare(
  account: EdgeAccount,
  dispatch: Dispatch
): Promise<void> {
  let nickname: string | undefined = await ensureWalletShareNickname(account)
  if (nickname == null) return

  // The chooser doubles as the place to correct the name, so it loops until
  // the user picks a direction or backs out:
  while (true) {
    const name: string = nickname
    const choice = await Airship.show<
      WalletShareChoice | 'editNickname' | undefined
    >(bridge => (
      <WalletShareChooserModal
        bridge={bridge}
        nickname={name}
        onEditNickname={() => {
          bridge.resolve('editNickname')
        }}
      />
    ))
    if (choice === 'editNickname') {
      nickname = (await editWalletShareNickname(account, name)) ?? name
      if (!isLoggedIn(account, dispatch)) return
      continue
    }
    if (choice === 'share') await scanForWalletShare(account, dispatch, name)
    else if (choice === 'receive') await receiveSharedWallets(account, dispatch)
    return
  }
}

/**
 * The sharer scans the recipient's QR. Anything that parses as a share link
 * is routed the same way the side-menu scanner would route it.
 */
async function scanForWalletShare(
  account: EdgeAccount,
  dispatch: Dispatch,
  nickname: string
): Promise<void> {
  const result = await dispatch(
    showScanModal({
      scanModalTitle: lstrings.wallet_share_scan_title,
      textModalTitle: lstrings.wallet_share_scan_text_title,
      textModalHint: lstrings.wallet_share_scan_text_hint,
      textModalAutoFocus: true
    })
  )
  await releaseFocus()
  if (result == null) return

  let link
  try {
    link = parseDeepLink(result)
  } catch {
    showError(lstrings.wallet_share_invalid_link)
    return
  }
  if (link.type === 'walletShareRequest') {
    await shareWalletsToLobby(account, dispatch, link, nickname)
  } else if (link.type === 'walletShareOffer') {
    await acceptOfferedWallets(
      account,
      dispatch,
      link.lobbyId,
      link.displayName
    )
  } else {
    showError(lstrings.wallet_share_invalid_link)
  }
}

/**
 * Answer a `request-wallets` link. If the link has details, ask the other
 * device what it wants first. Cancelling any step abandons the whole flow.
 */
export async function shareWalletsToLobby(
  account: EdgeAccount,
  dispatch: Dispatch,
  link: WalletShareRequestLink,
  ownNickname?: string
): Promise<void> {
  const { displayName: counterpartyName = '', hasDetails, lobbyId } = link

  // A share link opened from outside the share flow still needs a name to
  // send, so ask here when the caller had no chance to:
  const nickname = ownNickname ?? (await ensureWalletShareNickname(account))
  if (nickname == null || !isLoggedIn(account, dispatch)) return
  const names = { displayName: nickname, counterpartyName }

  if (!hasDetails) {
    await shareCurrencyWalletsToLobby(account, dispatch, { lobbyId }, names)
    return
  }

  const target = await Airship.show<WalletShareTarget | undefined>(bridge => (
    <WalletShareConnectModal
      bridge={bridge}
      account={account}
      lobbyId={lobbyId}
      counterpartyName={counterpartyName}
    />
  ))
  if (target == null || !isLoggedIn(account, dispatch)) return
  if (target.kind === 'storage') {
    await shareStorageWalletsToLobby(account, dispatch, target, names)
  } else {
    await shareCurrencyWalletsToLobby(account, dispatch, target, names)
  }
}

/** What each side of a share calls the other. */
interface ShareNames {
  displayName: string
  counterpartyName: string
}

/**
 * Share currency wallets: select → modes → confirm → approve. A request
 * without a type can have any of them.
 */
async function shareCurrencyWalletsToLobby(
  account: EdgeAccount,
  dispatch: Dispatch,
  target: { lobbyId: string; walletType?: string },
  names: ShareNames
): Promise<void> {
  const { lobbyId, walletType } = target
  const { counterpartyName } = names

  const wallets = await Airship.show<EdgeCurrencyWallet[] | undefined>(
    bridge => (
      <WalletShareSelectModal
        bridge={bridge}
        account={account}
        counterpartyName={counterpartyName}
        walletType={walletType}
      />
    )
  )
  await releaseFocus()
  if (wallets == null || wallets.length === 0) return
  if (!isLoggedIn(account, dispatch)) return

  const entries = await Airship.show<CurrencyShareEntry[] | undefined>(
    bridge => <WalletShareModeModal bridge={bridge} wallets={wallets} />
  )
  if (entries == null || !isLoggedIn(account, dispatch)) return

  await confirmWalletShare(
    account,
    dispatch,
    entries,
    counterpartyName,
    async () => {
      await account.approveWalletShare(
        lobbyId,
        entries.map(({ wallet, mode }) => ({ walletId: wallet.id, mode })),
        names
      )
    }
  )
}

/**
 * Share storage wallets of one type: select or name new ones → confirm →
 * create → approve. Nothing is created before the user confirms.
 */
async function shareStorageWalletsToLobby(
  account: EdgeAccount,
  dispatch: Dispatch,
  target: WalletShareTarget,
  names: ShareNames
): Promise<void> {
  const { lobbyId, walletType } = target
  const { counterpartyName } = names

  const wallets = account.allKeys
    .filter(info => info.type === walletType && !info.archived && !info.deleted)
    .map(makeStorageWallet)
  const chosen = await Airship.show<StorageWallet[] | undefined>(bridge => (
    <StorageShareSelectModal
      bridge={bridge}
      walletType={walletType}
      wallets={wallets}
      counterpartyName={counterpartyName}
    />
  ))
  if (chosen == null || chosen.length === 0) return
  if (!isLoggedIn(account, dispatch)) return

  // If sending fails, the next try uses the wallets we have created:
  let createdIds: string[] | undefined
  const newWallets = chosen.filter(wallet => wallet.isNew)

  await confirmWalletShare(
    account,
    dispatch,
    chosen.map(storageWallet => ({ storageWallet })),
    counterpartyName,
    async () => {
      if (createdIds == null && newWallets.length > 0) {
        createdIds = await account.createWallets(
          newWallets.map(({ name }) => ({ walletType, keys: { name } }))
        )
        if (!isLoggedIn(account, dispatch)) return
      }
      const walletIds = [
        ...chosen.filter(wallet => !wallet.isNew).map(wallet => wallet.key),
        ...(createdIds ?? [])
      ]
      await account.approveWalletShare(
        lobbyId,
        walletIds.map(walletId => ({ walletId, mode: 'spend' })),
        names
      )
    }
  )
}

/**
 * The last steps of either kind of share: confirm, then show what was shared.
 */
async function confirmWalletShare(
  account: EdgeAccount,
  dispatch: Dispatch,
  entries: WalletShareEntry[],
  counterpartyName: string,
  onConfirm: () => Promise<void>
): Promise<void> {
  const confirmed = await Airship.show<true | undefined>(bridge => (
    <WalletShareConfirmModal
      bridge={bridge}
      entries={entries}
      counterpartyName={counterpartyName}
      onConfirm={onConfirm}
    />
  ))
  if (confirmed !== true || !isLoggedIn(account, dispatch)) return

  await Airship.show(bridge => (
    <WalletShareReceivedModal
      bridge={bridge}
      variant="shared"
      entries={entries}
      counterpartyName={counterpartyName}
    />
  ))
}

/**
 * Open a `request-wallets` lobby, show its QR, and wait for keys to arrive.
 */
export async function receiveSharedWallets(
  account: EdgeAccount,
  dispatch: Dispatch
): Promise<void> {
  let nickname = await ensureWalletShareNickname(account)
  if (nickname == null) return

  // The name is baked into the QR, so renaming means a fresh lobby:
  while (true) {
    let pending: EdgePendingWalletShare
    try {
      pending = await showToastSpinner(
        lstrings.loading,
        account.requestWalletShare({ displayName: nickname })
      )
    } catch (error: unknown) {
      if (isLoggedIn(account, dispatch)) showError(error)
      return
    }
    const rename = await awaitPendingShare(
      account,
      dispatch,
      pending,
      true,
      nickname
    )
    if (rename == null) return

    // Close the old lobby in the background, so a slow network does not hold
    // up the editor. The lobby expires on its own if this fails:
    let tooLate = false
    pending.cancelRequest().catch((error: unknown) => {
      tooLate = isShareClosedError(error)
    })
    nickname = (await editWalletShareNickname(account, nickname)) ?? nickname

    // Somebody answered first, so their wallets arrive after all:
    if (tooLate) {
      await awaitPendingShare(account, dispatch, pending, false, nickname)
      return
    }
    if (!isLoggedIn(account, dispatch)) return
  }
}

/**
 * Answer a `share-wallets` lobby. The other side chose everything already,
 * so the only question is whether we want the wallets at all.
 */
export async function acceptOfferedWallets(
  account: EdgeAccount,
  dispatch: Dispatch,
  lobbyId: string,
  counterpartyName: string = ''
): Promise<void> {
  const nickname = await ensureWalletShareNickname(account)
  if (nickname == null) return

  const answer = await Airship.show<'accept' | undefined>(bridge => (
    <ButtonsModal
      bridge={bridge}
      title={lstrings.wallet_share_accept_title}
      message={lstrings.wallet_share_accept_body}
      buttons={{ accept: { label: lstrings.wallet_share_accept_button } }}
    />
  ))
  if (answer !== 'accept') return

  let pending: EdgePendingWalletShare
  try {
    pending = await showToastSpinner(
      lstrings.loading,
      account.acceptWalletShare(lobbyId, {
        displayName: nickname,
        counterpartyName
      })
    )
  } catch (error: unknown) {
    if (isLoggedIn(account, dispatch)) showError(error)
    return
  }
  await awaitPendingShare(account, dispatch, pending, false, nickname)
}

/**
 * Wait for a receiving-side share to finish, then show what arrived.
 */
async function awaitPendingShare(
  account: EdgeAccount,
  dispatch: Dispatch,
  pending: EdgePendingWalletShare,
  showQr: boolean,
  nickname: string
): Promise<'editNickname' | undefined> {
  if (!isLoggedIn(account, dispatch)) return undefined
  const walletIds = await Airship.show<string[] | 'editNickname' | undefined>(
    bridge => (
      <WalletShareReceiveModal
        bridge={bridge}
        pending={pending}
        showQr={showQr}
        nickname={nickname}
        onEditNickname={() => {
          bridge.resolve('editNickname')
        }}
      />
    )
  )
  if (walletIds === 'editNickname') return 'editNickname'
  if (walletIds == null || walletIds.length === 0) return undefined

  // Storage wallets never load, and their names come with their keys:
  const receivedIds = new Set(walletIds)
  const storageWallets = new Map<string, StorageWallet>()
  for (const info of account.allKeys) {
    if (receivedIds.has(info.id) && isStorageWalletType(info.type)) {
      storageWallets.set(info.id, makeStorageWallet(info))
    }
  }

  // The keys are attached, but currency wallets take a moment to boot. Wait
  // for them so the list can show real names rather than placeholders:
  const currencyIds = walletIds.filter(id => !storageWallets.has(id))
  const openedWallets =
    currencyIds.length === 0
      ? []
      : await showToastSpinner(
          lstrings.wallet_share_receive_waiting,
          Promise.all(
            currencyIds.map(
              async walletId => await openWallet(account, walletId)
            )
          )
        )
  const walletById = new Map(
    openedWallets.map((wallet, index) => [currencyIds[index], wallet])
  )
  if (!isLoggedIn(account, dispatch)) return undefined

  const modeById = new Map(
    pending.sharedWallets?.map(spec => [spec.walletId, spec.mode])
  )
  const entries: WalletShareEntry[] = []
  const unopenedNames: string[] = []
  for (const walletId of walletIds) {
    const storageWallet = storageWallets.get(walletId)
    if (storageWallet != null) {
      entries.push({ storageWallet })
      continue
    }
    const wallet = walletById.get(walletId)
    if (wallet == null) {
      unopenedNames.push(getWalletTypeName(account, walletId))
      continue
    }
    entries.push({
      wallet,
      mode: modeById.get(walletId) ?? (wallet.canSign ? 'spend' : 'viewOnly')
    })
  }

  await Airship.show(bridge => (
    <WalletShareReceivedModal
      bridge={bridge}
      entries={entries}
      unopenedNames={unopenedNames}
      counterpartyName={pending.counterpartyName ?? ''}
    />
  ))
  return undefined
}

/**
 * Waits for a received wallet to open. Answers undefined if it fails to, or
 * takes too long, so that one wallet cannot hold up the others.
 */
async function openWallet(
  account: EdgeAccount,
  walletId: string
): Promise<EdgeCurrencyWallet | undefined> {
  // Core never opens a wallet whose type has no plugin here:
  const type = getWalletType(account, walletId)
  if (type != null && findCurrencyInfo(account, type) == null) return

  try {
    const wallet = await raceTimeout(
      account.waitForCurrencyWallet(walletId),
      WALLET_OPEN_MS
    )
    if (wallet !== TIMED_OUT) return wallet
  } catch (error: unknown) {
    // The summary names this wallet, and the log says what happened to it:
    console.warn('A received wallet failed to open:', error)
  }
}

/** The currency of a wallet that has no wallet object to ask. */
function getWalletTypeName(account: EdgeAccount, walletId: string): string {
  const type = getWalletType(account, walletId)
  if (type == null) return walletId
  return (
    findCurrencyInfo(account, type)?.displayName ?? type.replace(/^wallet:/, '')
  )
}

const getWalletType = (
  account: EdgeAccount,
  walletId: string
): string | undefined =>
  account.allKeys.find(info => info.id === walletId)?.type

const findCurrencyInfo = (
  account: EdgeAccount,
  walletType: string
): EdgeCurrencyInfo | undefined =>
  Object.values(account.currencyConfig).find(
    ({ currencyInfo }) => currencyInfo.walletType === walletType
  )?.currencyInfo
