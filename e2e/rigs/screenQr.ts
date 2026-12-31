import jsQR from 'jsqr'

import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { decodePng } from '../core/imageMask'
import { pollUntil, type WaitClock } from './pollUntil'

/** The pause between two looks for the code. */
export const QR_POLL_MS = 500

/** Which code to wait for. */
export interface WantedQr {
  /** What the code's text must match, such as the start of a link. */
  match: RegExp
  /** A text it must differ from, such as the link the screen showed before. */
  not?: string
  role?: string
}

/**
 * Reads the QR code on the phone's screen, for a link the app shows in no
 * other way. It looks again until it reads the wanted one, since the modal
 * that holds it may still be sliding in, or still show the code before.
 *
 * The code can be a secret, so nothing here saves the picture or quotes the
 * text: not the log, and not a failure. It refuses a spec without
 * `showsKeys: true`, with which Mason keeps no picture of a step that fails
 * with the code on the screen. Take no checkpoint there.
 *
 * Of a wallet share's two links, the one that requests wallets, which is the
 * one the app shows, is not a key and may be logged: the keys are encrypted to
 * the account that asked. The one that offers wallets is a secret while the
 * offer is open, since the first account to answer it gets the keys.
 */
export async function readScreenQr(
  ctx: EdgeE2eContext,
  wanted: WantedQr,
  clock?: WaitClock
): Promise<string> {
  ctx.requireShowsKeys('readScreenQr')
  const { match, not, role } = wanted
  const device = ctx.device(role)
  return await pollUntil(
    async () => {
      const { data, height, width } = decodePng(await device.screenshot())
      return jsQR(new Uint8ClampedArray(data), width, height)?.data ?? ''
    },
    // jsQR answers an empty text for a code whose contents it cannot read:
    text =>
      text !== '' && text !== not && text.search(match) >= 0 ? text : undefined,
    {
      timeoutMs: ELEMENT_TIMEOUT_MS,
      intervalMs: QR_POLL_MS,
      failure: text =>
        text === ''
          ? 'The screen showed no QR code that can be read'
          : 'The screen showed a QR code, but not the one asked for',
      clock
    }
  )
}
