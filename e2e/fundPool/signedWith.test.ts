import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { PLUGIN_IDS, rulesOf, signedNumber } from './plugins'
import { signedCoins } from './signedWith'
import { signCoins, signCosmos, signStellar, signXrp } from './test/signPayment'

const COSMOS = ['cosmoshub', 'osmosis', 'thorchainrune']

describe('signedWith', () => {
  it("reads XRP's sequence from what the plugin's library signs", () => {
    for (const sequence of [1, 7654321, 4294967295]) {
      for (const opts of [{}, { tag: 5 }, { token: true, tag: 0 }]) {
        assert.equal(
          signedNumber('ripple', signXrp(sequence, opts)),
          String(sequence)
        )
      }
    }
  })

  it("reads Stellar's sequence, with a memo and without", () => {
    for (const sequence of ['1', '123456789012', '9223372036854775807']) {
      for (const memo of [undefined, 'a memo']) {
        const signedTx = signStellar(sequence, memo)
        assert.equal(signedNumber('stellar', { signedTx }), sequence)
      }
    }
  })

  it("reads a Cosmos signer's sequence, and a 0 that the bytes leave out", () => {
    for (const pluginId of COSMOS) {
      for (const sequence of [0, 1, 127, 128, 70000]) {
        const signedTx = signCosmos(sequence, 'memo')
        assert.equal(signedNumber(pluginId, { signedTx }), String(sequence))
      }
    }
  })

  it("reads Base's nonce from the plugin's own parameters", () => {
    const read = (otherParams: unknown): string | undefined =>
      signedNumber('base', { signedTx: '0x02f8', otherParams })
    assert.equal(read({ nonceUsed: '0' }), '0')
    assert.equal(read({ nonceUsed: '41', gas: '21000' }), '41')
    for (const bad of [
      undefined,
      null,
      {},
      { nonceUsed: 41 },
      { nonceUsed: '0x29' },
      { nonceUsed: '' }
    ]) {
      assert.equal(read(bad), undefined)
    }
  })

  it('reads every chain that counts, and no other', () => {
    const counting = PLUGIN_IDS.filter(id => rulesOf(id).readNumber != null)
    assert.equal(counting.length, 6)
    for (const pluginId of counting) {
      const signedTx =
        pluginId === 'ripple'
          ? signXrp(9).signedTx
          : pluginId === 'stellar'
          ? signStellar('9')
          : signCosmos(9)
      const tx = { signedTx, otherParams: { nonceUsed: '9' } }
      assert.equal(signedNumber(pluginId, tx), '9', pluginId)
    }
    assert.equal(
      signedNumber('litecoin', { signedTx: signXrp(9).signedTx }),
      undefined
    )
  })

  it('gives no number for bytes cut anywhere, or with some to spare', () => {
    const cuts = (
      pluginId: string,
      whole: Buffer,
      form: 'hex' | 'base64'
    ): void => {
      for (let length = 0; length < whole.length; ++length) {
        const signedTx = whole.subarray(0, length).toString(form)
        assert.equal(
          signedNumber(pluginId, { signedTx }),
          undefined,
          `${pluginId} cut at ${length} of ${whole.length}`
        )
      }
      const signedTx = Buffer.concat([whole, Buffer.alloc(3)]).toString(form)
      assert.equal(signedNumber(pluginId, { signedTx }), undefined)
    }
    cuts('ripple', Buffer.from(signXrp(77).signedTx, 'hex'), 'hex')
    cuts('stellar', Buffer.from(signStellar('77'), 'base64'), 'base64')
    cuts('cosmoshub', Buffer.from(signCosmos(77), 'hex'), 'hex')
  })

  it('gives no number for empty and foreign bytes', () => {
    const foreign = [
      '',
      'not hex',
      'ABC',
      signXrp(5).signedTx,
      signStellar('5'),
      signCosmos(5),
      Buffer.alloc(200, 0xff).toString('hex'),
      Buffer.alloc(200).toString('hex'),
      Buffer.alloc(200).toString('base64')
    ]
    const own: Record<string, number> = {
      ripple: 3,
      stellar: 4,
      cosmoshub: 5,
      osmosis: 5,
      thorchainrune: 5
    }
    for (const [pluginId, mine] of Object.entries(own)) {
      foreign.forEach((signedTx, i) => {
        assert.equal(
          signedNumber(pluginId, { signedTx }),
          i === mine ? '5' : undefined,
          `${pluginId} ${i}`
        )
      })
    }
  })
})

describe('signedCoins', () => {
  const coinsOf = (count: number): string[] =>
    Array.from(
      { length: count },
      (_, i) => `${i.toString(16).padStart(64, 'ab')}:${i * 70000}`
    )

  it("reads the coins from what the plugin's library signs", () => {
    for (const segwit of [true, false]) {
      for (const count of [1, 2, 252, 253, 300]) {
        for (const scriptBytes of [0, 23, 107, 253]) {
          const coins = coinsOf(count)
          const signedTx = signCoins(coins, BigInt(5), { segwit, scriptBytes })
          assert.deepEqual(signedCoins(signedTx), coins)
        }
      }
    }
  })

  it('reads none from bytes that are cut or are something else', () => {
    const signedTx = signCoins(coinsOf(2), BigInt(5))
    // To the end of the last input, behind which the outputs come:
    const inputs = 2 * (6 + 1 + 2 * (32 + 4 + 1 + 23 + 4))
    for (let end = 0; end <= inputs; ++end) {
      assert.equal(signedCoins(signedTx.slice(0, end)), undefined, String(end))
    }
    const many = `02000000fe${'00'.repeat(200)}`
    for (const bad of ['', 'zz', many, `0200000000${'00'.repeat(9)}`]) {
      assert.equal(signedCoins(bad), undefined)
    }
  })
})
