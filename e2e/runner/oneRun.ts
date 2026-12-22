// A seed nobody has used before, for a scenario's `ctx.oneRunSeed()`:
//
//   - the scenario's own CLI session, signed in to its fresh account, makes a
//     wallet and reads its seed, outside `ctx.cli`, which refuses every
//     command that prints a key;
//   - redact.ts remembers the seed before anything else is done with it. The
//     CLI's transcript hides the answer's `key` field as it is written
//     (edgeCli.ts), so no file or line of the run holds the seed;
//   - the wallet is never funded, so nothing here reads the fund pool's
//     secrets, and nothing is owed when the stack goes.

import { errorMessage } from '../../src/util/errorMessage'
import type { CliRunner } from '../core/cliCalls'
import type { OneRunSeed } from '../core/context'
import { HarnessError } from '../core/result'
import { cliStep } from './edgeCli'
import { remember } from './redact'

/** The name of the wallet a seed comes from, as the app lists it. */
export const ONE_RUN_WALLET = 'One-run seed'

export interface OneRunSeedDeps {
  /** The scenario's CLI session. */
  cli: CliRunner
}

/** One scenario's `ctx.oneRunSeed`. */
export function makeOneRunSeed(deps: OneRunSeedDeps): OneRunSeed {
  const { cli } = deps

  const failed = (why: string): HarnessError =>
    new HarnessError(`One-run seed: ${why}`)

  /** Runs one CLI command that must answer a string field, and never quotes its answer. */
  const stepField = async (field: string, args: string[]): Promise<string> => {
    const answer = await cliStep(cli, args).catch((error: unknown) => {
      throw failed(errorMessage(error))
    })
    const value = answer[field]
    if (typeof value !== 'string' || value === '') {
      throw failed(`${args[0]} answered no ${field}`)
    }
    return value
  }

  return async walletType => {
    const walletId = await stepField('walletId', [
      'create-currency-wallet',
      `--wallet-type=${walletType}`,
      `--name=${ONE_RUN_WALLET}`
    ])
    const key = await stepField('key', [
      'get-display-private-key',
      `--wallet-id=${walletId}`
    ])
    // Each line too, since a scenario or an error may quote one alone:
    const lines = key.split('\n').map(line => line.trim())
    remember([key, ...lines])
    if (lines.length > 1) {
      throw failed(
        `get-display-private-key of a ${walletType} wallet answered more than a seed`
      )
    }
    return key
  }
}
