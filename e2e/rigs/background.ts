import type { EdgeE2eContext } from '../core/context'
import { frontAppOf } from '../core/device'
import { HarnessError } from '../core/result'
import type { WaitClock } from './pollUntil'

/** The pause between looks at which app is in front. */
export const AWAY_LOOK_MS = 5000

/**
 * Leaves the app for the phone's home screen, stays away for `awayMs`, and
 * brings the app back to the front. Nothing here ends the app:
 * `stopApp: false` is what keeps an Android phone's `launchApp` from starting it
 * anew, which would sign the account out by itself.
 *
 * It answers how long the app was away, which the last look and the launch
 * make a little longer than asked. An app that is in front before the time is
 * up was not brought there by this scenario, so nothing can be said of its
 * timer. Nor can it when no look could name another app: the Home key may have
 * been lost.
 *
 * It cannot tell an app that the phone's system ended in the meantime: Mason
 * names the app in front and no process, and the launch then starts the app
 * anew, on the PIN login that a logout shows too.
 */
export async function stayAway(
  ctx: EdgeE2eContext,
  awayMs: number,
  role?: string,
  clock: Partial<WaitClock> = {}
): Promise<number> {
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock
  const device = ctx.device(role)
  const appId = ctx.app(role)
  await device.pressKey({ key: 'Home' })
  const leftAt = now()
  const deadline = leftAt + awayMs
  let sawOther = false
  while (now() < deadline) {
    await sleep(Math.min(AWAY_LOOK_MS, deadline - now()))
    const front = await frontAppOf(device)
    if (front === appId) {
      throw new HarnessError(
        `The app was in front again ${Math.round(
          (now() - leftAt) / 1000
        )} s after the Home key, before the scenario brought it back`
      )
    }
    if (front != null) sawOther = true
  }
  if (!sawOther) {
    throw new HarnessError(
      'The phone never said which app was in front after the Home key, so the app may not have left it'
    )
  }
  await device.launchApp({ appId, stopApp: false })
  return now() - leftAt
}
