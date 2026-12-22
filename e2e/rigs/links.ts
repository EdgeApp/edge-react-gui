import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  hierarchyTexts,
  isCommandFailure
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import { PHONE_SYNC_MS } from './edgeCli'
import { appName } from './permissions'
import type { WaitClock } from './pollUntil'
import { tapFirm } from './tap'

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
 * The chooser's title, if one shows: "Open with", or "Open with <app>" when
 * Android remembers the app chosen last.
 */
function chooserTitleIn(texts: string[]): string | undefined {
  return texts.find(
    text => text === CHOOSER_TITLE || text.startsWith(`${CHOOSER_TITLE} `)
  )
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
 * `landing` it gives the app the whole `CHOOSER_WAIT_MS`, so pass none for
 * a link whose only landing shows before it opens. An iPhone has no chooser:
 * with a `landing` it returns at once, without one it waits as long, with
 * one look at its end.
 *
 * The runner's `pickChooserApp` does the same for the stack link; specs may
 * not import the runner. Answers the time the link was opened, by the
 * clock's `now`.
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
    if (landing != null) return opened
    // Each round sleeps what is left before the deadline, then looks:
    for (;;) {
      const left = deadline - now()
      if (left > 0) await sleep(left)
      await device.hierarchy()
      if (now() >= deadline) return opened
    }
  }
  for (;;) {
    const texts = hierarchyTexts(await device.hierarchy())
    if (chooserTitleIn(texts) != null) {
      await pickApp(ctx, texts, role)
      return opened
    }
    if (landing != null && shows(texts, landing)) return opened
    if (now() >= deadline) return opened
    await sleep(LINK_POLL_MS)
  }
}

/**
 * Answers Android's chooser with the role's app: "Just once" when the title
 * names it, else its row by the whole name, then "Just once" if asked.
 */
async function pickApp(
  ctx: EdgeE2eContext,
  texts: string[],
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const name = appName(ctx, role)
  if (chooserTitleIn(texts) === `${CHOOSER_TITLE} ${name}`) {
    await tapFirm(device, { text: CHOOSER_ONCE })
    return
  }
  // A phone matches a bare text against part of a label, and "Edge" is part
  // of "Edge Develop", so the row takes the whole name:
  await tapFirm(device, { text: `^${name}$` })
  await device.tapOn({ text: CHOOSER_ONCE, optional: true })
}

/**
 * How long after its link a WalletConnect scene's pairing has given up: the
 * app waits 20 s for a dapp's proposal (`initSession`), plus 5 s.
 */
export const WC_SETTLE_MS = 25000

/** The close icon of the app's alert dropdown (`AlertDropdown.tsx`). */
const DROPDOWN_CLOSE = 'alertDropdownClose'

/** The button an error's dropdown carries, which the error invariant fails. */
const REPORT_ERROR = 'Report Error'

/**
 * Lets a WalletConnect link's pairing end before the next step. No dapp
 * answers the scenario's pairing, so the app gives up 20 s after the link
 * and raises a persistent error dropdown, after the scene has gone, at most
 * once per link. Waits until `openedAt + WC_SETTLE_MS`, looks once, closes
 * the dropdown if it shows, and asserts that no error is left.
 */
export async function settleWalletConnect(
  ctx: EdgeE2eContext,
  openedAt: number,
  role?: string,
  clock: WaitClock = {}
): Promise<void> {
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock
  const device = ctx.device(role)
  const deadline = openedAt + WC_SETTLE_MS
  // Each round sleeps what is left before the deadline, then looks:
  for (;;) {
    const left = deadline - now()
    if (left > 0) await sleep(left)
    const tree = await device.hierarchy()
    if (now() < deadline) continue
    if (findInHierarchy(tree, { id: DROPDOWN_CLOSE }) != null)
      await tapFirm(device, { id: DROPDOWN_CLOSE })
    await device.assertNotVisible({
      text: REPORT_ERROR,
      timeout: ELEMENT_TIMEOUT_MS
    })
    return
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
 * and taps it, which records the warning as seen. The warning has no cancel, and
 * `dismissModals` does not answer it.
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
  await device.assertNotVisible({
    text: SCAM_WARNING,
    timeout: ELEMENT_TIMEOUT_MS
  })
}
