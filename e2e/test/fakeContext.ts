import { DEVELOP_APP_ID } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import type { FakeDevice } from './fakeDevice'

/** What a rig needs of a scenario's context, over one fake phone. */
export const contextOf = (
  device: FakeDevice,
  logs: string[] = [],
  platform: 'android' | 'ios' = 'android'
): EdgeE2eContext =>
  ({
    device: () => device,
    platform: () => platform,
    app: () => DEVELOP_APP_ID,
    log: (line: string) => logs.push(line)
  } as unknown as EdgeE2eContext)
