import { errorMessage } from '../../src/util/errorMessage'
import type { EdgeE2eContext } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findNode,
  type HierarchyNode,
  hierarchyTexts,
  isCommandFailure
} from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'
import { READ_PAUSE_MS } from './readHierarchy'
import { readUntil } from './readUntil'
import { tapCenter, tapFirm, tapOneOf } from './tap'
import { waitGone } from './waitGone'

/** The account rows of Settings, before and after they are unlocked. */
const UNLOCK_TEXT = 'Tap to Unlock Account Settings'
const UNLOCKED_TEXT = 'Tap to Lock Account Settings'

/** The row of Settings that opens the 2FA scene. */
export const TWO_FACTOR_ROW = 'Set Up 2-Factor Security'
/** The 2FA scene's title while 2FA is on, and while it is off. */
export const TWO_FACTOR_ON_TEXT = '2FA is enabled'
export const TWO_FACTOR_OFF_TEXT = 'Protect your account with 2FA'
/** The scene's one button, while 2FA is off and while it is on. */
export const ENABLE_TEXT = 'Enable 2FA'
export const DISABLE_TEXT = 'Disable 2FA'
/** The 2FA scene's row that shows the key, and the same row while it shows. */
export const SHOW_KEY_TEXT = 'Show 2FA code'
export const HIDE_KEY_TEXT = 'Hide 2FA code'

/** A 2FA key as the scene writes it: ten random bytes in base32. */
const KEY_PATTERN = /^[A-Z2-7]{16}$/
/** How long the key may take to show or to go, and the pause between looks. */
const KEY_WAIT_MS = 2 * ELEMENT_TIMEOUT_MS
const KEY_PAUSE_MS = 1000
/**
 * How long after a tap on the key's row a read may still show the scene as
 * it was before it, while the app's JS thread is busy.
 */
const KEY_RENDER_MS = 3000

/** The toast a tap on the key puts up. */
const COPIED_TEXT = '2FA code successfully copied to clipboard'
/** How many taps on the key may bring no toast. */
const COPY_TRIES = 5

/**
 * The modal that asks before 2FA goes off: its title, without the question
 * mark, which a phone would read as part of a pattern, and its text.
 */
const DISABLE_TITLE = 'Are you sure you want to disable 2FA'
const DISABLE_MODAL_TEXT =
  '2FA is recommended to keep your device secure from unauthorized access from other devices.'

/** The alert a login from a new device raises over the owner's scene. */
export const ALERT_TEXT = 'A new device would like to log in to your account.'
export const DENY_TEXT = '^Deny$'

/** What the login library's two scenes after a denial say. */
const NEW_PASSWORD_TEXT = 'Your password is used to encrypt your account'
const NEW_PIN_TEXT = 'Your PIN is a 4 digit code'

/**
 * On the settings scene, unlocks the account's rows with its password. The
 * field is tapped by its input's id, as on the sign-in scene.
 *
 * The modal's keyboard can leave the scene scrolled past its first row once
 * the modal goes, on a short Android screen, and Android lists no row that
 * is off the screen. So a row that does not show is scrolled up to before it
 * counts as missing.
 */
export async function unlockSettings(
  ctx: EdgeE2eContext,
  password: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: UNLOCK_TEXT })
  await tapFirm(device, { id: 'textInputModal.textInput' })
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
  try {
    await device.assertVisible({
      text: UNLOCKED_TEXT,
      timeout: ELEMENT_TIMEOUT_MS
    })
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    await device.scrollUntilVisible({
      element: { text: UNLOCKED_TEXT },
      direction: 'UP',
      timeout: ELEMENT_TIMEOUT_MS
    })
  }
  await device.waitForAnimationToEnd({})
}

/**
 * The row with this text. Android has the text by itself; an iPhone has only
 * the touchable row, whose label joins its texts, "Show 2FA code, ".
 */
function rowOf(tree: HierarchyNode, text: string): HierarchyNode | undefined {
  if (tree.text?.split(', ').includes(text) === true) return tree
  for (const child of tree.children ?? []) {
    const found = rowOf(child, text)
    if (found != null) return found
  }
}

/** When the key's row was last tapped; the clock it gets to draw that tap. */
interface KeyTap {
  at: number
}

/**
 * Shows the key, and answers the first read that has "Hide 2FA code", or
 * undefined once the time is up. The scene can swallow a tap, so a
 * read that still has "Show 2FA code" taps it again, but only a read that
 * starts once the last tap had `KEY_RENDER_MS` to draw: the row is one
 * toggle, and a tap on a screen that has not yet drawn the last one would
 * hide the key again. As in `readUntil`, the last read starts after the time
 * is up, and it taps nothing.
 *
 * `tap.at` is kept current, so the caller hides the key by the last tap.
 */
async function showKey(
  device: EdgeDevice,
  bounds: NonNullable<HierarchyNode['bounds']>,
  tap: KeyTap
): Promise<HierarchyNode | undefined> {
  await tapCenter(device, { bounds })
  tap.at = Date.now()
  const deadline = tap.at + KEY_WAIT_MS
  for (;;) {
    const startedAt = Date.now()
    const tree = await device.hierarchy()
    if (rowOf(tree, HIDE_KEY_TEXT) != null) return tree
    if (startedAt >= deadline) return undefined
    const row = rowOf(tree, SHOW_KEY_TEXT)
    if (row?.bounds != null && startedAt >= tap.at + KEY_RENDER_MS) {
      await tapCenter(device, { bounds: row.bounds })
      tap.at = Date.now()
    }
    await new Promise(resolve => setTimeout(resolve, KEY_PAUSE_MS))
  }
}

/**
 * Puts the key away, and proves it gone by the row that shows it being back.
 * The row is one toggle, so a tap on a screen that has not yet drawn the last
 * tap would show the key again: each read starts once the last tap had
 * `KEY_RENDER_MS` to draw, and only such a read is acted on. The scene can
 * swallow a tap, so a read that still has "Hide 2FA code" taps it again, and
 * the key counts as hidden only when two reads in a row have "Show 2FA code"
 * and not "Hide 2FA code": an iPhone has neither row while it redraws.
 *
 * `tappedAt` is when the key was last tapped to show. As in `readUntil`, the
 * last read starts after the time is up.
 */
async function hideKey(device: EdgeDevice, tappedAt: number): Promise<void> {
  const deadline = Date.now() + KEY_WAIT_MS
  let hiddenReads = 0
  let pause = 0
  for (;;) {
    const wait = Math.max(pause, tappedAt + KEY_RENDER_MS - Date.now())
    await new Promise(resolve => setTimeout(resolve, wait))
    const startedAt = Date.now()
    const tree = await device.hierarchy()
    const row = rowOf(tree, HIDE_KEY_TEXT)
    if (row != null) {
      hiddenReads = 0
      if (row.bounds != null) {
        await tapCenter(device, { bounds: row.bounds })
        tappedAt = Date.now()
      }
    } else if (rowOf(tree, SHOW_KEY_TEXT) != null) {
      hiddenReads += 1
      if (hiddenReads >= 2) return
    } else {
      hiddenReads = 0
    }
    if (startedAt >= deadline) {
      throw new CheckpointFailure(
        `The 2FA scene did not hide its key within ${KEY_WAIT_MS / 1000} s`
      )
    }
    // A read that saw the key's row come back is checked by the next at once:
    pause = hiddenReads === 0 ? KEY_PAUSE_MS : 0
  }
}

/** The first element whose own text is a 2FA key and that has a place. */
const keyNodeOf = (tree: HierarchyNode): HierarchyNode | undefined =>
  findNode(
    tree,
    node => node.bounds != null && KEY_PATTERN.test(node.text ?? '')
  )

/**
 * Taps the key that shows until a read has the toast that says it was copied.
 * After a tap it reads for as long as the app may take to draw the toast. But
 * the toast is gone after about 3 s, and one read of an iPhone's screen can
 * take longer, so it then taps again, which copies the same text and raises
 * a new toast. It only reads the hierarchy, as everything
 * does while the key shows, and its failures never quote the key.
 */
async function copyKey(device: EdgeDevice, tree: HierarchyNode): Promise<void> {
  const bounds = keyNodeOf(tree)?.bounds
  if (bounds == null) {
    throw new HarnessError('The hierarchy gives no bounds for the 2FA key')
  }
  for (let i = 0; i < COPY_TRIES; ++i) {
    await tapCenter(device, { bounds })
    const said = await readUntil(
      device,
      KEY_RENDER_MS,
      tree =>
        hierarchyTexts(tree).some(text => text.includes(COPIED_TEXT))
          ? true
          : undefined,
      READ_PAUSE_MS
    )
    if (said === true) return
  }
  throw new CheckpointFailure(
    `${COPY_TRIES} taps on the 2FA key did not show "${COPIED_TEXT}"`
  )
}

export interface ReadKeyOptions {
  /**
   * Also taps the key, which copies it to the phone's clipboard, and checks
   * that the app says so. Only for the scenario that proves it: every other
   * one leaves the clipboard of a shared phone alone.
   */
  copy?: boolean
}

/**
 * On the 2FA scene with 2FA on, shows the account's key, reads it from the
 * screen and hides it again. The key is a run secret: it is in the answer
 * alone, never in an error, a log line or a selector, and it is not on
 * screen when this returns or throws. When it cannot be hidden the app is
 * ended, since a later screenshot would hold it. It is tapped, and so copied
 * to the phone's clipboard, with `copy` alone.
 *
 * Mason saves a screenshot and the hierarchy for each step that fails. So
 * while the key may show, this takes no step that looks for an element: it
 * reads the hierarchy, which saves nothing, and taps points.
 */
export async function readTwoFactorKey(
  ctx: EdgeE2eContext,
  role?: string,
  { copy = false }: ReadKeyOptions = {}
): Promise<string> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: SHOW_KEY_TEXT,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.waitForAnimationToEnd({})
  const row = rowOf(await device.hierarchy(), SHOW_KEY_TEXT)
  if (row?.bounds == null) {
    throw new HarnessError(
      `The hierarchy gives no bounds for the row "${SHOW_KEY_TEXT}"`
    )
  }

  let keys: string[] = []
  let failure: { error: unknown } | undefined
  const tap: KeyTap = { at: Date.now() }
  try {
    const tree = await showKey(device, row.bounds, tap)
    if (tree == null) {
      throw new CheckpointFailure(
        `The 2FA scene did not show its key within ${KEY_WAIT_MS / 1000} s`
      )
    }
    // The row that holds the key carries its text too, on both platforms:
    keys = [
      ...new Set(hierarchyTexts(tree).filter(text => KEY_PATTERN.test(text)))
    ]
    // With no key, or several, the checks below say what is wrong:
    if (copy && keys.length === 1) await copyKey(device, tree)
  } catch (error: unknown) {
    failure = { error }
  }
  try {
    await hideKey(device, tap.at)
  } catch (error: unknown) {
    failure ??= { error }
    ctx.log(
      `the 2FA key could not be hidden (${errorMessage(
        error
      )}), so the app is ended on purpose`
    )
    try {
      await device.killApp({ appId: ctx.app(role) })
    } catch (error: unknown) {
      ctx.log(`the app could not be ended: ${errorMessage(error)}`)
    }
  }
  if (failure != null) throw failure.error

  const [key] = keys
  if (key == null) {
    throw new CheckpointFailure('The 2FA scene showed no 2FA key')
  }
  if (keys.length > 1) {
    throw new HarnessError(
      `${keys.length} different texts on the 2FA scene look like a 2FA key, so which one is the key is unknown`
    )
  }
  return key
}

/**
 * On the 2FA scene with 2FA on, asks to turn it off and answers the app's
 * question. The scene's own button has the words of the modal's, and lies
 * behind it, so the answer is looked for below the modal's text.
 */
export async function answerDisable(
  ctx: EdgeE2eContext,
  answer: 'cancel' | 'disable',
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: DISABLE_TEXT })
  await device.assertVisible({
    text: DISABLE_TITLE,
    timeout: ELEMENT_TIMEOUT_MS
  })
  // A tap while the modal still slides in is lost:
  await device.waitForAnimationToEnd({})
  await tapFirm(device, {
    text: answer === 'disable' ? `^${DISABLE_TEXT}$` : '^Cancel$',
    below: { text: DISABLE_MODAL_TEXT }
  })
  await waitGone(ctx, { text: DISABLE_TITLE }, role)
  await device.waitForAnimationToEnd({})
}

/**
 * Denies the one login the security alert asks about. The login library then
 * offers a new password and a new PIN, and this skips both, back to the
 * scene the alert came over.
 */
export async function denySecurityAlert(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapOneOf(device, [
    { text: DENY_TEXT },
    { id: 'securityAlertDenyButton' }
  ])
  // Both scenes have the same button, so each is waited for by its own text:
  for (const text of [NEW_PASSWORD_TEXT, NEW_PIN_TEXT]) {
    await device.assertVisible({ text, timeout: ELEMENT_TIMEOUT_MS })
    await tapOneOf(device, [{ text: '^SKIP$' }, { id: 'headerRightButton' }])
  }
  await waitGone(ctx, { text: NEW_PIN_TEXT }, role)
  await device.waitForAnimationToEnd({})
}
