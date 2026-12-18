import { describe, expect, it } from '@jest/globals'

import { sha256 } from '../../scripts/localize/common'
import {
  bucketOf,
  bucketPairs,
  checkThresholds,
  existingIsA,
  jevSkipReason,
  judgePrompt,
  normalize,
  stableSample
} from '../../scripts/localize/compare'
import { LOCALES } from '../../scripts/localize/locales'

describe('compare buckets', () => {
  it('sorts pairs into identical, trivial and different', () => {
    expect(bucketOf('Invia', 'Invia')).toBe('identical')
    expect(bucketOf('Invia fondi.', 'invia  fondi')).toBe('trivial')
    expect(bucketOf('“Ciao”…', '"ciao"...')).toBe('trivial')
    expect(bucketOf('Invia', 'Ricevi')).toBe('different')
  })

  it('sets aside keys with an empty or missing AI value instead of judging them', () => {
    const existing = {
      send: 'Invia',
      receive: 'Ricevi',
      swap: 'Scambia',
      fee: 'Tassa'
    }
    const ai = { send: 'Invia', receive: '', fee: 'Commissione' }
    expect(bucketPairs(Object.keys(existing), existing, ai)).toEqual({
      buckets: { identical: 1, trivial: 0, different: 1 },
      different: ['fee'],
      aiEmpty: ['receive', 'swap']
    })
  })

  it('normalizes full-width punctuation at the end', () => {
    expect(normalize('送信します。')).toBe('送信します')
  })
})

describe('stableSample', () => {
  it('returns the same keys whatever the input order', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map(key => ({ key }))
    const reversed = [...items].reverse()
    expect(stableSample(items, 3)).toEqual(stableSample(reversed, 3))
    expect(stableSample(items, 3)).toHaveLength(3)
  })

  it('takes the keys with the lowest hashes in code-unit order', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map(key => ({ key }))
    const byHash = [...items].sort((a, b) =>
      sha256(a.key) < sha256(b.key) ? -1 : 1
    )
    expect(stableSample(items, 2)).toEqual(byHash.slice(0, 2))
  })

  it('puts the existing value first for about half the keys', () => {
    const keys = Array.from({ length: 200 }, (_, index) => `key_${index}`)
    const first = keys.filter(existingIsA).length
    expect(first).toBeGreaterThan(70)
    expect(first).toBeLessThan(130)
  })
})

describe('checkThresholds', () => {
  it('counts the judge verdicts on pairs at or above each threshold', () => {
    const scores = new Map([
      ['a', 0.97],
      ['b', 0.92],
      ['c', 0.85],
      ['d', 0.4],
      ['e', 0.99]
    ])
    const verdicts = new Map([
      ['a', 'equivalent'],
      ['b', 'AI better'],
      ['c', 'equivalent'],
      ['d', 'existing better']
    ])
    expect(checkThresholds(scores, verdicts, [0.8, 0.9, 0.95])).toEqual([
      { threshold: 0.8, pairs: 3, verdicts: { equivalent: 2, 'AI better': 1 } },
      { threshold: 0.9, pairs: 2, verdicts: { equivalent: 1, 'AI better': 1 } },
      { threshold: 0.95, pairs: 1, verdicts: { equivalent: 1 } }
    ])
  })
})

describe('jevSkipReason', () => {
  it('skips the Jev checks without a key, or when every call failed', () => {
    expect(jevSkipReason(false, 10, 0)).toBe('TYPESAFE_API_KEY is not set')
    expect(jevSkipReason(true, 10, 0)).toBe('all 10 Jev calls failed')
    expect(jevSkipReason(true, 1, 0)).toBe('the only Jev call failed')
  })

  it('keeps the Jev checks when any call answered, or none was asked', () => {
    expect(jevSkipReason(true, 10, 1)).toBe(undefined)
    expect(jevSkipReason(true, 0, 0)).toBe(undefined)
  })
})

describe('judgePrompt', () => {
  it("gives the judge the locale's language and rules, with anonymous candidates", () => {
    const items = [{ key: 'send', english: 'Send', A: 'Enviar', B: 'Envía' }]
    const prompt = judgePrompt(LOCALES.esMX, items)
    expect(prompt).toContain(`Target language: ${LOCALES.esMX.language}`)
    expect(prompt).toContain(LOCALES.esMX.instructions)
    expect(prompt.endsWith(JSON.stringify(items, null, 1))).toBe(true)
    // Nothing tells the judge which candidate is the human one:
    expect(prompt).not.toMatch(/existing|human|\bAI\b/i)
  })
})
