import jsQR from 'jsqr'

import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { decodePng } from '../core/imageMask'
import { pollUntil, type WaitClock } from './pollUntil'

/** The pause between two looks for the code. */
export const QR_POLL_MS = 500

/**
 * Reads the QR code on the phone's screen, for a link the app shows in no
 * other way. It looks again until a code can be read, since the modal that
 * holds one may still be sliding in.
 *
 * The code can be a secret, such as a wallet share's link, so nothing here
 * saves the picture or quotes the text: not the log, and not a failure. The
 * spec declares `showsKeys: true`, so that Mason keeps no picture of a step
 * that fails with the code on the screen, and takes no checkpoint there.
 */
export async function readScreenQr(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<string> {
  const device = ctx.device(role)
  return await pollUntil(
    async () => {
      const { data, height, width } = decodePng(await device.screenshot())
      return jsQR(Uint8ClampedArray.from(data), width, height)?.data
    },
    // jsQR answers an empty text for a code whose contents it cannot read:
    text => (text === '' ? undefined : text),
    {
      timeoutMs: ELEMENT_TIMEOUT_MS,
      intervalMs: QR_POLL_MS,
      failure: () => 'The screen showed no QR code that can be read',
      clock
    }
  )
}
