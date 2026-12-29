import { describe, expect, it } from '@jest/globals'

import { BY_BIP_UTILS, TEST_SEED } from '../test/seedPhrase'
import {
  fieldsMissing,
  isSeedPhrase,
  opensWallet,
  phraseOf,
  rawKeysOf,
  showsPhrase,
  showsRawKeys,
  textsIn
} from './walletKeys'

/** BIP39's public test phrase of 12 words, which no wallet of ours uses. */
const TEST_SEED_12 = `${'abandon '.repeat(11)}about`

/** Words of the right kind and number that are no phrase: the checksum is wrong. */
const BAD_CHECKSUM = `${'abandon '.repeat(23)}abandon`

/** Raw keys of the app's shape. No value is a key: none is long enough to be one. */
const RAW_KEYS = {
  bitcoinKey: 'not-a-key',
  format: 'bip84',
  coinType: 0,
  imported: false
}

describe('phraseOf', () => {
  it.each([
    ['24 words', TEST_SEED],
    ['12 words', TEST_SEED_12]
  ])('answers a phrase of %s shown alone', (_, phrase) => {
    expect(phraseOf(phrase)).toBe(phrase)
  })

  it('puts one space between words the app showed on several lines', () => {
    const shown = `  ${TEST_SEED_12.replace(/ /g, '\n')}\n`
    expect(phraseOf(shown)).toBe(TEST_SEED_12)
  })

  it('finds the phrase under the heading an account-based plugin gives it', () => {
    const shown = `Seed Phrase:\n${TEST_SEED_12}\n\nPrivate Key:\n0xnot-a-key`
    expect(phraseOf(shown)).toBe(TEST_SEED_12)
  })

  it.each([
    ['11 words', 'abandon '.repeat(10) + 'about'],
    ['an empty text', ''],
    ['raw keys', JSON.stringify(RAW_KEYS)],
    ['a key of hexadecimal digits', `0x${'0'.repeat(64)}`],
    [
      "a sentence of the app's own",
      'Your master private key is the only way to restore this wallet if you ever lose access to this device and to your account'
    ],
    ['a phrase after another heading', `Private Key:\n${TEST_SEED_12}`]
  ])('answers nothing for %s', (_, text) => {
    expect(phraseOf(text)).toBeUndefined()
    expect(showsPhrase(text)).toBe(false)
  })

  it('says a modal shows a phrase once it holds one', () => {
    expect(showsPhrase(TEST_SEED)).toBe(true)
    expect(showsPhrase(`Seed Phrase:\n${TEST_SEED_12}\n\nPrivate Key:`)).toBe(
      true
    )
  })
})

describe('isSeedPhrase', () => {
  it('takes a BIP39 phrase of the number of words asked for', () => {
    expect(isSeedPhrase(TEST_SEED, 24)).toBe(true)
    expect(isSeedPhrase(TEST_SEED_12, 12)).toBe(true)
  })

  it('refuses a phrase of another length', () => {
    expect(isSeedPhrase(TEST_SEED, 12)).toBe(false)
    expect(isSeedPhrase(TEST_SEED_12, 24)).toBe(false)
  })

  it('refuses a wrong checksum', () => {
    expect(isSeedPhrase(BAD_CHECKSUM, 24)).toBe(false)
  })

  it('refuses a word outside the list', () => {
    expect(isSeedPhrase(`${'abandon '.repeat(11)}edge`, 12)).toBe(false)
  })
})

describe('opensWallet', () => {
  const type = 'wallet:bitcoin'
  const receiveAddress = BY_BIP_UTILS[type]

  it('takes the phrase whose first address the world lists', () => {
    expect(opensWallet(TEST_SEED, { type, receiveAddress })).toBe(true)
  })

  it("refuses another phrase's wallet", () => {
    expect(opensWallet(TEST_SEED_12, { type, receiveAddress })).toBe(false)
  })

  it("refuses another chain's address", () => {
    expect(
      opensWallet(TEST_SEED, {
        type,
        receiveAddress: BY_BIP_UTILS['wallet:litecoin']
      })
    ).toBe(false)
  })

  it.each([
    ['a wallet the world lists no address for', TEST_SEED, { type }],
    ['a phrase that is not BIP39', BAD_CHECKSUM, { type, receiveAddress }],
    [
      'a wallet type it knows no address of',
      TEST_SEED,
      { type: 'wallet:nothing', receiveAddress }
    ]
  ])('answers no for %s', (_, phrase, wallet) => {
    expect(opensWallet(phrase, wallet)).toBe(false)
  })
})

describe('raw keys', () => {
  it('knows a JSON object when a modal shows one', () => {
    expect(showsRawKeys(JSON.stringify(RAW_KEYS))).toBe(true)
    expect(showsRawKeys(`\n  ${JSON.stringify(RAW_KEYS, null, 2)}`)).toBe(true)
    expect(showsRawKeys(TEST_SEED_12)).toBe(false)
    expect(showsRawKeys('')).toBe(false)
  })

  it('reads the object', () => {
    expect(rawKeysOf(JSON.stringify(RAW_KEYS, null, 2))).toEqual(RAW_KEYS)
  })

  it.each([
    ['a phrase', TEST_SEED_12],
    ['a JSON list', '["not-a-key"]'],
    ['a JSON text', '"not-a-key"'],
    ['null', 'null'],
    ['an object cut short', '{"bitcoinKey": "not-a'],
    ['an empty text', '']
  ])('reads nothing from %s', (_, text) => {
    expect(rawKeysOf(text)).toBeUndefined()
  })

  it('names the fields that are absent, empty or not text', () => {
    const keys = { ...RAW_KEYS, empty: '' }
    expect(fieldsMissing(keys, ['bitcoinKey', 'format'])).toEqual([])
    expect(
      fieldsMissing(keys, ['bitcoinKey', 'absent', 'empty', 'coinType'])
    ).toEqual(['absent', 'empty', 'coinType'])
  })

  it('answers every text it holds, and nothing else', () => {
    expect(textsIn(RAW_KEYS)).toEqual(['not-a-key', 'bip84'])
    expect(textsIn({ nested: { key: 'not-a-key' }, count: 1 })).toEqual([])
  })
})
