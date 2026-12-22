import { edgeAppName } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import { WELCOME_TEXT } from './launch'

/**
 * Relaunches an app that is cleared and pointed at the stack, by the runner
 * or by `signInOnNewPhone`, with one permission not yet asked for, so the
 * app's first use of it shows the phone's own prompt. On an iPhone that needs
 * a `clearState` since the question was last answered: nothing here takes an
 * answer back.
 * `launchCleared` cannot do that, since a `launchApp` with no `permissions`
 * answers the question itself on both platforms:
 *
 * - on Android it grants every permission, so the runner's own launch has
 *   granted this one already, and `setPermissions` takes it back;
 * - on a physical iPhone it makes Mason accept system prompts by itself, so
 *   the prompt could be allowed before the scenario answers it.
 *   `setPermissions` changes nothing there: the reinstall that `clearState`
 *   is has reset the answer.
 *
 * So the launch names the permission on both platforms, never on Android
 * alone. Like `launchCleared`, it never clears the app, which would erase the
 * saved stack.
 */
async function launchUnasked(
  ctx: EdgeE2eContext,
  permission: 'camera' | 'contacts',
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const appId = ctx.app(role)
  const permissions = { [permission]: 'unset' }
  await device.killApp({ appId })
  await device.setPermissions({ appId, permissions })
  await device.launchApp({ appId, permissions })
  await device.assertVisible({ text: WELCOME_TEXT, timeout: 30000 })
}

/** Relaunches the app with the camera's question not yet asked. */
export async function launchCameraUnasked(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await launchUnasked(ctx, 'camera', role)
}

/** Relaunches the app with the question about contacts not yet asked. */
export async function launchContactsUnasked(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await launchUnasked(ctx, 'contacts', role)
}

/** The name the phone's own screens show for the role's app. */
export const appName = (ctx: EdgeE2eContext, role?: string): string =>
  edgeAppName(ctx.app(role))
