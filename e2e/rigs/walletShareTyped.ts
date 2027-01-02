import type {
  EdgeE2eContext,
  ReceivedWallet,
  WalletRequester
} from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { PEER_POLL_MS } from './edgeCli'
import { pollUntil, type WaitClock } from './pollUntil'
import { tapFirm, whole } from './tap'
import { waitGone } from './waitGone'
import { literal } from './walletMenu'
import { CLI_NAME, CONFIRM_SLIDE } from './walletShare'

/**
 * A request that names one type of wallet, answered by the phone. The app that
 * asks is the runner's (`ctx.walletRequester`) or the CLI, and both go by
 * `CLI_NAME`. A storage wallet, such as a secrets vault, is one that only the
 * asking app can read.
 */

/** A type of storage wallet that Edge has a name for. */
export const VAULT_TYPE = 'secrets-vault'

/** How long a phone may take to hear what a request asks for, or to share. */
const SHARE_MS = 60000

/** How long a phone waits for the other device before it says so, and a bit. */
const NO_ANSWER_MS = 40000

/** The screens' texts (`en_US.ts`). */
export const CONNECT_TITLE = `Connecting to ${CLI_NAME}`
export const NO_ANSWER = 'The other device is not answering.'
export const TRY_AGAIN = 'Try again'
export const NEW_WALLET = 'New'
export const CREATED_LATER = 'Created when you share'
export const FULL_ACCESS = 'Full access'
export const STORAGE_WARNING = `${CLI_NAME} will be able to read and change everything in these.`

/** The names the app has for one type of storage wallet. */
export interface StorageTexts {
  /** The picker's title. */
  select: string
  /** The row that creates one, and the title of the sheet that names it. */
  create: string
}

export const VAULT_TEXTS: StorageTexts = {
  select: `Share secrets vaults with ${CLI_NAME}`,
  create: 'Create a new secrets vault'
}

/** The texts for a type that Edge has no name for, which it quotes. */
export const quotedTexts = (walletType: string): StorageTexts => ({
  select: `Share "${walletType}" with ${CLI_NAME}`,
  create: `Create a new "${walletType}"`
})

/** A storage wallet's row in the picker. */
export const storageRow = (name: string): { id: string } => ({
  id: literal(`storageShareSelectRow_${name}`)
})

/** Waits until the phone knows what is asked, and its picker rests. */
export async function waitForPicker(
  ctx: EdgeE2eContext,
  title: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({ text: literal(title), timeout: SHARE_MS })
  await device.waitForAnimationToEnd({})
}

/** In the picker, opens the sheet that names a new wallet, and types a name. */
export async function typeStorageName(
  ctx: EdgeE2eContext,
  texts: StorageTexts,
  name: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: literal(texts.create) })
  // The sheet suggests a name:
  await tapFirm(device, { id: 'textInputModal.clearIcon' })
  await device.inputText({ text: name })
}

/** On that sheet, adds the wallet to the picker, which then has it chosen. */
export async function addStorageWallet(
  ctx: EdgeE2eContext,
  name: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: whole('Create') })
  await waitGone(ctx, { id: 'textInputModal.textInput' }, role)
  await device.assertVisible({
    ...storageRow(name),
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.waitForAnimationToEnd({})
}

/** Names a new wallet and adds it to the picker. */
export async function createStorageWallet(
  ctx: EdgeE2eContext,
  texts: StorageTexts,
  name: string,
  role?: string
): Promise<void> {
  await typeStorageName(ctx, texts, name, role)
  await addStorageWallet(ctx, name, role)
}

/** Goes on from the picker of storage wallets to the confirmation. */
export async function confirmStorage(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: whole('Next') })
  await device.assertVisible({ text: CONFIRM_SLIDE, timeout: SHARE_MS })
  await device.waitForAnimationToEnd({})
}

/** Waits for the phone to say that nobody answers. */
export async function waitForNoAnswer(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({ text: NO_ANSWER, timeout: NO_ANSWER_MS })
  await device.waitForAnimationToEnd({})
}

/** Waits for what the phone shared, which must be these, by type and name. */
export async function waitForStorage(
  requester: WalletRequester,
  walletType: string,
  names: string[],
  clock?: WaitClock
): Promise<ReceivedWallet[]> {
  const wallets = await pollUntil(
    async () => requester.received(),
    received => received,
    {
      timeoutMs: SHARE_MS,
      intervalMs: PEER_POLL_MS,
      failure: () => `Nothing was shared in ${SHARE_MS / 1000} s`,
      clock
    }
  )
  const listOf = (rows: Array<{ type: string; name: string }>): string =>
    rows
      .map(({ name, type }) => `${type} "${name}"`)
      .sort()
      .join(', ')
  const is = listOf(wallets)
  const should = listOf(names.map(name => ({ type: walletType, name })))
  if (is !== should)
    throw new CheckpointFailure(`The phone shared ${is}, not ${should}`)
  return wallets
}

/** Fails if the phone has shared anything. */
export function requireNothingShared(requester: WalletRequester): void {
  const wallets = requester.received()
  if (wallets != null)
    throw new CheckpointFailure(
      `The phone shared ${wallets.length} wallets that nobody confirmed`
    )
}
