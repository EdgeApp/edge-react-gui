// A new private key of a Bitcoin-like chain, as the text that a user types or
// scans (its WIF), and the address that it pays from. The CLI prints no WIF,
// since a wallet that it makes holds a phrase, so the key is made here.

import { createECDH, createHash, randomBytes } from 'node:crypto'

import { base16 } from 'rfc4648'

import { HarnessError } from '../core/result'
import { base58Encode } from '../stack/base58'

/** The number of points of secp256k1: a private key is from 1 to one below it. */
const ORDER = BigInt(
  '0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141'
)

/** The byte that each form begins with, by the pool's name of the currency. */
const VERSIONS: Record<string, { wif: number; address: number }> = {
  litecoin: { wif: 0xb0, address: 0x30 }
}
/** Ends a WIF whose address is of the compressed public key. */
const IS_COMPRESSED = 0x01

const hash = (name: string, data: Uint8Array): Buffer =>
  createHash(name).update(data).digest()

const bigOf = (bytes: Uint8Array): bigint =>
  BigInt(`0x${base16.stringify(bytes)}`)

/** Base58 with a four-byte checksum. */
function base58Check(payload: Uint8Array): string {
  const checksum = hash('sha256', hash('sha256', payload)).subarray(0, 4)
  return base58Encode(Buffer.concat([payload, checksum]))
}

export interface OneRunWif {
  wif: string
  address: string
}

/** Makes a key nobody has used. The caller remembers it before anything else. */
export function makeWif(
  currency: string,
  random: (size: number) => Uint8Array = randomBytes
): OneRunWif {
  if (!Object.hasOwn(VERSIONS, currency)) {
    throw new HarnessError(
      `One-run key: none is made for ${currency}, only for ${Object.keys(
        VERSIONS
      ).join(', ')}`
    )
  }
  const versions = VERSIONS[currency]
  let key: Uint8Array
  do {
    key = random(32)
  } while (bigOf(key) === BigInt(0) || bigOf(key) >= ORDER)

  const ecdh = createECDH('secp256k1')
  ecdh.setPrivateKey(key)
  const publicKey = ecdh.getPublicKey(null, 'compressed')
  const keyHash = hash('ripemd160', hash('sha256', publicKey))
  return {
    wif: base58Check(Buffer.from([versions.wif, ...key, IS_COMPRESSED])),
    address: base58Check(Buffer.from([versions.address, ...keyHash]))
  }
}
