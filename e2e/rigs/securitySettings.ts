import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  hierarchyTexts
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import { goBack } from './navigation'
import { pollUntil, type WaitClock } from './pollUntil'
import { openSettings, openSideMenu, SETTINGS_SCROLL_MS } from './sideMenu'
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

/** The header's menu button, which a scene without one (`headerRight: () => null`) lacks. */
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

/**
 * From a scene with the menu button, opens Settings' row `row` (Password
 * Recovery, Duress Mode, …), one of the rows Settings locks. A locked row
 * asks for the account's password first (`hasLock` in `SettingsScene.tsx`),
 * which this types into the password modal's input and submits. A row of
 * Settings already unlocked this session opens at once, so the rig looks at
 * the lock row before it scrolls.
 */
export async function openLockedSettingsRow(
  ctx: EdgeE2eContext,
  row: string,
  password: string,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  await openSideMenu(ctx, role)
  await openSettings(ctx, role)
  const locked = await pollUntil(
    async () => hierarchyTexts(await device.hierarchy()),
    texts =>
      texts.some(text => text.includes(SETTINGS_LOCKED))
        ? true
        : texts.some(text => text.includes(SETTINGS_UNLOCKED))
        ? false
        : undefined,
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
