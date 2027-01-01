import { errorMessage } from '../../src/util/errorMessage'
import type { EdgeE2eContext, WorldAccount } from '../core/context'
import { hierarchyTexts, isCommandFailure } from '../core/device'
import { HarnessError } from '../core/result'
import { stackLinkOf } from '../core/stackLink'
import { OFF_STACK_RETRY_MS, OFF_STACK_TRIES } from './launch'
import { signInWithPassword } from './login'
import { dismissModals } from './modals'
import { launchContactsUnasked } from './permissions'

/** What the app says to the stack link while it still holds a login. */
const REFUSED_TEXT = 'Test stack not set'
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
 * is opened again after a pause, as often as `launchOffStack` launches again.
 * All of that is setup, so a clear that fails, or a stack that is not saved,
 * is a harness error.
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
  try {
    await device.clearState({ appId })
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    throw new HarnessError(
      `clearState could not empty the app for a new phone: ${errorMessage(
        error
      )}`
    )
  }
  for (let tries = 1; ; ++tries) {
    try {
      await device.openLink({ link })
      // Android asks which app opens the link while another one takes it too.
      // "Just once" is for the app the chooser names, the one chosen last.
      // That is this Edge, which the runner chose when it opened this link:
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
      if (!isCommandFailure(error)) throw error
      // Another link changes nothing for an app that refused this one. A
      // screen that cannot be read is no refusal:
      const screen = await device.hierarchy().catch(() => ({}))
      if (hierarchyTexts(screen).some(text => text.includes(REFUSED_TEXT))) {
        throw new HarnessError(
          `The app refused the stack link ("${REFUSED_TEXT}"): it still holds a login after clearState`
        )
      }
      const why = errorMessage(error)
      if (tries >= OFF_STACK_TRIES) {
        throw new HarnessError(
          `The stack could not be saved again after clearState, in ${tries} tries: ${why}`
        )
      }
      ctx.log(
        `stack link after clearState: try ${tries} of ${OFF_STACK_TRIES} failed (${why}); opening it again in ${
          OFF_STACK_RETRY_MS / 1000
        } s`
      )
      await sleep(OFF_STACK_RETRY_MS)
    }
  }
  await launchContactsUnasked(ctx, role)
  await signInWithPassword(ctx, account, role)
  await dismissModals(ctx, role)
}
