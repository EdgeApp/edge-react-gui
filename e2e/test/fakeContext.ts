import { DEVELOP_APP_ID } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import type { FakeDevice } from './fakeDevice'

/**
 * The part of a scenario's context a rig's unit test needs: the one fake
 * device for every role, the develop app on it, and a log kept in `logs`.
 */
export const contextOf = (
  device: FakeDevice,
  logs: string[] = []
): EdgeE2eContext =>
  ({
    device: () => device,
    app: () => DEVELOP_APP_ID,
    log: (line: string) => logs.push(line)
  } as unknown as EdgeE2eContext)
