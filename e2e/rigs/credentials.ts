import type { EdgeE2eContext } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findInHierarchy
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import { CHALLENGE_TITLE, closeChallenge } from './challengeModal'
import { elementsIn, READ_PAUSE_MS } from './readHierarchy'
import { readUntil } from './readUntil'
import { tapFirm } from './tap'
import { waitGone } from './waitGone'

/**
 * The fields of edge-login-ui-rn's username and password scenes. It gives
 * them no `testID`, so their inputs are told apart by their order alone.
 */
const UNNAMED_INPUT = 'undefined.textInput'
const UNNAMED_CLEAR = 'undefined.clearIcon'

/** How many times a username is typed before the scene counts as not taking it. */
export const USERNAME_TRIES = 3

/** The titles of the scenes that make an account, in their order. */
export const USERNAME_TITLE = 'Choose Username'
export const PASSWORD_TITLE = 'Set Password'
export const PIN_TITLE = 'Set PIN'
export const TERMS_TITLE = 'Account Confirmation'

/** What the username scene says of the name in its field. */
export const NAME_FREE = 'Username available'
export const NAME_TAKEN = 'Username already exists'
export const NAME_SHORT = 'Minimum 3 characters'
export const NAME_NOT_ASCII = 'Must only be ascii characters'

/**
 * How long the login server may take to say whether a name is free: once the
 * scene was still asking after 15 s.
 */
export const NAME_CHECK_MS = 30000

/** What every scene that sets a PIN says. */
export const PIN_SCENE_TEXT = 'Your PIN is a 4 digit code'

/**
 * Answers the modal that asks for the account's password before Settings'
 * account rows open. Enter submits it, since some Android keyboards cover
 * the modal's button.
 */
export async function confirmPassword(
  ctx: EdgeE2eContext,
  password: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: 'Confirm Password',
    timeout: ELEMENT_TIMEOUT_MS
  })
  await tapFirm(device, { id: 'textInputModal.textInput' })
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
}

/**
 * Types a PIN on a scene that sets one, Change PIN or a new account's Set
 * PIN, and taps `button`. These have no keypad of their own: a hidden input
 * takes focus by itself and reads the phone's keyboard, so the PIN goes in
 * as text, a digit at a time, since the input loses digits typed at once on
 * an iPhone. `typePin` is for the PIN login screen alone.
 */
export async function typeNewPin(
  ctx: EdgeE2eContext,
  pin: string,
  button: 'Done' | 'Next',
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: PIN_SCENE_TEXT,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.waitForAnimationToEnd({})
  for (const digit of pin) await device.inputText({ text: digit })
  // The last digit closes the keyboard, which covers the button until then.
  // An iPhone lists the keyboard's keys:
  await waitGone(ctx, { text: '^1$' }, role)
  await device.waitForAnimationToEnd({})
  await tapFirm(device, { text: `^${button}$` })
}

/**
 * Sets a password on the password scene: fills its two fields, moving from
 * the first to the second with Enter, and submits with Enter.
 */
export async function setPassword(
  ctx: EdgeE2eContext,
  password: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: UNNAMED_INPUT, index: '0' })
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
  await device.waitForAnimationToEnd({})
  await device.inputText({ text: password })
  await device.pressKey({ key: 'Enter' })
}

/**
 * Waits for the password scene of a new account. The username scene before it
 * has a field with the same id, which a tap that comes too early would land
 * on.
 */
export async function reachPasswords(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: PASSWORD_TITLE,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.waitForAnimationToEnd({})
}

/** Gives the focus to a field that has no `testID`, by its place. */
export async function focusUnnamed(
  device: EdgeDevice,
  index: number = 0
): Promise<void> {
  await tapFirm(device, { id: UNNAMED_INPUT, index: String(index) })
}

/**
 * Empties a field that has no `testID` of its own, by its place among those
 * on the screen, and types into it. The field has the focus already, since an
 * empty one shows its clear button only then. A tap on that button takes the focus of a field
 * that was empty already, so the field is tapped again.
 */
export async function refillUnnamed(
  device: EdgeDevice,
  text: string,
  index: number = 0
): Promise<void> {
  await tapFirm(device, { id: UNNAMED_CLEAR, index: String(index) })
  await focusUnnamed(device, index)
  await device.inputText({ text })
}

/**
 * Types two texts into the password scene's two fields, which may hold
 * others, and submits them with Enter. The scene stays when it refuses them.
 */
export async function typePasswords(
  ctx: EdgeE2eContext,
  password: string,
  confirmation: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await reachPasswords(ctx, role)
  const fields = [password, confirmation]
  for (const [i, text] of fields.entries()) {
    // Enter moved the focus on to the second field, clear of the keyboard:
    if (i === 0) await focusUnnamed(device)
    await device.waitForAnimationToEnd({})
    await refillUnnamed(device, text, i)
    await device.pressKey({ key: 'Enter' })
  }
  await device.waitForAnimationToEnd({})
}

/** Fails unless both fields of the password scene are empty. */
export async function expectNoPasswords(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  // As the last read found them, and never what they hold:
  let fields = 0
  let filled = 0
  const empty = await readUntil(
    ctx.device(role),
    ELEMENT_TIMEOUT_MS,
    tree => {
      const found = elementsIn(tree).filter(({ id }) => id === UNNAMED_INPUT)
      fields = found.length
      filled = found.filter(({ text }) => (text ?? '') !== '').length
      return fields === 2 && filled === 0 ? true : undefined
    },
    READ_PAUSE_MS
  )
  if (empty === true) return
  throw new CheckpointFailure(
    fields === 2
      ? `${filled} of the 2 password fields still hold text`
      : `The password scene's 2 fields are not on screen, but ${fields}`
  )
}

/** The username field as the last read found it. */
interface UsernameField {
  /** Its text, empty when it has none. */
  text: string
  /** A challenge lies over the scene, so a tap would land on that. */
  covered: boolean
}

/**
 * Reads the username field until it holds `text`, or the time is up, and
 * answers the last read. Both phones list the field by its id with its text
 * as the node's own, under a challenge too, and an empty one with no text.
 * So a field that no read has by then is the app's failure: it crashed, or
 * left the scene.
 */
async function readUsername(
  device: EdgeDevice,
  text: string
): Promise<UsernameField> {
  const last: { field?: UsernameField } = {}
  await readUntil(
    device,
    ELEMENT_TIMEOUT_MS,
    tree => {
      const node = findInHierarchy(tree, { id: UNNAMED_INPUT })
      last.field =
        node == null
          ? undefined
          : {
              text: node.text ?? '',
              covered: findInHierarchy(tree, { text: CHALLENGE_TITLE }) != null
            }
      return last.field?.text === text ? true : undefined
    },
    READ_PAUSE_MS
  )
  if (last.field == null) {
    throw new CheckpointFailure('The username field is not on screen')
  }
  return last.field
}

/**
 * Says how the username field differs from the name typed. It gives lengths
 * and not the text, since the password scene's field has the same id.
 */
const describeField = (held: string, username: string): string =>
  held === ''
    ? 'is empty'
    : `holds ${held.length} characters that are not the ${username.length} of the name`

/**
 * Types a username on the username scene, which may hold another, and returns
 * once the field holds exactly that name. A phone can lose typed text, or a
 * tap on the clear button, so each try empties the field, sees it empty and
 * only then types: a name is never typed after text already there. On a stack
 * that asks for a CAPTCHA the scene raises one for the wrong name too, which
 * covers the field, so that one is closed before the next try.
 *
 * The scene then asks the login server whether the name is free, which this
 * does not wait for: a CAPTCHA may come first.
 *
 * `held` is the name the field must then hold, when it is not the one typed:
 * the scene turns capitals into small letters.
 */
export async function typeUsername(
  ctx: EdgeE2eContext,
  username: string,
  role?: string,
  held: string = username
): Promise<void> {
  const device = ctx.device(role)
  let problem = ''
  for (let i = 1; i <= USERNAME_TRIES; ++i) {
    await tapFirm(device, { id: UNNAMED_CLEAR })
    let field = await readUsername(device, '')
    if (field.text === '') {
      await tapFirm(device, { id: UNNAMED_INPUT })
      await device.inputText({ text: username })
      field = await readUsername(device, held)
      if (field.text === held) return
      problem = `after the name was typed the field ${describeField(
        field.text,
        username
      )}`
    } else {
      problem = `after a tap on its clear button the field ${describeField(
        field.text,
        username
      )}`
    }
    ctx.log(`username, try ${i} of ${USERNAME_TRIES}: ${problem}`)
    if (field.covered && i < USERNAME_TRIES) {
      ctx.log('closing the challenge that the wrong name raised')
      await closeChallenge(ctx, role)
    }
  }
  throw new CheckpointFailure(
    `The username field did not take the name in ${USERNAME_TRIES} tries: ${problem}`
  )
}

/**
 * Goes on from the username scene once the login server says the name is
 * free. It reads the field again first, since text a phone delivers late
 * could have changed the name after `typeUsername` saw it.
 */
export async function acceptUsername(
  ctx: EdgeE2eContext,
  username: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: NAME_FREE,
    timeout: NAME_CHECK_MS
  })
  const { text } = await readUsername(device, username)
  if (text !== username) {
    throw new CheckpointFailure(
      `The username changed before Next: the field ${describeField(
        text,
        username
      )}`
    )
  }
  await tapFirm(device, { text: '^Next$' })
}

/**
 * Chooses a username on the username scene: types it, and goes on once the
 * login server says the name is free.
 */
export async function pickUsername(
  ctx: EdgeE2eContext,
  username: string,
  role?: string
): Promise<void> {
  await typeUsername(ctx, username, role)
  await acceptUsername(ctx, username, role)
}
