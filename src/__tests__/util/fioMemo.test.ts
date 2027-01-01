import { describe, expect, it } from '@jest/globals'

import { lstrings } from '../../locales/strings'
import { checkFioMemo, plainFioMemo } from '../../util/FioAddressUtils'

describe('plainFioMemo', () => {
  it('writes the punctuation of a keyboard as FIO takes it', () => {
    const memo = plainFioMemo(
      '\u201CJo\u2019s\u201D \u2018a\u2013b\u2019\u2014c\u2026\u00A0d'
    )
    expect(memo).toBe("\"Jo's\" 'a-b'-c... d")
    expect(checkFioMemo(memo)).toBeUndefined()
  })

  it('leaves everything else alone', () => {
    for (const memo of ['', 'Lunch, 10:30!', 'Caf\u00E9 \u{1F355}']) {
      expect(plainFioMemo(memo)).toBe(memo)
    }
  })

  it('makes one line of several, unless they are allowed', () => {
    const memo = '\nLunch \n\n Dinner\u0085Tea\n'
    expect(plainFioMemo(memo)).toBe('Lunch Dinner Tea')
    expect(plainFioMemo(memo, { allowLines: true })).toBe(memo)
  })
})

describe('checkFioMemo', () => {
  const invalid = lstrings.send_fio_request_error_memo_invalid_character
  const tooLong = lstrings.send_fio_request_error_memo_inline

  it.each([
    ['', undefined, undefined],
    ['a'.repeat(64), undefined, undefined],
    ['a'.repeat(65), tooLong, tooLong],
    ['Caf\u00E9', invalid, invalid],
    ['Lunch\nDinner', invalid, undefined]
  ])('checks %j', (memo, sent, requested) => {
    expect(checkFioMemo(memo)).toBe(sent)
    expect(checkFioMemo(memo, { allowLines: true })).toBe(requested)
  })
})
