import type { EdgeE2eContext, WorldAccount } from '../core/context'
import { stackLinkOf } from '../core/stackLink'
import { signInWithPassword } from './login'
import { dismissModals } from './modals'
import { launchContactsUnasked } from './permissions'

/** How many times the stack link is opened, and the pause between them. */
export const LINK_TRIES = 3
export const LINK_RETRY_MS = 5000
/** How long the app may take to say that it saved the stack. */
const NOTICE_WAIT_MS = 30000

/**
 * Signs in to the account on a phone that starts empty, as a second phone
 * would: the same one, with the app's data cleared. What it then shows of
 * the account came from the sync server. It returns with nothing over the
 * app.
 *
 * Clearing erases the saved stack too, so the stack is saved again as the
 * runner does it: the app refuses the stack link while a login is saved, so
 * the link comes after the clear, and the stack counts from the next launch.
 * `clearState` on a physical iPhone is an uninstall and a reinstall that can
 * still be in progress when the call returns, so a link that shows no notice
 * is opened again after a pause.
 */
export async function signInOnNewPhone(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  role?: string,
  sleep: (ms: number) => Promise<void> = async ms => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
): Promise<void> {
  const device = ctx.device(role)
  const appId = ctx.app(role)
  const link = stackLinkOf(ctx.stack.name)
  await device.clearState({ appId })
  for (let tries = 1; ; ++tries) {
    try {
      await device.openLink({ link })
      // Android asks which app opens the link while another one takes it too:
      await device.tapOn({
        text: 'Just once',
        optional: true,
        platform: 'android',
        timeout: 5000
      })
      await device.assertVisible({
        text: `Test stack set: ${ctx.stack.name}`,
        timeout: NOTICE_WAIT_MS
      })
      break
    } catch (error: unknown) {
      if (tries >= LINK_TRIES) throw error
      const why = error instanceof Error ? error.message : String(error)
      ctx.log(
        `stack link after clearState: try ${tries} of ${LINK_TRIES} failed (${why}); opening it again in ${
          LINK_RETRY_MS / 1000
        } s`
      )
      await sleep(LINK_RETRY_MS)
    }
  }
  await launchContactsUnasked(ctx, role)
  await signInWithPassword(ctx, account, role)
  await dismissModals(ctx, role)
}
