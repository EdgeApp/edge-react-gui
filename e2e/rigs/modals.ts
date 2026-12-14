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
  // A phone matches `text` against part of a label. Behind the sheet an
  // iPhone also lists the wallet list's 2FA card, "Secure Your Account,
  // Enable Two-Factor Authentication …", which lies below the title too, so
  // Enable takes the button's whole label:
  await device.tapOn({
    text: enable ? '^Enable$' : 'Cancel',
    below: { text: 'Security is Our Priority' },
    optional: true,
    timeout: ELEMENT_TIMEOUT_MS
  })
  if (enable) {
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
  await device.tapOn({
    text: 'Dismiss',
    below: { text: 'How Did You Discover Edge?' },
    optional: true,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await device.tapOn({
    text: 'Not Now',
    below: { text: 'Claim Your Web3 Handle' },
    optional: true,
    timeout: ELEMENT_TIMEOUT_MS
  })
}
