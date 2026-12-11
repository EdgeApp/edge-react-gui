import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'

/**
 * Dismisses what a first login may put up: the notifications sheet, the
 * "How did you discover Edge?" survey and the web3 handle offer. Each is
 * optional, since which ones show depends on the account and the device.
 */
export async function dismissModals(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.tapOn({
    text: 'Cancel',
    below: { text: 'Security is Our Priority' },
    optional: true,
    timeout: ELEMENT_TIMEOUT_MS
  })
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
