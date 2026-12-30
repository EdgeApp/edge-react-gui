import { FIRST_PAIRING_ISSUE, walletConnectLinkOf } from '../core/appLinks'
import type { EdgeE2eContext } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  hierarchyTexts,
  isCommandFailure
} from '../core/device'
import { dropdownMessages, errorTexts } from '../core/invariants'
import { BlockedError, CheckpointFailure, HarnessError } from '../core/result'
import { messageToSign, newPairingLink } from './dapp'
import { closeErrorDropdown, openAppLink, WC_SETTLE_MS } from './links'
import type { WaitClock } from './pollUntil'
import { screenOf } from './readHierarchy'
import { readUntil } from './readUntil'
import { noBounds, notInHierarchy, tapFirm, tapOneOf } from './tap'

/** What the app says when no proposal comes (`initSession`'s 20 s). */
const PAIRING_TIMEOUT = 'Timeout of 20000ms exceeded'

/**
 * What the app's WalletConnect scene shows while it has no client
 * (`wc_dapp_disconnected`). It then waits for one, with no error, for good.
 */
export const NO_CLIENT = 'WalletConnect disconnected'

/**
 * How much longer the picker or an error is waited for when a link has brought
 * neither: an app that took the link late starts its 20 s late.
 */
const LATE_ERROR_MS = 10000

const LOOK_MS = 1000

/** The title of the wallet picker (`select_wallet`), which the scenes under it lack. */
export const PICKER_TITLE = 'Select Wallet'

/** How long a confirming slide takes: slow, as a finger's. */
const SLIDE_MS = 1200

const SLIDER = 'confirmSliderThumb'

/** The title of the sheet a dapp's request opens (`wc_smartcontract_title`). */
export const REQUEST_SHEET = 'Smart Contract Call'

/** How long a dapp's request may take to reach the phone. */
const REQUEST_MS = 60000

/** What the phone showed in place of the wallet picker. */
interface NoPicker {
  /** The app's own time limit for a proposal ran out: `FIRST_PAIRING_ISSUE`. */
  isTimeout: boolean
  /** The messages of the error dropdowns up. */
  said: string[]
  /** Other error texts. */
  others: string[]
  /** The scene says that the app has no WalletConnect client: `NO_CLIENT`. */
  hasNoClient: boolean
}

/**
 * Waits for the wallet picker, which the app comes to once the dapp's proposal
 * is there. Answers undefined then, else what showed at the timeout's error or
 * at the end.
 */
async function awaitPicker(
  device: EdgeDevice,
  walletName: string,
  waitMs: number,
  clock: WaitClock
): Promise<NoPicker | undefined> {
  const picker = { id: `walletPickerRow.${walletName}.ETH` }
  let last: NoPicker = {
    isTimeout: false,
    said: [],
    others: [],
    hasNoClient: false
  }
  const seen = await readUntil(
    device,
    waitMs,
    tree => {
      const texts = hierarchyTexts(tree)
      // The wallet's name alone proves nothing: the scene the link is opened
      // from may list it too.
      if (
        findInHierarchy(tree, picker) != null ||
        texts.some(text => text.includes(PICKER_TITLE))
      )
        return 'picker'
      last = {
        isTimeout: texts.some(text => text.includes(PAIRING_TIMEOUT)),
        said: dropdownMessages(tree),
        others: errorTexts(tree),
        hasNoClient: texts.some(text => text.includes(NO_CLIENT))
      }
      return last.isTimeout ? 'timeout' : undefined
    },
    LOOK_MS,
    clock
  )
  return seen === 'picker' ? undefined : last
}

/** Why there was no picker, for a failure or a log line. */
function whyNoPicker({ isTimeout, said, others }: NoPicker): string {
  if (isTimeout)
    return `the app gave up with "${PAIRING_TIMEOUT}" (${FIRST_PAIRING_ISSUE})`
  const shown = said.length > 0 ? said : others
  return shown.length > 0
    ? `the app shows ${shown.join(' | ')}`
    : 'the app shows no error'
}

/**
 * Gets a link from the dapp, opens it on the phone, and waits for the picker
 * (`awaitPicker`), and longer when neither it nor an error shows by then. An app
 * that still shows no error, and says it has no WalletConnect client, fails with
 * that as the reason. The scene can say so for a while after the client is
 * there, so not before that. It is no blocked run: the builds hold a project id,
 * so the app's own service is the likelier cause.
 */
async function pairOnce(
  ctx: EdgeE2eContext,
  walletName: string,
  role: string | undefined,
  clock: WaitClock
): Promise<NoPicker | undefined> {
  const { now = Date.now } = clock
  const link = await newPairingLink(ctx, clock)
  let opened: number
  try {
    opened = await openAppLink(
      ctx,
      walletConnectLinkOf(link),
      PICKER_TITLE,
      role,
      clock
    )
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    // Mason quotes the link it could not open, which holds the pairing's key:
    throw new CheckpointFailure('The phone did not open the pairing link')
  }
  const device = ctx.device(role)
  const isQuiet = (missed: NoPicker | undefined): missed is NoPicker =>
    missed != null && !missed.isTimeout && missed.said.length === 0
  const settleMs = opened + WC_SETTLE_MS - now()
  let missed = await awaitPicker(device, walletName, settleMs, clock)
  if (isQuiet(missed)) {
    missed = await awaitPicker(device, walletName, LATE_ERROR_MS, clock)
    if (missed == null)
      ctx.log(`the wallet picker came later than ${WC_SETTLE_MS / 1000} s`)
  }
  if (isQuiet(missed) && missed.others.length === 0 && missed.hasNoClient)
    throw new CheckpointFailure(
      "The app has no WalletConnect client: it could not start one, or its build and the stack's keys hold no WalletConnect project id"
    )
  return missed
}

/**
 * Pairs the phone with the dapp, up to the wallet picker, by one link and no
 * more: the first pairing has to work. The app gives up 20 s after it took the
 * link, so a picker that comes within 35 s of the link in all is taken.
 */
export async function pairFirstTime(
  ctx: EdgeE2eContext,
  walletName: string,
  role?: string,
  clock: WaitClock = {}
): Promise<void> {
  const missed = await pairOnce(ctx, walletName, role, clock)
  if (missed == null) return
  throw new CheckpointFailure(
    `The first WalletConnect pairing brought no wallet picker: ${whyNoPicker(
      missed
    )}`
  )
}

/**
 * Pairs the phone with the dapp, up to the wallet picker, with a second link
 * if the first brings nothing. The first pairing of an app that has been open
 * for more than about 10 s fails most of the time today
 * (`FIRST_PAIRING_ISSUE`), which `pairFirstTime` tests on its own. Once that is
 * fixed, this can be one link too.
 */
export async function pairWithRetry(
  ctx: EdgeE2eContext,
  walletName: string,
  role?: string,
  clock: WaitClock = {}
): Promise<void> {
  const missed = await pairOnce(ctx, walletName, role, clock)
  if (missed == null) return
  ctx.log(`the first pairing failed: ${whyNoPicker(missed)}; a second link`)
  // It stays up until it is closed, and would be taken for the second link's:
  await closeErrorDropdown(ctx, PAIRING_TIMEOUT, role)
  const again = await pairOnce(ctx, walletName, role, clock)
  if (again == null) return
  throw new CheckpointFailure(
    `The second WalletConnect pairing brought no wallet picker either: ${whyNoPicker(
      again
    )}`
  )
}

/** Picks the wallet the dapp gets, in the picker the pairing opens. */
export async function pickWallet(
  ctx: EdgeE2eContext,
  walletName: string,
  role?: string
): Promise<void> {
  // The wallet list behind the picker has a row of the same name:
  await tapOneOf(ctx.device(role), [
    { id: `walletPickerRow.${walletName}.ETH` },
    { text: walletName, below: { id: 'walletPickerSearch' } }
  ])
}

/**
 * Waits for the app's sheet with the dapp's message to sign. The message comes
 * from the dapp's server and then through WalletConnect's relay, mostly within
 * 10 s, and has taken 16. A dapp whose server gives none blocks. Any other
 * missing sheet is left to the checkpoint that follows, which pictures the
 * screen and quotes its errors.
 */
export async function awaitSignRequest(
  ctx: EdgeE2eContext,
  role?: string,
  clock: WaitClock = {}
): Promise<void> {
  const { now = Date.now } = clock
  const began = now()
  try {
    await ctx.device(role).assertVisible({
      text: REQUEST_SHEET,
      timeout: REQUEST_MS
    })
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    const message = await messageToSign(ctx).catch((error: unknown) => {
      // A browser that does not answer says nothing of the app:
      if (error instanceof BlockedError) return undefined
      throw error
    })
    if (message === 'server error' || message === 'unanswered')
      throw new BlockedError("The dapp's server gave no message to sign")
    ctx.log(
      `no request to sign within ${REQUEST_MS / 1000} s; ${
        message === 'answered'
          ? 'the dapp had its message'
          : 'whether the dapp had its message is not known'
      }`
    )
    return
  }
  ctx.log(`the request to sign came in ${Math.round((now() - began) / 1000)} s`)
}

/** The rows of a transaction, each of which the sheet leaves out at zero. */
export const MONEY_ROWS = ['Amount', 'Network Fee', 'Max Total']

/**
 * Confirms the request on the app's "Smart Contract Call" sheet, which also
 * shows a message to sign, by its slider. A request with an amount or a fee is
 * a transaction, which no scenario here ever confirms. One without them may
 * still move money, as a signed token permit does. So this is for accounts
 * without funds only, and the lint (`SPEND_RIG`, core/lint.ts) keeps this rig
 * out of specs on secret worlds.
 */
export async function confirmMessage(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: REQUEST_SHEET,
    timeout: ELEMENT_TIMEOUT_MS * 2
  })
  await device.waitForAnimationToEnd({})
  const tree = await device.hierarchy()
  const money = MONEY_ROWS.find(row =>
    hierarchyTexts(tree).some(text => text.split(', ').includes(row))
  )
  if (money != null)
    throw new HarnessError(
      `The dapp asks for more than a signed message: the sheet shows "${money}"`
    )
  const thumb = findInHierarchy(tree, { id: SLIDER })
  if (thumb == null) throw notInHierarchy('confirming slider')
  if (thumb.bounds == null) throw noBounds('the slider')
  const screen = await screenOf(device)
  const { x, y, width, height } = thumb.bounds
  const percent = (part: number, all: number): number =>
    Math.round((part / all) * 100)
  const across = percent(y + height / 2, screen.height)
  await device.swipe({
    start: `${percent(x + width / 2, screen.width)}%, ${across}%`,
    end: `2%, ${across}%`,
    duration: SLIDE_MS
  })
}

/** Ends the dapp's session from the app's WalletConnect scene, which shows. */
export async function disconnectDapp(
  ctx: EdgeE2eContext,
  dappName: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: dappName })
  await device.assertVisible({
    text: 'Connected Wallet',
    timeout: ELEMENT_TIMEOUT_MS
  })
  await tapFirm(device, { text: '^Disconnect$' })
}
