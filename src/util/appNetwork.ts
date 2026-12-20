import { CONFIG } from '../config'
import { config } from '../theme/appConfig'
import { stackOr } from './e2eStack'
import { INFO_TEST_SERVER, shouldUseTestServers } from './maestro'
import type { configureNetwork } from './network'

/**
 * The server lists and routing `app.ts` hands `configureNetwork` at startup,
 * here so the tests run the app's own wiring rather than a copy of it.
 *
 * `CONFIG.INFO_SERVER` overrides the production info servers, e.g. to point
 * a debug build at a local info server. Absent in production builds. A
 * saved end-to-end test stack, once read, answers info, rates, push and
 * referral requests in place of these lists, and holds them until it is
 * read (`stackOr`).
 */
export function appNetworkOptions(): Parameters<typeof configureNetwork>[0] {
  return {
    infoServers:
      CONFIG.INFO_SERVER != null && CONFIG.INFO_SERVER.length > 0
        ? CONFIG.INFO_SERVER
        : shouldUseTestServers()
        ? [INFO_TEST_SERVER]
        : undefined,
    referralServers: config.referralServers ?? [],
    notificationServers: config.notificationServers,
    resolveServers: stackOr
  }
}
