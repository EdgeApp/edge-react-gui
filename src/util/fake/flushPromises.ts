/**
 * Lets pending promise work run. The suite runs under fake timers (jestSetup),
 * so this yields to microtasks rather than scheduling a timeout.
 */
export const flushPromises = async (rounds = 100): Promise<void> => {
  for (let i = 0; i < rounds; ++i) await Promise.resolve()
}
