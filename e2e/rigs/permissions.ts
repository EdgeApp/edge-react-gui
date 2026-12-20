import { edgeAppName } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import { WELCOME_TEXT } from './launch'

/**
 * Relaunches the app the runner prepared with the camera's question not yet
 * asked, so the app's first use of the camera shows the phone's own prompt.
 * `launchCleared` cannot do that, since a `launchApp` with no `permissions`
 * answers the question itself on both platforms:
 *
 * - on Android it grants every permission, the camera included, so the
 *   runner's own launch has granted it already, and `setPermissions` takes
 *   it back;
 * - on a physical iPhone it makes Mason accept system prompts by itself, so
 *   the prompt could be allowed before the scenario answers it.
 *   `setPermissions` changes nothing there: the runner's reinstall has reset
 *   the camera's answer.
 *
 * So the launch names the camera on both platforms, never on Android alone.
 * Like `launchCleared`, it never clears the app, which would erase the saved
 * stack.
 */
export async function launchCameraUnasked(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const appId = ctx.app(role)
  await device.killApp({ appId })
  await device.setPermissions({ appId, permissions: { camera: 'unset' } })
  await device.launchApp({ appId, permissions: { camera: 'unset' } })
  await device.assertVisible({ text: WELCOME_TEXT, timeout: 30000 })
}

/** The name the phone's own screens show for the role's app. */
export const appName = (ctx: EdgeE2eContext, role?: string): string =>
  edgeAppName(ctx.app(role))
