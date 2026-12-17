import { act } from '@testing-library/react-native'

/**
 * Waits in act scopes until `done` holds, or until the time runs out. Work
 * that settles on its own promise chain only renders when an act scope closes
 * over it, and `waitFor` polls outside of act.
 */
export async function settleInAct(
  done: () => boolean,
  timeoutMs: number = 4000
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done() && Date.now() < deadline) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
}
