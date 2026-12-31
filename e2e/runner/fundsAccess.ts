// What a command opens the fund pool and the escrow with: the three testing
// secrets of a funded run.

import { Escrow } from './escrow'
import { openPool, type PoolClient } from './pool'
import type { SpacesClient } from './spaces'
import {
  neededSecrets,
  poolKeyOf,
  poolUrlOf,
  SECRETS,
  type Space,
  type TestingSecrets
} from './testingSecrets'

/** The pool and the escrow, as one command has them. */
export interface FundsAccess {
  pool: PoolClient
  escrow: Escrow
}

/**
 * How long one try of a request of the escrow's may take. Its files are a few
 * kilobytes, and while one waits a phone and a stack can wait with it.
 */
export const ESCROW_LIMIT_MS = 15_000

/**
 * Reads the three secrets, which blocks on a missing or malformed one, and
 * answers what they open. It connects to nothing yet.
 */
export async function openFunds(deps: {
  secrets: TestingSecrets
  s3For: (space: Space, limitMs?: number) => SpacesClient
  /** The clock of the pool's client; the real one by default. */
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  /** Makes that client (tests answer a fake). */
  open?: typeof openPool
}): Promise<FundsAccess> {
  const { secrets, s3For, now, sleep, open = openPool } = deps
  const values = await secrets.get(neededSecrets({ command: 'open funds' }))
  const space = await secrets.space(SECRETS.escrowSpace)
  return {
    pool: open({
      ...poolUrlOf(values[SECRETS.poolUrl]),
      key: poolKeyOf(values[SECRETS.poolKey]),
      now,
      sleep
    }),
    escrow: new Escrow(s3For(space, ESCROW_LIMIT_MS), space)
  }
}
