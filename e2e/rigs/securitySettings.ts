import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  hierarchyTexts
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import { goBack } from './navigation'
import { pollUntil, type WaitClock } from './pollUntil'
import { openSideMenu, SETTINGS_SCROLL_MS } from './sideMenu'
import { tapFirm } from './tap'

/**
 * The row at the head of Settings' account section while its locked rows
 * are locked (`settings_button_unlock_settings`). A session starts locked.
 */
export const SETTINGS_LOCKED = 'Tap to Unlock Account Settings'

/** The same row once they are unlocked (`settings_button_lock_settings`). */
export const SETTINGS_UNLOCKED = 'Tap to Lock Account Settings'

/** The pause between two looks at Settings' lock row. */
export const LOCK_POLL_MS = 1000

/** The input of the app's password modal (`TextInputModal`'s `testID`). */
const PASSWORD_INPUT_ID = 'textInputModal.textInput'

/**
 * The header's menu button, which the scenes that set
 * `headerRight: () => null` in `Main.tsx` (Password Recovery, Duress Mode
 * and Set Duress PIN among them) do not show.
 */
const MENU_BUTTON_ID = 'sideMenuButton'

/** How many scenes `logOutToPin` goes back to reach one with the menu button. */
export const MENU_BACK_LIMIT = 3

/** The PIN login screen's back button (login-ui's `exit_pin`). */
export const EXIT_PIN = 'Exit PIN'

/**
 * How long a logout may take to reach the PIN login screen: the app closes
 * the account and its wallets first.
 */
export const LOGOUT_MS = 30000

/** Either text of the lock row, as a phone pattern. */
export const LOCK_ROW_PATTERN = 'Tap to (Un)?[Ll]ock Account Settings'

/**
 * From a scene with the menu button, opens Settings through the side menu.
 * Never from Settings itself: the drawer over Settings can take a tap meant
 * for its Settings row on another row.
 */
export async function openSettingsFromDrawer(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await openSideMenu(ctx, role)
  // The drawer's row by its whole label, scrolled into view first: on a
  // tall Android phone it can lie below the drawer's fold:
  await device.scrollUntilVisible({
    element: { text: '^Settings$' },
    direction: 'DOWN',
    timeout: ELEMENT_TIMEOUT_MS
  })
  await tapFirm(device, { text: '^Settings$' })
  await device.waitForAnimationToEnd({})
}

/** Whether a screen's texts show Settings locked, unlocked, or neither. */
function lockStateIn(texts: string[]): boolean | undefined {
  if (texts.some(text => text.includes(SETTINGS_LOCKED))) return true
  if (texts.some(text => text.includes(SETTINGS_UNLOCKED))) return false
  return undefined
}

/**
 * Opens Settings' row `row` (Password Recovery, Duress Mode, …), one of the
 * rows Settings locks, from a scene with the menu button or from Settings
 * itself, which it does not open again: the drawer over Settings can take a
 * tap meant for its Settings row on another row. A locked row asks for the
 * account's password first (`hasLock` in `SettingsScene.tsx`), which this
 * types into the password modal's input and submits. A row of Settings
 * already unlocked this session opens at once, so the rig reads the lock
 * row first, scrolling up to it on a Settings left scrolled down.
 */
export async function openLockedSettingsRow(
  ctx: EdgeE2eContext,
  row: string,
  password: string,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  const shown = hierarchyTexts(await device.hierarchy())
  const onSettings =
    lockStateIn(shown) != null || shown.some(text => text.includes(row))
  if (!onSettings) {
    await openSettingsFromDrawer(ctx, role)
  } else if (lockStateIn(shown) == null) {
    await device.scrollUntilVisible({
      element: { text: LOCK_ROW_PATTERN },
      direction: 'UP',
      timeout: SETTINGS_SCROLL_MS
    })
  }
  const locked = await pollUntil(
    async () => hierarchyTexts(await device.hierarchy()),
    lockStateIn,
    {
      timeoutMs: ELEMENT_TIMEOUT_MS,
      intervalMs: LOCK_POLL_MS,
      failure: texts =>
        `Settings shows no lock row within ${
          ELEMENT_TIMEOUT_MS / 1000
        } s, showing: ${texts.join(' | ')}`,
      clock
    }
  )
  await device.scrollUntilVisible({
    element: { text: row },
    direction: 'DOWN',
    timeout: SETTINGS_SCROLL_MS
  })
  await tapFirm(device, { text: row })
  if (!locked) return
  await tapFirm(device, { id: PASSWORD_INPUT_ID })
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
  await device.waitForAnimationToEnd({})
}

/**
 * From any scene of a signed-in session, logs out to the PIN login screen.
 * Some scenes, Password Recovery and Duress Mode among them, have no menu
 * button, so it goes back until one shows, at most `MENU_BACK_LIMIT` times.
 * Then the side menu's `Logout`, and the PIN login screen, which shows
 * `Exit PIN` and the account's username.
 */
export async function logOutToPin(
  ctx: EdgeE2eContext,
  username: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  for (let backs = 0; ; ++backs) {
    const screen = await device.hierarchy()
    if (findInHierarchy(screen, { id: MENU_BUTTON_ID }) != null) break
    if (backs >= MENU_BACK_LIMIT)
      throw new CheckpointFailure(
        `no menu button after going back ${MENU_BACK_LIMIT} times, showing: ${hierarchyTexts(
          screen
        ).join(' | ')}`
      )
    await goBack(ctx, role)
  }
  await openSideMenu(ctx, role)
  // The drawer's last row, below its fold on a tall phone:
  await device.scrollUntilVisible({
    element: { text: '^Logout$' },
    direction: 'DOWN',
    timeout: ELEMENT_TIMEOUT_MS
  })
  await tapFirm(device, { text: '^Logout$' })
  await device.assertVisible({ text: EXIT_PIN, timeout: LOGOUT_MS })
  await device.assertVisible({ text: username, timeout: ELEMENT_TIMEOUT_MS })
}

/**
 * On the PIN login screen, taps each digit of the PIN on its keypad, by the
 * key's whole label: the username above it can hold the same digit.
 */
export async function typeLoginPin(
  ctx: EdgeE2eContext,
  pin: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  for (const digit of pin) {
    await tapFirm(device, { text: `^${digit}$` })
  }
}

/** A PIN that never equals `pin`: each of its digits plus one, mod 10. */
export const otherPin = (pin: string): string =>
  pin.replace(/\d/g, digit => String((Number(digit) + 1) % 10))

/**
 * On a scene that takes a PIN in a hidden input (login-ui's change-PIN
 * scene, Set Duress PIN), types it one digit at a time, since an iPhone
 * loses digits typed at once, then taps `button` by its whole label. It
 * types into the input that has focus: such a scene focuses it as it opens.
 */
export async function typeHiddenPin(
  ctx: EdgeE2eContext,
  pin: string,
  button: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  for (const digit of pin) {
    await device.inputText({ text: digit })
  }
  await tapFirm(device, { text: `^${button}$` })
}
