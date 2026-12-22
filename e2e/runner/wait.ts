// No physical device is free for a role: wait up to the settings'
// `deviceWaitMinutes` for one, asking again every 15 seconds, then block,
// naming the need and the devices target, and why no device was free.

import { Blocked } from './errors'

export interface WaitOptions {
  minutes: number
  pollMs?: number
  clock?: () => number
  sleep?: (ms: number) => Promise<void>
  say?: (line: string) => void
  /** Why nothing was free at the last ask, for the block's message. */
  why?: () => string | undefined
}

/**
 * Asks `find` again every `pollMs` until it answers (it leases, so a device
 * another holder takes first is only another poll), or `minutes` pass;
 * then blocks with `no free <what>`, and `why` in parentheses when it says.
 */
export async function waitForDevice<T>(
  find: () => Promise<T | undefined>,
  what: string,
  options: WaitOptions
): Promise<T> {
  const {
    minutes,
    pollMs = 15_000,
    clock = Date.now,
    sleep = async ms => {
      await new Promise(resolve => setTimeout(resolve, ms))
    },
    say = () => undefined,
    why = () => undefined
  } = options
  const until = clock() + minutes * 60_000
  let said = false
  for (;;) {
    const found = await find()
    if (found != null) return found
    if (clock() >= until) {
      const reasons = why()
      throw new Blocked(
        `no free ${what}${reasons == null ? '' : ` (${reasons})`}`
      )
    }
    if (!said) say(`no free ${what} yet; waiting up to ${minutes} min`)
    said = true
    await sleep(pollMs)
  }
}
