import { DEVELOP_APP_ID } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import type { FakeDevice } from './fakeDevice'

/**
 * A context whose every role is `device`, on `platform`, running the
 * develop app: what a rig's unit test needs of a scenario's context.
 */
export function makeDeviceContext(
  device: FakeDevice,
  platform: 'android' | 'ios' = 'android'
): EdgeE2eContext {
  return {
    device: () => device,
    platform: () => platform,
    app: () => DEVELOP_APP_ID
  } as unknown as EdgeE2eContext
}
