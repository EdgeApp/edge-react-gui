import type { EdgeE2eContext } from '../core/context'
import { hierarchyTexts } from '../core/device'
import { HEARD_MS } from '../core/network'
import { CheckpointFailure, HarnessError } from '../core/result'
import { stackRequests } from '../core/serverChecks'
import { closeErrorDropdown } from './links'
import { pollUntil, type WaitClock } from './pollUntil'

/** What the app says once the phone has no network (`network_alert_title`). */
export const NO_INTERNET = 'No Internet connection'

/**
 * What the PIN login screen says when the login server cannot be reached
 * (edge-login-ui-rn's `network_error_generic_1s` and
 * `pin_network_error_full_password`): a PIN is checked by the server, and a
 * password opens the account from the phone.
 */
export const PIN_NEEDS_NETWORK =
  'Unable to connect. You may still log into your account with username and password.'

/** How long the login library may try the server before it gives up. */
export const PIN_REFUSAL_MS = 60000

const LOOK_MS = 2000

/**
 * Closes the "No Internet connection" dropdowns that show on an iPhone. The app
 * raises one when the phone has no network at all, which an iPhone comes to
 * during a cut: it gives up on a Wi-Fi that carries nothing after anything from
 * 12 s to more than four minutes (six cuts, December 2026). So none is waited
 * for, and one may show at any time an account is signed in. Any other error
 * fails. An Android phone stays on its Wi-Fi, so none is expected there, and
 * one that shows is left for the checkpoint to fail on.
 */
export async function closeNoInternet(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  if (ctx.platform(role) === 'ios')
    await closeErrorDropdown(ctx, NO_INTERNET, role)
}

/**
 * Checks that the stack has heard nothing from the app since `since`, an offset
 * of its web log taken while the phone's network was cut. A phone that is cut
 * can send nothing, so a request there says that the phone was not cut, which
 * is never the app's failure.
 */
export async function requireSilence(
  ctx: EdgeE2eContext,
  since: number,
  role?: string
): Promise<void> {
  const { control, hosts } = ctx.stack
  const { text } = await control.serverLog('caddy', since)
  const heard = stackRequests(text, hosts, ctx.platform(role))
  if (heard.length === 0) return
  throw new HarnessError(
    `The app sent the stack ${heard.length} request(s) while the network of ${
      role ?? 'the phone'
    } was cut, so it was not cut, and the phone may have changed networks`
  )
}

/**
 * After a PIN is typed with the network cut: waits for the app to refuse it,
 * and answers the web log's offset from which the app must be silent, taken
 * then. A PIN that is not refused is judged by the log first, from the cut
 * on: a phone that reached the server was not cut.
 */
export async function waitForPinRefusal(
  ctx: EdgeE2eContext,
  cutAt: number,
  role?: string,
  clock?: WaitClock
): Promise<number> {
  const { control } = ctx.stack
  try {
    await pollUntil(
      async () => hierarchyTexts(await ctx.device(role).hierarchy()),
      texts => texts.find(text => text.includes(PIN_NEEDS_NETWORK)),
      {
        timeoutMs: PIN_REFUSAL_MS,
        intervalMs: LOOK_MS,
        failure: () =>
          `The PIN login did not say "${PIN_NEEDS_NETWORK}" within ${
            PIN_REFUSAL_MS / 1000
          } s, with no network`,
        clock
      }
    )
  } catch (error: unknown) {
    if (error instanceof CheckpointFailure) {
      await requireSilence(ctx, cutAt, role)
    }
    throw error
  }
  return (await control.serverLog('caddy', 'end')).to
}

/**
 * Restores the phone's network and waits until the stack hears the app again,
 * with no step on the phone: the app recovers by itself.
 */
export async function restoreAndHear(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const { control, hosts } = ctx.stack
  const { to: since } = await control.serverLog('caddy', 'end')
  await ctx.network(role).restore()
  await pollUntil(
    async () =>
      stackRequests(
        (
          await control.serverLog('caddy', since)
        ).text,
        hosts,
        ctx.platform(role)
      ),
    heard => heard[0],
    {
      timeoutMs: HEARD_MS,
      intervalMs: LOOK_MS,
      failure: () =>
        `The app sent the stack nothing within ${
          HEARD_MS / 1000
        } s of getting its network back`,
      clock
    }
  )
}
