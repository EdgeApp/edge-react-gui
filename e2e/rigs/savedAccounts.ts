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
import { typeSignIn } from './login'
import { tapFirm } from './tap'

/** What a "Forget Account" question is answered with. */
export type ForgetAnswer = 'cancel' | 'forget'

const USERNAME_INPUT = 'usernameFormField.textInput'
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
 * the app writes it 3 s after the tap (`SAVE_DEFAULT_SCREEN_DELAY`).
 */
export const SCENE_SAVE_MS = 5000

/**
 * Keeps the app open until the tab just tapped is saved as the one the next
 * login opens; killed before then, the app loses it. It looks at the scene
 * again and again, so it also fails when `shown` goes away.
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
 * is empty. The username's lies under the list's chevron, but the field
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
  await tapFirm(device, { id: 'passwordFormField.textInput' })
  await tapFirm(device, { id: 'passwordFormField.clearIcon' })
  await tapFirm(device, { id: USERNAME_INPUT })
  await device.pressKey({ key: 'Backspace' })
  await typeSignIn(ctx, account, role)
}

/** Thrown where a tap would have to guess an element's position. */
const noBounds = (what: string): HarnessError =>
  new HarnessError(`The hierarchy gives no bounds for ${what}`)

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
    const bounds = findInHierarchy(screen, { text: active })?.bounds
    if (bounds == null) throw noBounds('the active username')
    const { x, y, width, height } = bounds
    await device.tapOn({
      point: `${Math.round(x + width / 2)}, ${Math.round(y + height / 2)}`
    })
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
    const bounds = findInHierarchy(screen, { id: USERNAME_INPUT })?.bounds
    if (bounds == null) throw noBounds('the username field')
    const { x, y, width, height } = bounds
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
  await device.assertNotVisible({ ...question, timeout: ELEMENT_TIMEOUT_MS })
  await device.waitForAnimationToEnd({})
}

/**
 * Taps an account's delete button in an open list whose button ids the phone
 * hides: it lies between the username's right edge and its row's. The
 * username field can hold the same name, so on the password scene only a
 * name wholly below that field counts.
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
  if (name?.bounds == null) throw noBounds(`${username} in the list`)
  const { x, y, width, height } = name.bounds
  const right = x + width
  const row = ancestors.find(
    ({ bounds }) => bounds != null && bounds.x + bounds.width > right
  )
  // An ancestor with any other text is not this account's row alone:
  if (
    row?.bounds == null ||
    hierarchyTexts(row).some(text => text !== username)
  ) {
    throw noBounds(`the row of ${username}`)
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
