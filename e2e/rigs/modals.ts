import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'

export interface DismissOptions {
  /**
   * `enable` grants notifications: Enable on the login's "Security is Our
   * Priority" sheet, then Allow on the phone's own prompt. Only a scenario
   * that waits for a real push asks for it; the default declines with Cancel.
   */
  notifications?: 'cancel' | 'enable'
}

/** The install survey's title (`src/locales/strings/enUS.json`). */
export const SURVEY_TITLE = 'How Did You Discover Edge?'
/** Its button that closes it without an answer. */
export const SURVEY_DISMISS = { text: 'Dismiss', below: { text: SURVEY_TITLE } }

/**
 * Dismisses the "How did you discover Edge?" survey if it shows. It shows
 * once per install, and an iPhone's notifications sheet puts it off from the
 * first login to the second, so a scenario calls this after its second login
 * to an existing account, to whichever account (creating an account does not
 * count).
 */
export async function dismissSurvey(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await ctx.device(role).tapOn({
    ...SURVEY_DISMISS,
    optional: true,
    timeout: ELEMENT_TIMEOUT_MS
  })
}

/**
 * Declines the "Security is Our Priority" sheet, which asks to allow
 * notifications, if it shows. It covers the scene that follows a login or a
 * sign-up, until the install has allowed or declined them.
 */
export async function declineNotifications(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await ctx.device(role).tapOn({
    text: 'Cancel',
    below: { text: 'Security is Our Priority' },
    optional: true,
    timeout: ELEMENT_TIMEOUT_MS
  })
}

/**
 * Dismisses what a first login may put up: the notifications sheet, the
 * "How did you discover Edge?" survey and the web3 handle offer. Each is
 * optional, since which ones show depends on the account and the device.
 */
export async function dismissModals(
  ctx: EdgeE2eContext,
  role?: string,
  options: DismissOptions = {}
): Promise<void> {
  const device = ctx.device(role)
  const enable = options.notifications === 'enable'
  if (!enable) await declineNotifications(ctx, role)
  else {
    // A phone matches `text` against part of a label. Behind the sheet an
    // iPhone also lists the wallet list's 2FA card, "Secure Your Account,
    // Enable Two-Factor Authentication …", which lies below the title too, so
    // Enable takes the button's whole label:
    await device.tapOn({
      text: '^Enable$',
      below: { text: 'Security is Our Priority' },
      optional: true,
      timeout: ELEMENT_TIMEOUT_MS
    })
    // The phone's prompt (iOS, and Android 13 or later). On a phone Mason
    // matches `text` as a regular expression when it looks like one, and
    // ignores the web-only `textRegex`. The anchors take the whole label, so
    // "Don't Allow" never matches:
    await device.tapOn({
      text: '^Allow$',
      optional: true,
      timeout: ELEMENT_TIMEOUT_MS
    })
  }
  await dismissSurvey(ctx, role)
  await dismissWeb3Offer(ctx, role)
}

/**
 * Declines the "Claim Your Web3 Handle" offer if it shows, as a new account's
 * first visit to Home may put it up.
 */
export async function dismissWeb3Offer(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await ctx.device(role).tapOn({
    text: 'Not Now',
    below: { text: 'Claim Your Web3 Handle' },
    optional: true,
    timeout: ELEMENT_TIMEOUT_MS
  })
}
