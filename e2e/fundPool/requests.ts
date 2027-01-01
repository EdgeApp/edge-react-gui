// The request keys. A payment out of the pool has a key that says what it is
// for, and is made at most once for that key: a repeat joins the request that
// is under way, is answered from the ledger, or is refused. A request that
// ended with no payment moved nothing, so its key is free again.

import { OwnError } from './errors'
import type { IntentLine, IntentState, LedgerState } from './ledger'

/** A repeat or a `record` that cannot be answered. Nothing was sent for it. */
export class RequestRefused extends OwnError {
  constructor(
    readonly code: 'request id reused' | 'unresolved',
    message: string,
    /**
     * The payment whose end is not known: the request's own, or for a `record`
     * the one that it may be.
     */
    readonly intentId?: string
  ) {
    super(message)
  }
}

const reused = (): RequestRefused =>
  new RequestRefused(
    'request id reused',
    'This request id was used before, for another request'
  )

/** A payment that was sent. */
export interface Payment {
  /** The intent's id. */
  id: string
  txid: string
  nativeAmount: string
  /** In the chain's fee coin. */
  feeNative: string
  feeMicros: number
}

/** The payment of an intent that was sent. */
export function paymentOf(line: IntentLine, txid: string): Payment {
  const { id, nativeAmount, feeNative, feeMicros } = line
  return { id, txid, nativeAmount, feeNative, feeMicros }
}

/** What a payment's request asks for, and its intent keeps. */
export type PaymentBody = Pick<
  IntentLine,
  'chain' | 'currency' | 'address' | 'nativeAmount'
> & {
  /** Left out where a later run may ask for the same payment. */
  run?: IntentLine['run']
}

/** One text for equal bodies, whatever the order of their fields. */
const textOf = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) =>
    item != null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))
        )
      : item
  )

/** Refuses a known request's key for a request with another body. */
export function checkSameBody(known: object, asked: object): void {
  if (textOf(known) !== textOf(asked)) throw reused()
}

/** The ledger's answer to a payment's request, or undefined for a first one. */
export function replayPayment(
  state: LedgerState,
  key: string,
  body: PaymentBody
): Payment | undefined {
  const line = state.paymentFor(key)?.line
  if (line == null) return
  const { chain, currency, address, nativeAmount, run } = line
  const paid: PaymentBody = { chain, currency, address, nativeAmount }
  if (body.run !== undefined) paid.run = run
  checkSameBody(paid, body)
  return paymentMade(state, key)
}

/**
 * The payment that was made for a key, whatever its amount. The service's own
 * payments are looked for so, since the settings can change after one.
 */
export function paymentMade(
  state: LedgerState,
  key: string
): Payment | undefined {
  const intent: IntentState | undefined = state.paymentFor(key)
  if (intent == null) return
  const { line, sentTxid } = intent
  if (sentTxid == null) {
    throw new RequestRefused(
      'unresolved',
      'This payment was tried before, and it is not known whether it was sent',
      line.id
    )
  }
  return paymentOf(line, sentTxid)
}

/** The requests under way. */
export class Requests {
  private readonly underWay = new Map<
    string,
    { body: string; answer: Promise<unknown> }
  >()

  /**
   * Answers a request once for its key. Its key and body are entered before
   * anything is waited for, so of two at once the second joins the first.
   */
  async once<T>(
    key: string,
    body: object,
    steps: {
      /** The answer of one that is over, or undefined for a first one. */
      replay: () => T | undefined
      make: () => Promise<T>
    }
  ): Promise<T> {
    const text = textOf(body)
    const same = this.underWay.get(key)
    if (same != null) {
      if (same.body !== text) throw reused()
      return await (same.answer as Promise<T>)
    }
    const past = steps.replay()
    if (past !== undefined) return past
    const answer = steps.make()
    this.underWay.set(key, { body: text, answer })
    try {
      return await answer
    } finally {
      this.underWay.delete(key)
    }
  }
}
