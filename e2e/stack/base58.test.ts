/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals'

import { base58Encode } from './base58'

describe('base58Encode', () => {
  it('matches known vectors', () => {
    const hex = (text: string): Uint8Array => Buffer.from(text, 'hex')
    expect(base58Encode(hex(''))).toBe('')
    expect(base58Encode(hex('61'))).toBe('2g')
    expect(base58Encode(hex('626262'))).toBe('a3gV')
    expect(base58Encode(hex('636363'))).toBe('aPEr')
    expect(base58Encode(Buffer.from('hello world'))).toBe('StV1DL6CwTryKyV')
    expect(
      base58Encode(hex('00eb15231dfceb60925886b67d065299925915aeb172c06647'))
    ).toBe('1NS17iag9jJgTHD1VXjvLCEnZuQ3rJDE9L')
  })

  it('keeps each leading zero byte as a 1', () => {
    expect(base58Encode(hex2('00'))).toBe('1')
    expect(base58Encode(hex2('000000'))).toBe('111')
    expect(base58Encode(hex2('000001'))).toBe('112')
  })
})

function hex2(text: string): Uint8Array {
  return Buffer.from(text, 'hex')
}
