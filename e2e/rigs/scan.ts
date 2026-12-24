import type { EdgeE2eContext, LibraryImage } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  hierarchyTexts,
  isCommandFailure,
  isInFront
} from '../core/device'
import type { Platform } from '../core/e2eSpec'
import { CheckpointFailure, HarnessError } from '../core/result'
import { acceptScamWarning, SCAM_WARNING } from './links'
import { pollUntil, type WaitClock } from './pollUntil'
import { openSideMenu } from './sideMenu'
import { tapFirm, whole } from './tap'

/** The scanner's button for typing the text instead (`ScanModal.tsx`). */
const ENTER_TEXT_ID = 'scanModalTextInput'

/** The input of the modal that button opens. */
const TEXT_INPUT_ID = 'textInputModal.textInput'

/** How long the scanner, or the warning before it, may take to show. */
export const SCANNER_MS = 30000

/** The pause between two looks for the scanner. */
export const SCANNER_POLL_MS = 1000

/** How long the picker may take to draw, and then an image that is on its screen. */
export const PICKER_MS = 15000
export const PICKED_MS = 5000

/**
 * The swipes that reach the farthest of eleven images in the system's picker,
 * newest first, and one more. All eleven fit an iPhone's first screen;
 * Android's shows nine.
 */
export const PICKER_SWIPES: Record<Platform, number> = { ios: 1, android: 2 }

/**
 * Opens the scanner from a scene with the menu button. An account's first
 * scan raises a warning, which this accepts.
 */
export async function openScanner(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  await openSideMenu(ctx, role)
  await tapFirm(device, { text: whole('Scan QR') })
  const shown = await pollUntil(
    async () => await device.hierarchy(),
    tree => {
      if (findInHierarchy(tree, { id: ENTER_TEXT_ID }) != null) return 'scanner'
      if (hierarchyTexts(tree).some(text => text.includes(SCAM_WARNING)))
        return 'warning'
    },
    {
      timeoutMs: SCANNER_MS,
      intervalMs: SCANNER_POLL_MS,
      failure: () =>
        `Scan QR opened neither the scanner nor its warning within ${
          SCANNER_MS / 1000
        } s`,
      clock
    }
  )
  if (shown === 'warning') await acceptScamWarning(ctx, role)
  await device.assertVisible({ id: ENTER_TEXT_ID, timeout: SCANNER_MS })
}

/**
 * One step beside the system's picker: whether it passed. Mason's words for a
 * failed one quote the labels near it, which are other people's pictures, so
 * they go no further than here.
 */
async function stepPassed(step: () => Promise<unknown>): Promise<boolean> {
  try {
    await step()
    return true
  } catch (error: unknown) {
    if (isCommandFailure(error)) return false
    throw error
  }
}

/** Whether the system's picker is in front: an app of its own only on Android. */
async function isPickerOpen(
  ctx: EdgeE2eContext,
  role?: string
): Promise<boolean> {
  const device = ctx.device(role)
  if (ctx.platform(role) === 'android')
    return (await device.foregroundApp()) !== ctx.app(role)
  return await stepPassed(
    async () =>
      await device.assertVisible({ text: '^Cancel$', timeout: PICKED_MS })
  )
}

/** Taps the image in the open picker, swiping to it; false when it is not there. */
async function tapInPicker(
  device: EdgeDevice,
  mark: string,
  swipes: number,
  isOpen: () => Promise<boolean>
): Promise<boolean> {
  for (let swiped = 0; ; swiped++) {
    const timeout = swiped === 0 ? PICKER_MS : PICKED_MS
    if (
      await stepPassed(async () => await device.tapOn({ text: mark, timeout }))
    )
      return true
    if (swiped === 0 && !(await isOpen()))
      throw new CheckpointFailure("The scanner's Album opened no picker")
    if (swiped === swipes) return false
    await stepPassed(async () => await device.swipe({ direction: 'UP' }))
  }
}

/**
 * On the scanner `openScanner` has opened, picks the image from the phone's photo library, and
 * returns once the system's picker is gone. Only the image's mark is looked
 * for and tapped. The phones are shared, so nothing here reads the screen
 * whole or passes on Mason's words while the picker is open.
 */
export async function scanPhoto(
  ctx: EdgeE2eContext,
  image: LibraryImage,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  const platform = ctx.platform(role)
  const isOpen = async (): Promise<boolean> => await isPickerOpen(ctx, role)
  // On any other screen, Album could be somebody's:
  if (!(await isInFront(device, ctx.app(role))))
    throw new CheckpointFailure('The app is not in front, with its scanner')
  // Not `tapFirm`, whose last try reads the whole screen. An iPhone's label
  // joins the button's icon to its text, so the text is not anchored:
  const isTapped = await stepPassed(
    async () =>
      await device.tapOn({ text: 'Album', timeout: ELEMENT_TIMEOUT_MS })
  )
  if (!isTapped)
    throw new CheckpointFailure("The scanner's Album could not be tapped")
  if (!(await tapInPicker(device, image.mark, PICKER_SWIPES[platform], isOpen)))
    throw new HarnessError(`The image ${image.name} is not in the picker`)
  // Android's picker only selects the image:
  if (
    platform === 'android' &&
    !(await stepPassed(
      async () => await device.tapOn({ text: '^Done$', timeout: PICKED_MS })
    ))
  )
    throw new HarnessError(
      `The picker offered no Done for the image ${image.name}`
    )
  await pollUntil(isOpen, isStillOpen => (isStillOpen ? undefined : true), {
    timeoutMs: SCANNER_MS,
    intervalMs: SCANNER_POLL_MS,
    failure: () =>
      `The app did not come back from the picker with the image ${image.name}`,
    clock
  })
}

/** On the open scanner, types the text instead of scanning it, and submits. */
export async function scanText(
  ctx: EdgeE2eContext,
  text: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: ENTER_TEXT_ID })
  await tapFirm(device, { id: TEXT_INPUT_ID })
  await device.inputText({ text })
  await tapFirm(device, { text: whole('Submit') })
  await device.waitForAnimationToEnd({})
}
