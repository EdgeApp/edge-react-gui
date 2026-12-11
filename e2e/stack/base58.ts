const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/**
 * Bitcoin's base58, which the push server reads login ids in. Each leading
 * zero byte is a leading `1`. The control server has no dependencies, so it
 * carries its own encoder.
 */
export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0
  while (zeros < bytes.length && bytes[zeros] === 0) ++zeros

  // Base-58 digits, least significant first:
  const digits: number[] = []
  for (let i = zeros; i < bytes.length; ++i) {
    let carry = bytes[i]
    for (let j = 0; j < digits.length; ++j) {
      carry += digits[j] << 8
      digits[j] = carry % 58
      carry = (carry / 58) | 0
    }
    while (carry > 0) {
      digits.push(carry % 58)
      carry = (carry / 58) | 0
    }
  }

  let out = '1'.repeat(zeros)
  for (let i = digits.length - 1; i >= 0; --i) out += ALPHABET[digits[i]]
  return out
}
