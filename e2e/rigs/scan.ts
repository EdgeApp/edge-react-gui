import { asObject } from 'cleaners'

import { exitCodeForApiError } from '../../src/cli/client/exitCodes'
import type { EdgeE2eContext, LibraryImage } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  frontAppOf,
  hierarchyTexts,
  IN_FRONT_MS,
  requireInFront,
  stepPassed
} from '../core/device'
import type { Platform } from '../core/e2eSpec'
import { CheckpointFailure, HarnessError } from '../core/result'
import { cliOk, cliWalletSync, notTheProduct } from './edgeCli'
import { acceptScamWarning, SCAM_WARNING } from './links'
import { asCreatedWallets, peerAddress } from './peerWallets'
import { pollUntil, type WaitClock } from './pollUntil'
import {
  elementsIn,
  MISTYPED,
  readScreen,
  type ReadTiming
} from './readHierarchy'
import { openSideMenu } from './sideMenu'
import { tapFirm, whole } from './tap'

/** The scanner's button for typing the text instead (`ScanModal.tsx`). */
const ENTER_TEXT_ID = 'scanModalTextInput'

/** What shows that the scanner is open. */
export const SCANNER_OPEN = { id: ENTER_TEXT_ID }

/** The input of the modal that button opens. */
const TEXT_INPUT_ID = 'textInputModal.textInput'

/** How long the scanner, or the warning before it, may take to show. */
const SCANNER_MS = 30000

/** The pause between two looks for the scanner. */
const SCANNER_POLL_MS = 1000

/** How long the picker may take to draw, and then an image that is on its screen. */
const PICKER_MS = 15000
const PICKED_MS = 5000

/**
 * The taps on an image in Android's picker, until it offers Done. A Pixel can
 * lose the first one while the picker still comes up.
 */
const PICK_TAPS = 3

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

/** The app's failure to come back from a picker without the image. */
const notBackFrom = (image: LibraryImage): CheckpointFailure =>
  new CheckpointFailure(
    `The app did not come back from the picker, which did not show the image ${image.name}`
  )

/**
 * Whether an app that is neither the picker nor Edge stays in front for as
 * long as a system prompt may stand. A prompt goes by itself, and is nobody's
 * failure.
 */
async function isStuckBehind(
  device: EdgeDevice,
  isOther: (front: string | undefined) => boolean,
  clock?: WaitClock
): Promise<boolean> {
  const intervalMs = 1000
  const sleep =
    clock?.sleep ??
    (async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  for (let waited = 0; waited < IN_FRONT_MS; waited += intervalMs) {
    await sleep(intervalMs)
    if (!isOther(await frontAppOf(device))) return false
  }
  return true
}

/**
 * Leaves Android's picker, which showed no such image, for the scanner behind
 * it. The app has failed when it does not come back in front. A phone that
 * does not say what is in front gets no `back`, which would close the scanner
 * instead. That shows no failure of the app's, nor does a `back` that failed:
 * then this answers false.
 */
async function closePicker(
  ctx: EdgeE2eContext,
  image: LibraryImage,
  front: string | undefined,
  role?: string,
  clock?: WaitClock
): Promise<boolean> {
  const device = ctx.device(role)
  if (front != null && front !== ctx.app(role)) {
    const isSent = await stepPassed(async () => await device.back())
    if (!isSent) return false
  }
  try {
    await requireInFront(device, ctx.app(role), 'the scan', clock?.sleep)
    return true
  } catch (error: unknown) {
    if (!(error instanceof CheckpointFailure)) throw error
    if (front == null || (await frontAppOf(device)) == null) return false
    throw notBackFrom(image)
  }
}

/**
 * Taps an image in an iPhone's picker near its top; false when it is not
 * there. On one iPhone a tap on the center of an image in the picker's bottom
 * row was answered as passed and picked nothing, each time, while one near its
 * top picked it. After a swipe this is not used: an image may then lie partly
 * under the picker's top bar, and a tap near its top could hit that. The look
 * gives the image's size alone: the tap finds the image again by its mark, and
 * its point counts from the corner of what it finds, so a picker that moved
 * after the look does not put it on somebody's picture.
 */
async function tapNearTop(
  device: EdgeDevice,
  mark: string,
  timeout: number
): Promise<boolean> {
  const { element } = await device.assertVisible({
    text: mark,
    optional: true,
    timeout
  })
  if (element?.bounds == null) return false
  const { width, height } = element.bounds
  return await stepPassed(
    async () =>
      await device.tapOn({
        text: mark,
        point: `${Math.round(width / 2)}, ${Math.round(height / 10)}`,
        timeout
      })
  )
}

/** Taps the image in the open picker, swiping to it; false when it is not there. */
async function tapInPicker(
  device: EdgeDevice,
  mark: string,
  platform: Platform,
  isOpen: () => Promise<boolean>
): Promise<boolean> {
  const swipes = PICKER_SWIPES[platform]
  for (let swiped = 0; ; swiped++) {
    const timeout = swiped === 0 ? PICKER_MS : PICKED_MS
    const isTapped =
      platform === 'ios' && swiped === 0
        ? await tapNearTop(device, mark, timeout)
        : await stepPassed(
            async () => await device.tapOn({ text: mark, timeout })
          )
    if (isTapped) return true
    if (swiped === 0 && !(await isOpen()))
      throw new CheckpointFailure("The scanner's Album opened no picker")
    if (swiped === swipes) return false
    await stepPassed(async () => await device.swipe({ direction: 'UP' }))
  }
}

/** Taps the scanner's Album. */
async function openPicker(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  // On any other screen, Album could be somebody's:
  await requireInFront(device, ctx.app(role), 'the scan', clock?.sleep)
  // Not `tapFirm`, whose last try reads the whole screen. An iPhone's label
  // joins the button's icon to its text, so the text is not anchored:
  const isTapped = await stepPassed(
    async () =>
      await device.tapOn({ text: 'Album', timeout: ELEMENT_TIMEOUT_MS })
  )
  if (!isTapped)
    throw new CheckpointFailure("The scanner's Album could not be tapped")
}

/**
 * On the scanner `openScanner` has opened, picks the image from the phone's
 * photo library. Android's picker can stay without an image that is on the
 * phone, so there it is closed and opened once more, which also starts it
 * again at its top. Of the pictures, only the one with the image's mark is
 * looked for and tapped, always inside it. The phones are shared, so nothing
 * here reads the screen whole while the picker is open or passes on Mason's
 * words for a failed step, which quote the labels of other people's pictures:
 * hence `stepPassed`.
 */
async function pickPhoto(
  ctx: EdgeE2eContext,
  image: LibraryImage,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  const platform = ctx.platform(role)
  const isOpen = async (): Promise<boolean> => await isPickerOpen(ctx, role)
  const openAndTap = async (): Promise<boolean> => {
    await openPicker(ctx, role, clock)
    return await tapInPicker(device, image.mark, platform, isOpen)
  }
  let isPicked = await openAndTap()
  if (!isPicked && platform === 'android') {
    const first = await frontAppOf(device)
    ctx.log(
      `the picker: no ${image.name}, with ${
        first ?? 'an unknown app'
      } in front; opening it again`
    )
    if (await closePicker(ctx, image, first, role, clock)) {
      isPicked = await openAndTap()
      if (isPicked)
        ctx.log(`the picker: ${image.name} was there the second time`)
      else {
        const second = await frontAppOf(device)
        ctx.log(
          `the picker: no ${image.name} the second time, with ${
            second ?? 'an unknown app'
          } in front`
        )
        // Only a picker that was seen the first time tells it from another app:
        const app = ctx.app(role)
        const isPickerKnown = first != null && first !== app
        const isOther = (front: string | undefined): boolean =>
          isPickerKnown && front != null && front !== first && front !== app
        if (isOther(second) && (await isStuckBehind(device, isOther, clock)))
          throw notBackFrom(image)
      }
    }
  }
  if (!isPicked)
    throw new HarnessError(`The image ${image.name} is not in the picker`)
  if (platform === 'ios') return
  // Android's picker only selects the image:
  for (let tap = 1; ; ++tap) {
    const isDone = await stepPassed(
      async () => await device.tapOn({ text: '^Done$', timeout: PICKED_MS })
    )
    if (isDone) return
    ctx.log(`the picker: tap ${tap} on ${image.name} brought no Done`)
    const isAgain =
      tap < PICK_TAPS &&
      (await stepPassed(
        async () => await device.tapOn({ text: image.mark, timeout: PICKED_MS })
      ))
    if (!isAgain)
      throw new HarnessError(
        `The picker offered no Done for the image ${image.name}`
      )
  }
}

/**
 * Once the app did not go on after the tap on an image: a tap that picked
 * nothing is the harness's failure. An iPhone's picker that is still open with
 * the image in it most likely means one, since closing the picker is the first
 * thing the app does with a pick. An app that failed to close it could look the
 * same, so the message names both. Android's picker has taken its Done by then.
 */
async function requirePicked(
  ctx: EdgeE2eContext,
  image: LibraryImage,
  role?: string
): Promise<void> {
  if (ctx.platform(role) === 'android') return
  const isLost =
    (await isPickerOpen(ctx, role)) &&
    (await stepPassed(
      async () =>
        await ctx
          .device(role)
          .assertVisible({ text: image.mark, timeout: PICKED_MS })
    ))
  if (isLost)
    throw new HarnessError(
      `The picker is still open with the image ${image.name} in it: the tap picked nothing, or the app did not close the picker`
    )
}

/**
 * On the scanner `openScanner` has opened, scans the image from the phone's
 * photo library, and returns once the system's picker is gone.
 */
export async function scanPhoto(
  ctx: EdgeE2eContext,
  image: LibraryImage,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  await pickPhoto(ctx, image, role, clock)
  const failure = (): string =>
    `The app did not come back from the picker with the image ${image.name}`
  if (ctx.platform(role) === 'ios') {
    // This answers as soon as the button goes, where a look for it that has
    // to fail would last its whole time:
    const device = ctx.device(role)
    const isGone = await stepPassed(
      async () =>
        await device.assertNotVisible({ text: '^Cancel$', timeout: SCANNER_MS })
    )
    if (isGone) return
    await requirePicked(ctx, image, role)
    throw new CheckpointFailure(failure())
  }
  const isOpen = async (): Promise<boolean> => await isPickerOpen(ctx, role)
  await pollUntil(isOpen, isStillOpen => (isStillOpen ? undefined : true), {
    timeoutMs: SCANNER_MS,
    intervalMs: SCANNER_POLL_MS,
    failure,
    clock
  })
}

/** What the scanner says of an image it reads no code in (`scan_camera_missing_qrcode`). */
export const MISSING_QR = 'No QR code detected in images provided.'

/**
 * On the open scanner, scans an image that holds no QR code, and returns as
 * soon as the scanner says so. The toast stays for 3 seconds, so it is looked
 * for at once, before any look whether the picker is gone, and not by a
 * checkpoint after.
 */
export async function scanPhotoWithoutCode(
  ctx: EdgeE2eContext,
  image: LibraryImage,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  await pickPhoto(ctx, image, role, clock)
  const device = ctx.device(role)
  const isSaid = await stepPassed(
    async () =>
      await device.assertVisible({ text: MISSING_QR, timeout: SCANNER_MS })
  )
  if (isSaid) return
  await requirePicked(ctx, image, role)
  throw new CheckpointFailure(
    `The scanner did not say "${MISSING_QR}" of the image ${image.name}`
  )
}

/**
 * How a field's text differs from what was typed, in numbers alone, since
 * either text can hold an address or a secret.
 */
function differenceOf(held: string, typed: string): string {
  let same = 0
  while (same < typed.length && held[same] === typed[same]) same++
  const missing = typed.length - held.length
  const count =
    missing < 0
      ? `${-missing} characters more than the ${typed.length} typed`
      : `${missing} of ${typed.length} characters missing`
  return `${count}, the first difference at character ${same + 1}`
}

/**
 * On the open scanner, types the text instead of scanning it, and submits it
 * once the field holds it: an iPhone can drop characters, and the app would
 * then fail on the link. Mason's answer about the field alone has its text,
 * and spares an iPhone a read of the whole screen, which takes seconds; only
 * when that text differs is the screen read, until it shows the text or the
 * time is up. The failure says where the last read's text differs, and quotes
 * neither.
 */
export async function scanText(
  ctx: EdgeE2eContext,
  text: string,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: ENTER_TEXT_ID })
  await tapFirm(device, { id: TEXT_INPUT_ID })
  await device.inputText({ text })
  // Optional, so that a field it does not find is left to the read:
  const { element: field } = await device.assertVisible({
    id: TEXT_INPUT_ID,
    optional: true,
    timeout: ELEMENT_TIMEOUT_MS
  })
  let held: string | undefined
  const isTyped =
    field?.text === text ||
    (await readScreen(
      device,
      screen => {
        const texts = elementsIn(screen)
          .filter(({ id }) => id === TEXT_INPUT_ID)
          .map(element => element.text ?? '')
        held = texts.find(shown => shown !== '') ?? texts[0]
        return texts.includes(text) ? true : undefined
      },
      { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
    )) === true
  if (!isTyped)
    throw new CheckpointFailure(
      held == null
        ? "The scanner's text field was not on the screen after the text was typed"
        : `The scanner's text field does not hold what was typed (${differenceOf(
            held,
            text
          )}): ${MISTYPED}`
    )
  await tapFirm(device, { text: whole('Submit') })
  await device.waitForAnimationToEnd({})
}

/** A wallet of the peer's that a payment request can name. */
export interface PayeeWallet {
  name: string
  address: string
}

/**
 * Has the CLI peer make one wallet of each plugin in the account it is signed
 * in to, all in one call, and answers each one's name and first address by
 * plugin. It turns the token given for a plugin on in that plugin's wallet,
 * and syncs the wallet, so that a phone that signs in next has them on. The
 * caller has passed the plugins to `cliRequirePlugins`.
 *
 * The call succeeds even when a wallet is refused, so each refusal is judged
 * as a failed call is: when all of them got no answer from the network it is
 * a harness error, and any other refusal is the product's failure.
 */
export async function payeeWallets<PluginId extends string>(
  ctx: EdgeE2eContext,
  pluginIds: readonly PluginId[],
  tokens: Partial<Record<PluginId, string>> = {}
): Promise<Record<PluginId, PayeeWallet>> {
  const nameOf = (pluginId: PluginId): string => `Payee ${pluginId}`
  // The CLI takes this flag, which can hold keys, only from its variable:
  const { results } = await cliOk(
    ctx,
    ['create-currency-wallets', '--create-wallets=@env'],
    asCreatedWallets,
    {
      env: {
        EDGE_CLI_CREATE_WALLETS: JSON.stringify(
          pluginIds.map(pluginId => ({
            walletType: `wallet:${pluginId}`,
            name: nameOf(pluginId)
          }))
        )
      }
    }
  )
  const made: Array<[PluginId, string]> = []
  const refused: string[] = []
  const reasons = new Set<string | undefined>()
  pluginIds.forEach((pluginId, at) => {
    const result = results[at]
    if (result?.ok) {
      made.push([pluginId, result.wallet.id])
      return
    }
    refused.push(`${pluginId} (${result?.error ?? 'no answer'})`)
    reasons.add(
      result == null
        ? undefined
        : notTheProduct(
            exitCodeForApiError(result.code, result.status),
            result.code
          )
    )
  })
  if (refused.length > 0) {
    const said = `edge-cli create-currency-wallets made no wallet of ${refused.join(
      ', '
    )}`
    throw reasons.has(undefined)
      ? new CheckpointFailure(said)
      : new HarnessError(`${said}: ${[...reasons].join(', ')}`)
  }
  const out: Partial<Record<PluginId, PayeeWallet>> = {}
  for (const [pluginId, walletId] of made) {
    out[pluginId] = {
      name: nameOf(pluginId),
      address: await peerAddress(ctx, walletId)
    }
    const tokenId = tokens[pluginId]
    if (tokenId == null) continue
    await cliOk(
      ctx,
      [
        'change-enabled-token-ids',
        `--wallet-id=${walletId}`,
        `--token-ids=${tokenId}`
      ],
      asObject({})
    )
    await cliWalletSync(ctx, walletId)
  }
  return out as Record<PluginId, PayeeWallet>
}
