// When a person may say that a payment can never land. `settle` refuses to hear
// it before the chain's own wait is over, and names the rest of the check,
// which only the person can make. README.md has the same table.

import type { IntentLine } from './ledger'

const MINUTES = 60 * 1000
const HOURS = 60 * MINUTES

/** What must be true of a payment, besides the wait. */
interface Check {
  /** For how long after its intent the chain can still take it. */
  waitMs: number
  words: string
}

const isAbsent = 'It must not be on the chain'
const byNumber: Check = {
  waitMs: 0,
  words:
    "It never runs out of time. Another transaction of the same wallet, with the payment's number, must be confirmed"
}
const byCoins: Check = {
  waitMs: 0,
  words:
    'It never runs out of time. Every coin that the wallet had must be spent by another transaction, and that one confirmed'
}

const CHECKS: Record<string, Check> = {
  algorand: {
    waitMs: 3 * HOURS,
    words: `${isAbsent}, and the chain must have made more than 1,000 rounds since then`
  },
  base: byNumber,
  bitcoin: byCoins,
  cardano: { waitMs: 3 * HOURS, words: isAbsent },
  cosmoshub: byNumber,
  dogecoin: byCoins,
  litecoin: byCoins,
  osmosis: byNumber,
  ripple: { waitMs: 10 * MINUTES, words: isAbsent },
  solana: {
    waitMs: 10 * MINUTES,
    words: `${isAbsent}, and the chain must have made more than 150 blocks since then`
  },
  stellar: byNumber,
  thorchainrune: byNumber,
  tron: { waitMs: 10 * MINUTES, words: isAbsent }
}

/** For a chain that has no check of its own yet, the longest wait of all. */
const UNKNOWN: Check = {
  waitMs: 3 * HOURS,
  words:
    'This chain has no check yet. Find out when it can no longer take the payment'
}

/** What `settle --not-sent` asks of a payment. */
export function checkOf({ pluginId, purpose }: IntentLine): Check {
  const check = Object.hasOwn(CHECKS, pluginId) ? CHECKS[pluginId] : UNKNOWN
  // These two go to the pool itself, so that they pay nobody twice:
  return purpose === 'return' || purpose === 'recovery'
    ? { ...check, words: isAbsent }
    : check
}
