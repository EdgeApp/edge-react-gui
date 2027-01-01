// What the service must know of each chain, in one table by plugin. A chain
// that is not in it is refused at the start: its payments would be broadcast
// with none of these checks. README.md, "Add another chain", names them all.
//
// Read in edge-currency-accountbased 4.111.0 and edge-currency-plugins 3.18.0.
// The errors are told apart by those packages' own words, which nothing holds
// them to. So look here again whenever the CLI's plugins are upgraded.

import { OwnError } from './errors'
import {
  baseNonce,
  cosmosNumber,
  type NumberReader,
  type SignedTx,
  stellarNumber,
  xrpNumber
} from './signedWith'

const MINUTES = 60 * 1000
const HOURS = 60 * MINUTES

/**
 * When a person may say that a payment can never land. README.md has the same
 * table.
 */
export interface LandingCheck {
  /** For how long after its intent the chain can still take it. */
  waitMs: number
  /** What must be true besides, which only the person can see. */
  words: string
}

export const IS_ABSENT = 'It must not be on the chain'
/** For a chain that can take it long after its intent. */
const IS_NOWHERE = `With no txid, look through all payments to its address from its \`at\` until now. ${IS_ABSENT}`
/** A chain that stood still can take it as it goes on, so the look is last. */
const thenAbsent = (enough: string): string =>
  `${enough}. Only after that, look for the payment once more. ${IS_NOWHERE}`
const byNumber: LandingCheck = {
  waitMs: 0,
  words:
    "It never runs out of time. Another transaction of the same wallet, with the payment's number, must be confirmed"
}
const byCoins: LandingCheck = {
  waitMs: 0,
  words:
    'It never runs out of time. Every coin that the wallet had must be spent by another transaction, and that one confirmed'
}

export interface PluginRules {
  /** Reads the number of a signed payment, where the chain counts them. */
  readNumber?: NumberReader
  /**
   * It signs with a block that it polls apart from everything else, and goes
   * on showing the last height after it forgot it. Only a rise is a new read.
   */
  signsWithBlock?: true
  /** It learns a txid only at the broadcast. */
  lateTxid?: true
  /**
   * Its payments have no sequence and no fresh block of their own, so two
   * equal ones made together would be one transaction. A memo parts them.
   */
  needsMemo?: true
  /**
   * Bitcoin, or a chain made from it: the coins that a payment spends can be
   * read from its bytes, and its addresses change with use. Cardano has coins
   * too, but its bytes have another form and its txid comes too late.
   */
  isBitcoinLike?: true
  /**
   * For those: about the time of ten blocks, or more. A wallet that reads no new
   * block for so long, or shows none for a payment, has an old view.
   */
  staleMs?: number
  /**
   * It has a maximum of its own. For any other one core tries amounts, and
   * takes every error for too much, so its answer can be too low.
   */
  hasMaximum?: true
  /**
   * The maximum of its coin can be zero for a wallet that can pay. The service
   * then searches from `least` up.
   */
  needsSearch?: true
  /**
   * Whether its maximum fails with these words, and not with
   * `INSUFFICIENT_FUNDS`, when the coin does not pay one fee.
   */
  isBelowFee?: (message: string) => boolean
  /** The smallest payment of its coin that the chain takes, native. */
  least?: string
  /**
   * The smallest payment that opens an account, where the plugin does not
   * refuse a smaller one. The nodes do, but only at the broadcast. The coin
   * that comes home goes to an account that is open, so `least` is enough.
   */
  leastToOpen?: string
  /** Whether an error says that it has not read the chain yet. */
  isUnread?: (message: string) => boolean
  /** Whether an error says that the receiver does not accept the token. */
  isNotAccepted?: (message: string) => boolean
  /**
   * What its nodes ask for each byte that an output costs, native. They pass
   * on no payment with an output that is worth less. Left out where they have
   * one limit for them all, which is `least`.
   */
  dustRate?: number
  neverLands: LandingCheck
}

/** A Cosmos node's words, which `CosmosEngine.js` passes on. */
const isLateSequence = (message: string): boolean =>
  message.includes('account sequence mismatch')

const RULES: Record<string, PluginRules> = {
  algorand: {
    needsMemo: true,
    lateTxid: true,
    hasMaximum: true,
    // Its encoder's words for a last round that is not read:
    isUnread: message =>
      /The object contains empty or 0 values\b.*: lv$/.test(message),
    // AlgorandEngine.js, `signTx`:
    isNotAccepted: message => message.includes('recipient must optin asset'),
    neverLands: {
      waitMs: 3 * HOURS,
      words: thenAbsent(
        "The chain must have made more than 1,000 rounds since the payment's `at`"
      )
    }
  },
  base: {
    readNumber: baseNonce,
    hasMaximum: true,
    // Its maximum leaves room for a `high` fee, and a payment has a `standard`
    // one. Between the two there is no maximum, and a payment all the same:
    needsSearch: true,
    // EthereumEngine.js, `getMaxSpendable`, works out a fee for an amount that
    // is below zero by then:
    isBelowFee: message =>
      /^Cannot convert string to Uint8Array\b.*: -0x/.test(message),
    neverLands: byNumber
  },
  // The least of these three is what their nodes call dust, whatever kind of
  // address is paid:
  bitcoin: {
    isBitcoinLike: true,
    staleMs: 2 * HOURS,
    least: '546',
    dustRate: 3,
    neverLands: byCoins
  },
  cardano: {
    signsWithBlock: true,
    lateTxid: true,
    // Its library builds no output below about 0.97 ADA:
    least: '1000000',
    // Core's search begins at half the balance, which can be below that:
    needsSearch: true,
    // CardanoEngine.js, `composeTransaction`:
    isUnread: message => message === 'No network params',
    neverLands: {
      waitMs: 3 * HOURS,
      words: thenAbsent("3 hours must have passed since the payment's `at`")
    }
  },
  cosmoshub: {
    readNumber: cosmosNumber,
    lateTxid: true,
    isUnread: isLateSequence,
    neverLands: byNumber
  },
  dogecoin: {
    isBitcoinLike: true,
    staleMs: 30 * MINUTES,
    least: '1000000',
    neverLands: byCoins
  },
  litecoin: {
    isBitcoinLike: true,
    staleMs: 30 * MINUTES,
    least: '5460',
    dustRate: 30,
    neverLands: byCoins
  },
  osmosis: {
    readNumber: cosmosNumber,
    lateTxid: true,
    isUnread: isLateSequence,
    neverLands: byNumber
  },
  ripple: {
    readNumber: xrpNumber,
    signsWithBlock: true,
    hasMaximum: true,
    // RippleEngine.js, `checkTrustLines`:
    isNotAccepted: message =>
      message.includes('Recipient has not set up trust line'),
    // It signs with a `LastLedgerSequence` 20 past the height that it knows:
    neverLands: {
      waitMs: 10 * MINUTES,
      words: thenAbsent(
        'The ledger must have validated more than 20 ledgers since the payment\'s `at`. README.md, "The check for each chain", has the command that shows it'
      )
    }
  },
  solana: {
    lateTxid: true,
    hasMaximum: true,
    // What its plugin keeps in a wallet of its own, which is more than the
    // chain wants of an account with no data:
    leastToOpen: '1238880',
    neverLands: {
      waitMs: 10 * MINUTES,
      words: thenAbsent(
        "The chain must have made more than 150 blocks since the payment's `at`"
      )
    }
  },
  stellar: { readNumber: stellarNumber, lateTxid: true, neverLands: byNumber },
  thorchainrune: {
    readNumber: cosmosNumber,
    lateTxid: true,
    neverLands: byNumber
  },
  tron: {
    signsWithBlock: true,
    lateTxid: true,
    hasMaximum: true,
    // It runs out by the date of the newest block, and not by the clock:
    neverLands: {
      waitMs: 10 * MINUTES,
      words: thenAbsent(
        "The chain must have a block that is dated more than 10 minutes after the payment's `at`, both in UTC"
      )
    }
  }
}

/** The plugins of the chains that the service can work with. */
export const PLUGIN_IDS = Object.keys(RULES)

/** A plugin's rules. The settings and the ledger have no other plugin. */
export function rulesOf(pluginId: string): PluginRules {
  if (!Object.hasOwn(RULES, pluginId)) {
    throw new OwnError('The service has no rules for this plugin')
  }
  return RULES[pluginId]
}

/** The smallest payment of its coin out of a funding wallet, native. */
export function leastPaid(pluginId: string): string {
  const { least = '1', leastToOpen = least } = rulesOf(pluginId)
  return leastToOpen
}

/**
 * The least that an output of Bitcoin's kind can be, as `GetDustThreshold` in
 * Bitcoin Core has it: the price of its own bytes and of those that spend it.
 */
export function leastOutput(pluginId: string, script: Buffer): bigint {
  const { least = '1', dustRate } = rulesOf(pluginId)
  if (dustRate == null) return BigInt(least)
  const [version, length] = script
  const isWitness =
    length === script.length - 2 &&
    (version === 0 || (version > 0x50 && version <= 0x60))
  const bytes = 8 + 1 + script.length + (isWitness ? 67 : 148)
  return BigInt(dustRate * bytes)
}

/** The number of a signed payment, or undefined when it cannot be read. */
export function signedNumber(
  pluginId: string,
  tx: SignedTx
): string | undefined {
  try {
    return rulesOf(pluginId).readNumber?.(tx)
  } catch {
    // The reader ran past the end of the bytes.
  }
}

/** How `UtxoEngine.js` says that a private key holds nothing. */
export const KEY_IS_EMPTY = 'Private key has no funds'
