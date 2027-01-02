import type { ControlClient } from '../core/control'

/** A control client whose every call succeeds and does nothing, but for `over`. */
export function makeFakeControl(
  over: Partial<ControlClient> = {}
): ControlClient {
  return {
    health: async () => ({ active: true, units: {} }),
    restoreWorld: async () => ({ restored: {} }),
    find: async () => [],
    createApiKey: async () => {},
    deleteApiKey: async () => {},
    setFixedRates: async () => {},
    setCoinrank: async () => {},
    captcha: async () => {},
    putDocs: async () => {},
    removeDocs: async () => {},
    notifyPush: async () => ({ status: 200 }),
    serverLog: fakeServerLog(() => ''),
    ...over
  }
}

/** A `serverLog` that pages through whatever `read` answers at each call. */
export function fakeServerLog(read: () => string): ControlClient['serverLog'] {
  return async (unit, since = 0) => {
    const log = read()
    const from = since === 'end' ? log.length : since
    return { unit, from, to: log.length, text: log.slice(from) }
  }
}
