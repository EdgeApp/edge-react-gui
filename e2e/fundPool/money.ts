// The fund pool's arithmetic. USD is held in whole micro-dollars, and a native
// amount is a string of digits, as the engine gives it. Everything between the
// two is exact integer arithmetic, rounded once and against the pool: up for
// what is spent, down for what is held or came back.

import { asNumber, asString, type Cleaner } from 'cleaners'

const MICROS_PER_USD = BigInt(1000000)

/** An amount in an asset's smallest unit: digits, with no sign or leading zero. */
export const asNativeAmount: Cleaner<string> = raw => {
  const text = asString(raw)
  if (!/^(0|[1-9][0-9]*)$/.test(text)) {
    throw new TypeError('Expected a whole native amount')
  }
  return text
}

/** A native amount above zero. */
export const asPositiveAmount: Cleaner<string> = raw => {
  const text = asNativeAmount(raw)
  if (text === '0') throw new TypeError('Expected an amount above zero')
  return text
}

/** USD in whole micro-dollars, never below zero. */
export const asMicros: Cleaner<number> = raw => {
  const micros = asNumber(raw)
  if (!Number.isSafeInteger(micros) || micros < 0) {
    throw new TypeError('Expected whole micro-dollars')
  }
  return micros
}

/** A native amount with what it takes to price it. */
export interface PricedAmount {
  nativeAmount: string
  /** The native units in one display unit, as a currency's denomination gives it. */
  multiplier: string
  /** USD for one display unit. */
  rate: number
}

/** What a fee costs, rounded up to the next micro-dollar. */
export const feeMicros = (fee: PricedAmount): number => toMicros(fee, 'up')

/** What an amount is worth, rounded down. */
export const valueMicros = (amount: PricedAmount): number =>
  toMicros(amount, 'down')

/** What a swap lost: the USD sent less the USD received, never below zero. */
export const spreadMicros = (
  sent: PricedAmount,
  received: PricedAmount
): number => Math.max(0, toMicros(sent, 'up') - toMicros(received, 'down'))

function toMicros(amount: PricedAmount, round: 'up' | 'down'): number {
  const native = BigInt(asNativeAmount(amount.nativeAmount))
  const multiplier = BigInt(asPositiveAmount(amount.multiplier))
  const rate = exactRate(amount.rate)
  const top = native * rate.top * MICROS_PER_USD
  const bottom = multiplier * rate.bottom
  const down = top / bottom
  const micros = round === 'up' && top % bottom > 0 ? down + BigInt(1) : down
  if (micros > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('It is worth more than can be counted')
  }
  return Number(micros)
}

/** The number JavaScript prints for a rate, as a fraction of whole numbers. */
function exactRate(rate: number): { top: bigint; bottom: bigint } {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(rate))
  // An infinite, negative or missing rate prints as something else:
  if (match == null || rate === 0) {
    throw new TypeError('Expected a rate above zero')
  }
  const [, whole, decimals = '', exponent = '0'] = match
  const digits = BigInt(whole + decimals)
  const power = Number(exponent) - decimals.length
  const scale = BigInt(10) ** BigInt(Math.abs(power))
  return power < 0
    ? { top: digits, bottom: scale }
    : { top: digits * scale, bottom: BigInt(1) }
}
