import type {
  EdgeAccount,
  EdgeCurrencyWallet,
  EdgePendingWalletShare,
  EdgeWalletShareSpec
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
import type { WalletShareEntry } from '../components/rows/WalletShareSummaryRow'
import {
  Airship,
  showError,
  showToastSpinner
} from '../components/services/AirshipInstance'
import { lstrings } from '../locales/strings'
import type { WalletShareRequestLink } from '../types/DeepLinkTypes'
import type { Dispatch } from '../types/reduxTypes'
import { parseDeepLink } from '../util/DeepLinkParser'
import {
  isStorageWalletType,
  makeStorageWallet,
  type StorageWallet
} from '../util/storageWallets'
import { showScanModal } from './ScanActions'
import {
  editWalletShareNickname,
  ensureWalletShareNickname,
  releaseFocus
} from './WalletShareNickname'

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
      continue
    }
    if (choice === 'share') await scanForWalletShare(account, dispatch, name)
    else if (choice === 'receive') await receiveSharedWallets(account)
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
    await shareWalletsToLobby(account, link, nickname)
  } else if (link.type === 'walletShareOffer') {
    await acceptOfferedWallets(account, link.lobbyId, link.displayName)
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
  link: WalletShareRequestLink,
  ownNickname?: string
): Promise<void> {
  const { displayName: counterpartyName = '', hasDetails, lobbyId } = link

  // A share link opened from outside the share flow still needs a name to
  // send, so ask here when the caller had no chance to:
  const nickname = ownNickname ?? (await ensureWalletShareNickname(account))
  if (nickname == null) return
  const names = { displayName: nickname, counterpartyName }

  if (!hasDetails) {
    await shareCurrencyWalletsToLobby(account, { lobbyId }, names)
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
  if (target == null) return
  if (target.kind === 'storage') {
    await shareStorageWalletsToLobby(account, target, names)
  } else {
    await shareCurrencyWalletsToLobby(account, target, names)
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

  const specs = await Airship.show<EdgeWalletShareSpec[] | undefined>(
    bridge => <WalletShareModeModal bridge={bridge} wallets={wallets} />
  )
  if (specs == null) return

  const modeById = new Map(specs.map(spec => [spec.walletId, spec.mode]))
  const entries = wallets.map(
    (wallet): WalletShareEntry => ({
      wallet,
      mode: modeById.get(wallet.id) ?? 'viewOnly'
    })
  )
  await confirmWalletShare(entries, counterpartyName, async () => {
    await account.approveWalletShare(lobbyId, specs, names)
  })
}

/**
 * Share storage wallets of one type: select or name new ones → confirm →
 * create → approve. Nothing is created before the user confirms.
 */
async function shareStorageWalletsToLobby(
  account: EdgeAccount,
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

  // If sending fails, the next try uses the wallets we have created:
  let createdIds: string[] | undefined
  const newWallets = chosen.filter(wallet => wallet.isNew)

  await confirmWalletShare(
    chosen.map(storageWallet => ({ storageWallet })),
    counterpartyName,
    async () => {
      if (createdIds == null && newWallets.length > 0) {
        createdIds = await account.createWallets(
          newWallets.map(({ name }) => ({ walletType, keys: { name } }))
        )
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
  if (confirmed !== true) return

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
  account: EdgeAccount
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
      showError(error)
      return
    }
    const rename = await awaitPendingShare(account, pending, true, nickname)
    if (rename == null) return

    // Close the old lobby in the background, so a slow network does not hold
    // up the editor. The lobby expires on its own if this fails:
    pending.cancelRequest().catch(() => {})
    nickname = (await editWalletShareNickname(account, nickname)) ?? nickname
  }
}

/**
 * Answer a `share-wallets` lobby. The other side chose everything already,
 * so the only question is whether we want the wallets at all.
 */
export async function acceptOfferedWallets(
  account: EdgeAccount,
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
    showError(error)
    return
  }
  await awaitPendingShare(account, pending, false, nickname)
}

/**
 * Wait for a receiving-side share to finish, then show what arrived.
 */
async function awaitPendingShare(
  account: EdgeAccount,
  pending: EdgePendingWalletShare,
  showQr: boolean,
  nickname: string
): Promise<'editNickname' | undefined> {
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
  const storageEntries = new Map<string, WalletShareEntry>()
  for (const info of account.allKeys) {
    if (walletIds.includes(info.id) && isStorageWalletType(info.type)) {
      storageEntries.set(info.id, { storageWallet: makeStorageWallet(info) })
    }
  }

  // The keys are attached, but currency wallets take a moment to boot. Wait
  // for them so the list can show real names rather than placeholders:
  const modeById = new Map<string, EdgeWalletShareSpec['mode']>()
  for (const spec of pending.sharedWallets ?? []) {
    modeById.set(spec.walletId, spec.mode)
  }
  const entriesPromise = Promise.all(
    walletIds.map(async (walletId): Promise<WalletShareEntry> => {
      const storageEntry = storageEntries.get(walletId)
      if (storageEntry != null) return storageEntry
      const wallet = await account.waitForCurrencyWallet(walletId)
      return {
        wallet,
        mode: modeById.get(walletId) ?? (wallet.canSign ? 'spend' : 'viewOnly')
      }
    })
  )
  const entries =
    storageEntries.size === walletIds.length
      ? await entriesPromise
      : await showToastSpinner(
          lstrings.wallet_share_receive_waiting,
          entriesPromise
        )

  await Airship.show(bridge => (
    <WalletShareReceivedModal
      bridge={bridge}
      entries={entries}
      counterpartyName={pending.counterpartyName ?? ''}
    />
  ))
  return undefined
}
