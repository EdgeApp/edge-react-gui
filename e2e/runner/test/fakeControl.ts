import type { ControlClient } from '../stacks/restore'

/** A runner's control client whose every call succeeds and does nothing, but for `over`. */
export function makeFakeControl(
  over: Partial<ControlClient> = {}
): ControlClient {
  return {
    health: async () => ({ active: true, units: {} }),
    registerKey: async () => ({}),
    restoreWorld: async () => ({}),
    captureWorld: async () => ({ couch: {} }),
    ipValidation: async () => ({}),
    ...over
  }
}
