import type { CliRunner } from '../core/cliCalls'

/** The CLI's answers to the tour's calls on the hello world, by command. */
export const HELLO_CLI_ANSWERS: Record<string, object> = {
  'engine-config': { plugins: ['bitcoin', 'ethereum'] },
  'login-with-password': { sessionId: 'sess_1' },
  'wait-for-all-wallets': { unloadedWallets: [] },
  'currency-wallets': {
    currencyWallets: [{ name: 'My Bitcoin' }, { name: 'My Ethereum' }]
  },
  logout: { ok: true }
}

export interface FakeCli {
  cli: CliRunner
  calls: Array<{ args: string[]; env: Record<string, string> }>
}

/** A runner CLI that answers each command's JSON, and exits 1 for any other. */
export function makeFakeCli(
  answers: Record<string, object> = HELLO_CLI_ANSWERS
): FakeCli {
  const calls: FakeCli['calls'] = []
  return {
    calls,
    cli: {
      run: async (args, env) => {
        calls.push({ args, env })
        const answer = answers[args[0]]
        return answer == null
          ? { code: 1, stdout: '', stderr: `no ${args[0]}` }
          : { code: 0, stdout: JSON.stringify(answer), stderr: '' }
      }
    }
  }
}
