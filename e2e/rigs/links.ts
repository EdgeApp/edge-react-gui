import type { EdgeE2eContext } from '../core/context'
import { hierarchyTexts } from '../core/device'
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
 * not import the runner.
 */
export async function openAppLink(
  ctx: EdgeE2eContext,
  link: string,
  landing: string | undefined,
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
  await device.openLink({ link })
  const deadline = now() + CHOOSER_WAIT_MS
  if (ctx.platform(role) !== 'android') {
    if (landing != null) return
    // Each round sleeps what is left before the deadline, then looks:
    for (;;) {
      const left = deadline - now()
      if (left > 0) await sleep(left)
      await device.hierarchy()
      if (now() >= deadline) return
    }
  }
  for (;;) {
    const texts = hierarchyTexts(await device.hierarchy())
    if (chooserTitleIn(texts) != null) {
      await pickApp(ctx, texts, role)
      return
    }
    if (landing != null && shows(texts, landing)) return
    if (now() >= deadline) return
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
