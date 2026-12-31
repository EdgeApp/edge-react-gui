import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { HarnessError } from '../core/result'
import { makeWif } from './wif'

const {
  wifToPrivateKeyEncoding
} = require('edge-currency-plugins/lib/common/utxobased/keymanager/keymanager')

const bytesOf = (hex: string): Buffer =>
  Buffer.from(hex.padStart(64, '0'), 'hex')
const ORDER = 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141'

/** Random bytes that are these, in turn. */
const scripted = (...hexes: string[]): ((size: number) => Uint8Array) => {
  const left = hexes.map(bytesOf)
  return size => {
    assert.equal(size, 32)
    const next = left.shift()
    assert.ok(next != null, 'More bytes were drawn than expected')
    return next
  }
}

describe('makeWif', () => {
  it('gives the known address of the private key 1', () => {
    const { wif, address } = makeWif('litecoin', scripted('1'))
    assert.equal(address, 'LVuDpNCSSj6pQ7t9Pv6d6sUkLKoqDEVUnJ')
    assert.deepEqual(
      wifToPrivateKeyEncoding({ wifKey: wif, coin: 'litecoin' }),
      { hex: bytesOf('1').toString('hex'), compressed: true }
    )
  })

  it("makes a new key each time, which Edge's plugin takes", () => {
    const keys = [makeWif('litecoin'), makeWif('litecoin')]
    assert.notEqual(keys[0].wif, keys[1].wif)
    for (const { wif, address } of keys) {
      assert.match(wif, /^T[1-9A-HJ-NP-Za-km-z]{51}$/)
      assert.match(address, /^L[1-9A-HJ-NP-Za-km-z]{25,33}$/)
      const { hex, compressed } = wifToPrivateKeyEncoding({
        wifKey: wif,
        coin: 'litecoin'
      })
      assert.equal(compressed, true)
      assert.deepEqual(
        makeWif('litecoin', () => bytesOf(hex)),
        { wif, address }
      )
    }
  })

  it('draws again for zero and for a number past the curve', () => {
    const last = `${ORDER.slice(0, -1)}0`
    const { wif } = makeWif(
      'litecoin',
      scripted('0', ORDER, 'f'.repeat(64), last)
    )
    assert.equal(
      wifToPrivateKeyEncoding({ wifKey: wif, coin: 'litecoin' }).hex,
      last
    )
  })

  it('keeps a leading zero byte', () => {
    const hex = `00${'ab'.repeat(31)}`
    const { wif } = makeWif('litecoin', scripted(hex))
    assert.equal(
      wifToPrivateKeyEncoding({ wifKey: wif, coin: 'litecoin' }).hex,
      hex
    )
  })

  it('makes none for another currency', () => {
    for (const currency of ['base', 'toString']) {
      assert.throws(
        () => makeWif(currency),
        new HarnessError(
          `One-run key: none is made for ${currency}, only for litecoin`
        )
      )
    }
  })
})
