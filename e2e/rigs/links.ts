import type { EdgeE2eContext } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  type HierarchyNode,
  hierarchyTexts,
  isCommandFailure
} from '../core/device'
import { dropdownMessages, REPORT_ERROR } from '../core/invariants'
import { CheckpointFailure, HarnessError } from '../core/result'
import { PHONE_SYNC_MS } from './edgeCli'
import { appName } from './permissions'
import type { WaitClock } from './pollUntil'
import { tapCenter, tapFirm } from './tap'
import { waitGone } from './waitGone'

/** The pause between two looks for Android's chooser or the link's landing. */
export const LINK_POLL_MS = 500

/**
 * How long after a link is opened its chooser can still come, and the
 * longest `openAppLink` waits for its landing.
 */
export const CHOOSER_WAIT_MS = 5000

/** Android's chooser for a link more than one app takes. */
const CHOOSER_TITLE = 'Open with'
const CHOOSER_ONCE = 'Just once'

/**
 * How many times `pickApp` swipes the chooser's list up to bring the app's
 * row into view, as the runner's `pickChooserApp` does.
 */
export const CHOOSER_SWIPES = 3

/**
 * The chooser's title, if one shows: "Open with", or "Open with <app>" when
 * Android remembers the app chosen last.
 */
function chooserTitleIn(texts: string[]): string | undefined {
  return texts.find(
    text => text === CHOOSER_TITLE || text.startsWith(`${CHOOSER_TITLE} `)
  )
}

/**
 * A deliberate fixed wait, to `until`, for something that changes nothing
 * on screen until then. Each round sleeps what is left, then looks, and the
 * wait ends at the first look at or past `until`. It answers that look, so
 * a caller can judge the screen the wait ended on; it is a loop that looks
 * as the step lint's `fixed-sleep` rule asks (`e2e/README.md`).
 */
async function waitOut(
  device: EdgeDevice,
  until: number,
  clock: WaitClock
): Promise<HierarchyNode> {
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock
  for (;;) {
    const left = until - now()
    if (left > 0) await sleep(left)
    const tree = await device.hierarchy()
    if (now() >= until) return tree
  }
}

/** Whether a screen shows the landing text, in a label of its own or not. */
const shows = (texts: string[], landing: string): boolean =>
  texts.some(text => text.includes(landing))

/**
 * Opens a link on the phone, in the app. On Android, another installed app
 * can take the link's scheme too, and Android asks which: the rig picks the
 * role's app, just once. It looks until the chooser or `landing` (the text
 * the link lands on) shows, or `CHOOSER_WAIT_MS` has passed, and fails at
 * none of them: the checkpoint after it judges the screen. With no
 * `landing` it gives the app the whole `CHOOSER_WAIT_MS` from the time the
 * app was handed the link, after a chooser too, so pass none for a link
 * whose only landing shows before it opens. An iPhone has no chooser: with
 * a `landing` it returns at once, without one it waits as long, with one
 * look at its end.
 *
 * The runner's `pickChooserApp` does the same for the stack link; specs may
 * not import the runner. Answers the time the app was handed the link, by
 * the clock's `now`: when `openLink` returned, or once a chooser has been
 * answered.
 */
export async function openAppLink(
  ctx: EdgeE2eContext,
  link: string,
  landing: string | undefined,
  role?: string,
  clock: WaitClock = {}
): Promise<number> {
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock
  const device = ctx.device(role)
  await device.openLink({ link })
  const opened = now()
  const deadline = opened + CHOOSER_WAIT_MS
  if (ctx.platform(role) !== 'android') {
    // The look the wait ends on goes unread: the checkpoint after judges it.
    if (landing == null) await waitOut(device, deadline, clock)
    return opened
  }
  for (;;) {
    const tree = await device.hierarchy()
    const texts = hierarchyTexts(tree)
    if (chooserTitleIn(texts) != null) {
      await pickApp(ctx, tree, role)
      // The app gets the link only now, so its wait starts here:
      const handed = now()
      if (landing == null)
        await waitOut(device, handed + CHOOSER_WAIT_MS, clock)
      return handed
    }
    if (landing != null && shows(texts, landing)) return opened
    if (now() >= deadline) return opened
    await sleep(LINK_POLL_MS)
  }
}

/** Android's label view for each app row in the chooser, and its list. */
const CHOOSER_ROW_ID = 'android:id/text1'
const CHOOSER_LIST_ID = 'resolver_list'

/** Every node of a tree, depth first. */
const nodesOf = (node: HierarchyNode): HierarchyNode[] => [
  node,
  ...(node.children ?? []).flatMap(nodesOf)
]

/**
 * The bounds of the app's row when the chooser shows it, as the runner's
 * `chooserRow` answers them: a row label whose text is the whole name, in
 * the chooser's list when the tree has one, with its centre on the screen.
 * Android can lay a row out past the fold or behind the navigation bar,
 * where it is in the tree but a tap there lands off the screen.
 */
function rowBounds(
  tree: HierarchyNode,
  screen: { width: number; height: number } | undefined,
  name: string
): NonNullable<HierarchyNode['bounds']> | undefined {
  const list =
    nodesOf(tree).find(node => node.id?.endsWith(CHOOSER_LIST_ID) === true) ??
    tree
  return nodesOf(list).find(({ id, text, bounds }) => {
    if (id !== CHOOSER_ROW_ID || text !== name || bounds == null) return false
    const x = bounds.x + bounds.width / 2
    const y = bounds.y + bounds.height / 2
    return (
      x >= 0 &&
      y >= 0 &&
      (screen == null || (x < screen.width && y < screen.height))
    )
  })?.bounds
}

/**
 * Answers Android's chooser with the role's app: "Just once" when the title
 * names it, else its row by the whole name, then "Just once" if asked.
 * Android may lay the list out with the row below the fold, so the list is
 * swiped up until the row shows on the screen, at most `CHOOSER_SWIPES`
 * times. A row that never shows, or a button that cannot be tapped, is the
 * harness's failure, naming what the chooser showed: the app has not been
 * handed the link.
 */
async function pickApp(
  ctx: EdgeE2eContext,
  tree: HierarchyNode,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const name = appName(ctx, role)
  const title = chooserTitleIn(hierarchyTexts(tree)) ?? CHOOSER_TITLE
  const unhanded = (what: string, shown: HierarchyNode): HarnessError =>
    new HarnessError(
      `Android's "${title}" chooser ${what}, showing: ${hierarchyTexts(
        shown
      ).join(' | ')}`
    )
  if (title === `${CHOOSER_TITLE} ${name}`) {
    try {
      await tapFirm(device, { text: CHOOSER_ONCE })
    } catch (error: unknown) {
      if (!isCommandFailure(error)) throw error
      throw unhanded(`has no "${CHOOSER_ONCE}" to tap`, tree)
    }
    return
  }
  const screen = await device.screenSize()
  let seen = tree
  let bounds = rowBounds(seen, screen, name)
  for (let swipes = 0; bounds == null; ++swipes) {
    if (swipes >= CHOOSER_SWIPES)
      throw unhanded(
        `shows no "${name}" row on the screen after ${CHOOSER_SWIPES} swipes`,
        seen
      )
    await device.swipe({ start: '50%, 85%', end: '50%, 45%' })
    seen = await device.hierarchy()
    bounds = rowBounds(seen, screen, name)
  }
  // The tap goes to the row just checked, by its centre: a tap by text
  // could take another node of that name, a launcher label behind the
  // chooser or a row off the screen.
  try {
    await tapCenter(device, { bounds })
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    throw unhanded(`lists "${name}", but its row could not be tapped`, seen)
  }
  await device.tapOn({ text: CHOOSER_ONCE, optional: true })
}

/**
 * How long after its link a WalletConnect scene's pairing has given up: the
 * app waits 20 s for a dapp's proposal (`initSession`), plus 5 s.
 */
export const WC_SETTLE_MS = 25000

/** The close icon of the app's alert dropdown (`AlertDropdown.tsx`). */
const DROPDOWN_CLOSE = 'alertDropdownClose'

/**
 * How many times `closeDropdown` taps a dropdown's close icon that
 * stays up with the same message: once, and twice more for a tap the phone
 * loses on the small icon.
 */
export const DROPDOWN_CLOSE_TAPS = 3

/** What a failure or a log line names of a screen's dropdowns. */
const dropdownsSaid = (tree: HierarchyNode): string => {
  const said = dropdownMessages(tree)
  return said.length === 0 ? 'no message found' : said.join(' | ')
}

const dropdownShows = (tree: HierarchyNode): boolean =>
  findInHierarchy(tree, { id: DROPDOWN_CLOSE }) != null

/** The messages of a screen's dropdowns, each named once, in one order. */
const distinctSaid = (tree: HierarchyNode): string =>
  [...new Set(dropdownMessages(tree))].sort().join(' | ')

/**
 * Closes the dropdown that `first` shows, and any more that say the same. A
 * close icon still up with the same message once the dropdown's animation has
 * ended is tapped again: the hierarchy lists fewer of them after a tap that
 * closed one, and a tap after which it does not was lost, or closed one that
 * lay on another it does not list. `DROPDOWN_CLOSE_TAPS` of those in a row
 * fail. One up with another message is a second
 * error, which fails the step, naming it, rather than be closed. `whose` says
 * in a failure what raised it.
 */
async function closeDropdown(
  ctx: EdgeE2eContext,
  first: HierarchyNode,
  whose: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const said = distinctSaid(first)
  let up = dropdownMessages(first).length
  for (let taps = 1; ; ++taps) {
    try {
      await tapFirm(device, { id: DROPDOWN_CLOSE })
    } catch (error: unknown) {
      // The icon can go before a tap finds it: the look below judges.
      if (!isCommandFailure(error)) throw error
    }
    // The dropdown slides away, and its icon shows until it has gone:
    await device.waitForAnimationToEnd({})
    const tree = await device.hierarchy()
    if (!dropdownShows(tree)) return
    const left = dropdownsSaid(tree)
    if (distinctSaid(tree) !== said)
      throw new CheckpointFailure(
        `Another error dropdown is up once the one ${whose} has closed: ${left}`
      )
    const { length } = dropdownMessages(tree)
    if (length < up) {
      up = length
      taps = 0
      continue
    }
    if (taps >= DROPDOWN_CLOSE_TAPS)
      throw new CheckpointFailure(
        `The error dropdown ${whose} is still up after ${taps} taps on its close icon: ${left}`
      )
    ctx.log('the dropdown is still up after a tap on its close icon')
  }
}

/**
 * Closes the error dropdown whose message holds `message`, and answers whether
 * one showed. Two that say the same, one on the other, are both closed. One
 * that says anything else is an error nobody expected, and fails the step.
 */
export async function closeErrorDropdown(
  ctx: EdgeE2eContext,
  message: string,
  role?: string
): Promise<boolean> {
  const tree = await ctx.device(role).hierarchy()
  if (!dropdownShows(tree)) return false
  const messages = dropdownMessages(tree)
  if (messages.length === 0 || messages.some(said => !said.includes(message))) {
    throw new CheckpointFailure(
      `An error dropdown is up that does not say "${message}": ${dropdownsSaid(
        tree
      )}`
    )
  }
  await closeDropdown(ctx, tree, `that says "${message}"`, role)
  return true
}

/**
 * Lets a WalletConnect link's pairing end before the next step. No dapp
 * answers the scenario's pairing, so the app gives up 20 s after the link
 * and raises a persistent error dropdown, after the scene has gone; it
 * raises one per link (`onScanSuccess`). Waits until
 * `openedAt + WC_SETTLE_MS`, then closes the dropdown if it shows, logging
 * what it said, since the same tap would clear any other WalletConnect
 * error (`closeDropdown` says what it does with a second one). Then asserts
 * that no error is left, naming what still shows if one is.
 */
export async function settleWalletConnect(
  ctx: EdgeE2eContext,
  openedAt: number,
  role?: string,
  clock: WaitClock = {}
): Promise<void> {
  const device = ctx.device(role)
  const tree = await waitOut(device, openedAt + WC_SETTLE_MS, clock)
  if (dropdownShows(tree)) {
    ctx.log(
      `closing the error dropdown WalletConnect left: ${dropdownsSaid(tree)}`
    )
    await closeDropdown(ctx, tree, 'WalletConnect left', role)
  }
  try {
    await device.assertNotVisible({
      text: REPORT_ERROR,
      timeout: ELEMENT_TIMEOUT_MS
    })
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    const shown = await device.hierarchy()
    const said = dropdownMessages(shown)
    const named = said.length === 0 ? hierarchyTexts(shown) : said
    throw new CheckpointFailure(
      `${REPORT_ERROR} is still up after WalletConnect's pairing ended, showing: ${named.join(
        ' | '
      )}`
    )
  }
}

/** The title of the first-send warning (`warning_scam_title`). */
export const SCAM_WARNING = 'Scam Warning'

/** The warning's agreement, and the button it brings (`confirm_finish`). */
const SCAM_AGREE = '^I understand and agree to the terms$'
const SCAM_CONFIRM = 'Confirm & Finish'

/**
 * Accepts the warning an account's first Send scene raises, once its
 * wallets load: scrolls to the agreement and taps it unless the
 * "Confirm & Finish" it fades in already shows, then scrolls to that button
 * and taps it, which records the warning as seen. The warning has no
 * cancel, and `dismissModals` does not answer it.
 */
export async function acceptScamWarning(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  try {
    await device.assertVisible({ text: SCAM_WARNING, timeout: PHONE_SYNC_MS })
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    throw new CheckpointFailure(
      `The Send scene's ${SCAM_WARNING} never showed within ${
        PHONE_SYNC_MS / 1000
      } s`
    )
  }
  // The warning is long: on a short phone the agreement, and the button it
  // brings below it, lie past the end of the modal's first screen:
  await device.scrollUntilVisible({
    element: { text: SCAM_AGREE },
    direction: 'DOWN'
  })
  // The agreement is a toggle, and a tap meant for a modal under the warning
  // (the survey's Dismiss on an Android phone) can already have set it:
  const agreed = hierarchyTexts(await device.hierarchy()).some(text =>
    text.includes(SCAM_CONFIRM)
  )
  if (!agreed) await tapFirm(device, { text: SCAM_AGREE })
  await device.scrollUntilVisible({
    element: { text: SCAM_CONFIRM },
    direction: 'DOWN'
  })
  await tapFirm(device, { text: SCAM_CONFIRM })
  await waitGone(ctx, { text: SCAM_WARNING }, role)
}

/** The title of the offer below (`buy_crypto_modal_title`). */
const WALLET_EMPTY = 'Wallet Empty'

/**
 * Declines the offer to buy or exchange into the empty wallet, which the
 * app's first Send scene for it raises once per launch, under the scam
 * warning (`checkAndShowGetCryptoModal`).
 */
export async function declineGetCrypto(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, {
    text: '^Not at this time$',
    below: { text: WALLET_EMPTY }
  })
  await waitGone(ctx, { text: WALLET_EMPTY }, role)
}
