import type { Credentials, EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { reachPasswords, setPassword, typeNewPin } from './credentials'
import { openPasswordSignIn } from './login'
import { declineNotifications, dismissWeb3Offer } from './modals'
import { tapFirm } from './tap'
import { waitGone } from './waitGone'

/**
 * How long the review scene may take to show Create after Confirm, while the
 * login server makes the account.
 */
const REVIEW_MS = 60000

/** How long a new account may take to log in after Create. */
const LOGIN_MS = 60000

/** How each of the four terms of a full account begins. */
export const TERMS = [
  'I understand that my funds are held securely',
  'I understand that if I lose this device',
  'I understand that if I lose my username and password',
  'I understand that I am responsible for safekeeping'
]

/**
 * From the welcome screen to the username scene of a new full account. The
 * welcome screen's own button makes a guest account, which asks for no
 * username, so the way there is the password sign-in's "Create account". It
 * does not wait for the scene's text, which a CAPTCHA may cover at once.
 */
export async function openSignUp(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await openPasswordSignIn(ctx, role)
  await tapFirm(ctx.device(role), { text: 'Create account' })
}

/**
 * From the password scene to the end of a sign-up, or of a guest account's
 * backup: the password, the PIN when one is given, the four terms, and the
 * review scene's Create. A new account sets a PIN; a backup keeps its own.
 */
export async function finishSignUp(
  ctx: EdgeE2eContext,
  secrets: Pick<Credentials, 'password'> & Partial<Pick<Credentials, 'pin'>>,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await reachPasswords(ctx, role)
  await setPassword(ctx, secrets.password, role)
  if (secrets.pin != null) await typeNewPin(ctx, secrets.pin, 'Next', role)
  for (const term of TERMS) await tapFirm(device, { text: term })
  await tapFirm(device, { text: '^Confirm$' })
  await createReviewed(ctx, undefined, role)
}

/**
 * On the way from Confirm to the review scene, waits for that scene, does
 * what `review` does there, and taps its Create.
 */
export async function createReviewed(
  ctx: EdgeE2eContext,
  review?: () => Promise<void>,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  // The review scene slides its button in, which can swallow a tap:
  await device.assertVisible({ text: '^Create$', timeout: REVIEW_MS })
  await device.waitForAnimationToEnd({})
  await review?.()
  await tapFirm(device, { text: '^Create$' })
  await waitGone(ctx, { text: '^Create$' }, role)
}

/**
 * Takes a new account from its choice of wallets to Home, with nothing over
 * it. On an iPhone's first login the notifications sheet covers that scene,
 * and its Cancel lies where Next does, so the sheet goes first. The "How did
 * you discover Edge?" survey never comes after a sign-up.
 */
export async function landOnHome(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: 'Choose Wallets to Add',
    timeout: LOGIN_MS
  })
  await declineNotifications(ctx, role)
  await device.waitForAnimationToEnd({})
  await tapFirm(device, { id: 'nextButton' })
  await dismissWeb3Offer(ctx, role)
  await device.assertVisible({
    text: 'Buy Crypto',
    timeout: ELEMENT_TIMEOUT_MS
  })
}
