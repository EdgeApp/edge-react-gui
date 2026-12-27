import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  asMicros,
  asNativeAmount,
  asPositiveAmount,
  feeMicros,
  spreadMicros,
  valueMicros
} from './money'

const LTC = { multiplier: '100000000', rate: 80 }
const ETH = { multiplier: '1000000000000000000', rate: 2500.5 }

describe('money', () => {
  it('prices a fee exactly when it is a whole number of micro-dollars', () => {
    assert.equal(feeMicros({ ...LTC, nativeAmount: '60000' }), 48000)
    assert.equal(
      feeMicros({ ...ETH, nativeAmount: '1000000000000000000' }),
      2500500000
    )
    assert.equal(feeMicros({ ...LTC, nativeAmount: '0' }), 0)
  })

  it('rounds a cost up to the next micro-dollar, and a value down', () => {
    // 1 litoshi at 80 USD is 0.8 of a micro-dollar:
    assert.equal(feeMicros({ ...LTC, nativeAmount: '1' }), 1)
    assert.equal(valueMicros({ ...LTC, nativeAmount: '1' }), 0)
    assert.equal(feeMicros({ ...ETH, nativeAmount: '1' }), 1)
    // One wei over a whole amount, which a float would lose:
    assert.equal(
      feeMicros({ ...ETH, nativeAmount: '1000000000000000001' }),
      2500500001
    )
    assert.equal(
      valueMicros({ ...ETH, nativeAmount: '1999999999999999999' }),
      5000999999
    )
  })

  it('prices an asset with no decimals, and at very small and large rates', () => {
    assert.equal(
      feeMicros({ nativeAmount: '3', multiplier: '1', rate: 0.25 }),
      750000
    )
    // JavaScript prints this rate as 1.5e-9:
    const small = { multiplier: '1', rate: 0.0000000015 }
    assert.equal(feeMicros({ ...small, nativeAmount: '2000000' }), 3000)
    assert.equal(feeMicros({ ...small, nativeAmount: '1' }), 1)
    // And this one as 1e+21:
    assert.equal(
      feeMicros({
        nativeAmount: '7',
        multiplier: '1' + '0'.repeat(21),
        rate: 1e21
      }),
      7000000
    )
  })

  it('takes the USD received from the USD sent, never below zero', () => {
    const usdc = { multiplier: '1000000', rate: 1 }
    const sent = { ...LTC, nativeAmount: '100000000' }
    assert.equal(
      spreadMicros(sent, { ...usdc, nativeAmount: '79500000' }),
      500000
    )
    assert.equal(spreadMicros(sent, { ...usdc, nativeAmount: '80000000' }), 0)
    assert.equal(spreadMicros(sent, { ...usdc, nativeAmount: '81000000' }), 0)
    // Sent rounds up and received rounds down, so a part counts as lost:
    const speck = { ...LTC, nativeAmount: '1' }
    assert.equal(spreadMicros(speck, speck), 1)
  })

  it('refuses a rate that is no price', () => {
    for (const rate of [0, -0, -1, NaN, Infinity, undefined, null] as any[]) {
      assert.throws(
        () => feeMicros({ nativeAmount: '1', multiplier: '1', rate }),
        /Expected a rate above zero/,
        String(rate)
      )
    }
  })

  it('refuses what is not a whole amount', () => {
    for (const nativeAmount of ['', '-1', '1.5', '01', '1e3', ' 1', '0x1', 5]) {
      assert.throws(() => asNativeAmount(nativeAmount), TypeError)
    }
    assert.throws(() => asPositiveAmount('0'), /above zero/)
    assert.throws(() =>
      feeMicros({ nativeAmount: '1', multiplier: '0', rate: 1 })
    )
    for (const micros of [-1, 0.5, 2 ** 53, NaN, '1']) {
      assert.throws(() => asMicros(micros), TypeError)
    }
    // An answer too large to count in is refused, not rounded:
    assert.throws(() =>
      feeMicros({
        nativeAmount: '1' + '0'.repeat(30),
        multiplier: '1',
        rate: 1
      })
    )
  })
})
