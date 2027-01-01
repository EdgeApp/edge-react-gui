import type { EdgeE2eContext, WorldAccount } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  findInHierarchy,
  type HierarchyNode,
  hierarchyTexts
} from '../core/device'
import { BlockedError, HarnessError } from '../core/result'
import {
  PASSWORD_CLEAR,
  PASSWORD_INPUT,
  typeSignIn,
  USERNAME_INPUT
} from './login'
import { dismissSurvey } from './modals'
import { noBounds, notInHierarchy, tapCenter, tapFirm } from './tap'
import { waitGone } from './waitGone'

/** What a "Forget Account" question is answered with. */
export type ForgetAnswer = 'cancel' | 'forget'

const PIN_USERS_BUTTON = 'usernameDropdownButton'
const PASSWORD_USERS_BUTTON = 'userDropdownIcon'

/**
 * Types a PIN on the PIN login screen's own keypad. Each key is matched by
 * its whole label, since the username above the keypad can hold a digit too.
 */
export async function typePin(
  ctx: EdgeE2eContext,
  pin: string,
  role?: string
): Promise<void> {
  for (const digit of pin) {
    await tapFirm(ctx.device(role), { text: `^${digit}$` })
  }
}

/** A PIN that differs from `pin` in every digit. */
export function otherPin(pin: string): string {
  return pin.replace(/\d/g, digit => String((Number(digit) + 1) % 10))
}

/**
 * Kills the app and launches it again without clearing it, up to the PIN
 * login screen of the account that signed in last.
 */
export async function relaunchToPin(
  ctx: EdgeE2eContext,
  username: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const appId = ctx.app(role)
  await device.killApp({ appId })
  await device.launchApp({ appId })
  await device.assertVisible({ text: 'Exit PIN', timeout: 30000 })
  await device.assertVisible({ text: username, timeout: ELEMENT_TIMEOUT_MS })
}

/**
 * How long a tapped tab must stay open before its choice is surely on disk:
 * the app writes it 3 s after the tap (`SAVE_DEFAULT_SCREEN_DELAY`). What the
 * app writes at once, such as that a card was dismissed, has as long, so this
 * must not shrink with that delay alone.
 */
export const SCENE_SAVE_MS = 5000

/**
 * Keeps the app open until the tab just tapped is saved as the one the next
 * login opens; killed before then, the app loses it. It looks at the scene
 * again and again, so it also fails when `shown` goes away. It serves for a
 * card's dismissal too, which the app starts to write at once.
 */
export async function outlastSceneSave(
  ctx: EdgeE2eContext,
  shown: ElementSelector,
  role?: string,
  now: () => number = Date.now
): Promise<void> {
  const deadline = now() + SCENE_SAVE_MS
  do {
    await ctx
      .device(role)
      .assertVisible({ timeout: ELEMENT_TIMEOUT_MS, ...shown })
  } while (now() < deadline)
}

/** What the PIN login screen offers on a phone with an enrolled face or finger. */
export const BIOMETRIC_TEXTS = [
  'Use Face ID',
  'Use Touch ID',
  'Use Fingerprint'
]

/**
 * Blocks the run on a phone with an enrolled face or fingerprint, where the
 * app turns biometric login on at every sign-in and so treats an account
 * with no PIN as one that has one. It reads the PIN login screen of an
 * account that has signed in on this phone.
 */
export async function requireNoBiometrics(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.waitForAnimationToEnd({})
  const texts = hierarchyTexts(await device.hierarchy())
  const offered = BIOMETRIC_TEXTS.find(offer =>
    texts.some(text => text.includes(offer))
  )
  if (offered != null) {
    throw new BlockedError(
      `The phone has an enrolled face or fingerprint: its PIN login shows "${offered}"`
    )
  }
}

/** An account that signs in by PIN. */
interface PinAccount {
  username: string
  pin: string
}

/** Starts the app anew and signs the account in by its PIN. */
export async function relaunchByPin(
  ctx: EdgeE2eContext,
  { username, pin }: PinAccount,
  role?: string
): Promise<void> {
  await relaunchToPin(ctx, username, role)
  await requireNoBiometrics(ctx, role)
  await typePin(ctx, pin, role)
}

/** The same at an install's second login, where an iPhone shows the survey. */
export async function relaunchPastSurvey(
  ctx: EdgeE2eContext,
  account: PinAccount,
  role?: string
): Promise<void> {
  await relaunchByPin(ctx, account, role)
  await dismissSurvey(ctx, role)
}

/** From the PIN login screen, opens the password sign-in scene. */
export async function exitPin(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: 'Exit PIN' })
  await device.assertVisible({
    id: USERNAME_INPUT,
    timeout: ELEMENT_TIMEOUT_MS
  })
}

/**
 * Signs in on the password scene of a phone with saved accounts, where
 * either field may hold text: a refused login leaves its password, and the
 * username is prefilled. The password has a clear button, harmless when it
 * is empty. The tap on the password also shows that button, which an empty,
 * unfocused field sizes to nothing (edge-login-ui-rn's `FilledTextInput`
 * grows it in with focus), so it comes before the tap on the button. The
 * username's clear button lies under the list's chevron, but the field
 * selects its text as it gains focus, so one Backspace empties it; the tap
 * on the password first makes sure it does gain it. Not `eraseText`, which
 * on Android reports success and erases nothing here.
 */
export async function signInAs(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: PASSWORD_INPUT })
  await tapFirm(device, { id: PASSWORD_CLEAR })
  await tapFirm(device, { id: USERNAME_INPUT })
  await device.pressKey({ key: 'Backspace' })
  await typeSignIn(ctx, account, role)
}

/**
 * Opens the PIN login screen's list of saved accounts, by its button or, on
 * a phone that hides the button's id, by the active username on it. `shows`
 * is another saved username, which only the open list has.
 */
export async function openPinUsers(
  ctx: EdgeE2eContext,
  active: string,
  shows: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const screen = await device.hierarchy()
  if (findInHierarchy(screen, { id: PIN_USERS_BUTTON }) != null) {
    await tapFirm(device, { id: PIN_USERS_BUTTON })
  } else {
    const name = findInHierarchy(screen, { text: active })
    if (name == null)
      throw notInHierarchy(`element showing exactly "${active}"`)
    if (name.bounds == null) throw noBounds('the active username')
    await tapCenter(device, { bounds: name.bounds })
  }
  await device.assertVisible({ text: shows, timeout: ELEMENT_TIMEOUT_MS })
  await device.waitForAnimationToEnd({})
}

/**
 * Opens the password scene's list of saved accounts, by its chevron or, on a
 * phone that hides the chevron's id, by where it lies over the username
 * field. `shows` is a saved username the open list has.
 */
export async function openPasswordUsers(
  ctx: EdgeE2eContext,
  shows: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const screen = await device.hierarchy()
  if (findInHierarchy(screen, { id: PASSWORD_USERS_BUTTON }) != null) {
    await tapFirm(device, { id: PASSWORD_USERS_BUTTON })
  } else {
    const field = findInHierarchy(screen, { id: USERNAME_INPUT })
    if (field == null) throw notInHierarchy('username field')
    if (field.bounds == null) throw noBounds('the username field')
    const { x, y, width, height } = field.bounds
    await device.tapOn({
      point: `${Math.round(x + width - height / 2)}, ${Math.round(
        y + height / 2
      )}`
    })
  }
  await device.assertVisible({
    text: shows,
    below: { id: USERNAME_INPUT },
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.waitForAnimationToEnd({})
}

/**
 * Answers the app's question whether to forget an account, once it names
 * `username`. The buttons are matched whole, since the title holds the word
 * "Forget" too.
 */
export async function answerForget(
  ctx: EdgeE2eContext,
  username: string,
  answer: ForgetAnswer,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const question = { text: `forget the account ${username} from this device` }
  await device.assertVisible({ ...question, timeout: ELEMENT_TIMEOUT_MS })
  await tapFirm(device, {
    text: answer === 'forget' ? '^Forget$' : '^Cancel$'
  })
  await waitGone(ctx, question, role)
  await device.waitForAnimationToEnd({})
}

/** A font glyph's characters, as an icon's text: Unicode's private use area. */
const GLYPHS = /[\uE000-\uF8FF]/g

/**
 * What a text shows besides `username` and icons: a phone gives an icon's
 * font glyph as a text, alone or joined to a label with ", ".
 */
function besides(text: string, username: string): string[] {
  return text
    .replace(GLYPHS, '')
    .split(',')
    .map(part => part.trim())
    .filter(part => part !== '' && part !== username)
}

/**
 * Taps an account's delete button in an open list whose button ids the phone
 * hides: it lies between the username's right edge and its row's. The
 * username field can hold the same name, so on the password scene only a
 * name wholly below that field counts. The row is the nearest ancestor that
 * reaches past the name, and it holds no other text but icons, such as the
 * delete button's own glyph.
 */
async function tapBesideName(
  device: EdgeDevice,
  screen: HierarchyNode,
  username: string
): Promise<void> {
  const field = findInHierarchy(screen, { id: USERNAME_INPUT })
  if (field != null && field.bounds == null)
    throw noBounds('the username field')
  const top =
    field?.bounds == null ? -Infinity : field.bounds.y + field.bounds.height
  const [name, ...ancestors] =
    pathTo(
      screen,
      ({ text, id, bounds }) =>
        text === username &&
        id !== USERNAME_INPUT &&
        (bounds == null || bounds.y >= top)
    ) ?? []
  if (name == null) {
    const where = field == null ? '' : ' below the username field'
    throw notInHierarchy(`element showing exactly "${username}"${where}`)
  }
  if (name.bounds == null) throw noBounds(`${username} in the list`)
  const { x, y, width, height } = name.bounds
  const right = x + width
  const row = ancestors.find(
    ({ bounds }) => bounds != null && bounds.x + bounds.width > right
  )
  if (row?.bounds == null) {
    throw notInHierarchy(`element around "${username}" that reaches past it`)
  }
  // An ancestor with any other text is not this account's row alone:
  const other = hierarchyTexts(row).flatMap(text => besides(text, username))
  if (other.length > 0) {
    throw new HarnessError(
      `The nearest element that reaches past "${username}" also shows "${other[0]}", so it is not that account's row alone`
    )
  }
  const rowRight = row.bounds.x + row.bounds.width
  await device.tapOn({
    point: `${Math.round((right + rowRight) / 2)}, ${Math.round(
      y + height / 2
    )}`
  })
}

/** The first element that matches, then its ancestors, the nearest first. */
function pathTo(
  node: HierarchyNode,
  matches: (node: HierarchyNode) => boolean
): HierarchyNode[] | undefined {
  if (matches(node)) return [node]
  for (const child of node.children ?? []) {
    const found = pathTo(child, matches)
    if (found != null) return [...found, node]
  }
}

/**
 * In an open list of saved accounts on a login screen, asks to forget one
 * and answers `cancel` or `forget`.
 */
export async function forgetUser(
  ctx: EdgeE2eContext,
  username: string,
  answer: ForgetAnswer,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const id = `${username}.deleteIcon`
  const screen = await device.hierarchy()
  if (findInHierarchy(screen, { id }) != null) {
    await tapFirm(device, { id })
  } else {
    await tapBesideName(device, screen, username)
  }
  await answerForget(ctx, username, answer, role)
}
