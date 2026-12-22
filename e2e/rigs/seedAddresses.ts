import { ripemd160 } from '@noble/hashes/legacy'
import { sha256 } from '@noble/hashes/sha2'
import { utils } from 'ethers'

/**
 * What a BIP39 seed's first address must be on each chain, worked out here
 * from the standards and with no code of the currency plugins, so that a
 * wallet the app imports is checked against something other than itself.
 */

const BITCOIN_ALPHABET =
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const XRP_ALPHABET =
  'rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz'
/** The 32 characters of a cash address's and a bech32 address's data. */
const BECH32_ALPHABET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'

/** The key hash's length in bytes. */
const HASH_BYTES = 20
/** Dogecoin's version of an extended public key, as its `dgub` prefix. */
const DOGECOIN_XPUB_VERSION = 0x02facafd

interface SeedChain {
  path: string
  /** What the key at the path gives, in the form `comparable` answers. */
  expected: (publicKey: string) => string
  /** An address in that form; as it is, by default. */
  comparable?: (address: string) => string
}

const keyHash = (publicKey: string): Uint8Array =>
  ripemd160(sha256(utils.arrayify(publicKey)))

const keyHashHex = (publicKey: string): string =>
  utils.hexlify(keyHash(publicKey))

const uint32 = (value: number): Uint8Array =>
  utils.zeroPad(utils.hexlify(value), 4)

/** Base58 with a four-byte checksum, in Bitcoin's alphabet. */
function base58Check(payload: Uint8Array): string {
  const checksum = sha256(sha256(payload)).slice(0, 4)
  return utils.base58.encode(utils.concat([payload, checksum]))
}

const base58Address =
  (version: number) =>
  (publicKey: string): string =>
    base58Check(utils.concat([[version], keyHash(publicKey)]))

const xrpAddress = (publicKey: string): string =>
  Array.from(base58Address(0)(publicKey))
    .map(char => XRP_ALPHABET[BITCOIN_ALPHABET.indexOf(char)])
    .join('')

/**
 * The key hash in an address whose data is in bech32's alphabet: after the
 * separator, `skipBits` of version and then the hash. Text that is no such
 * address answers no hash's hex.
 */
const hashAfter =
  (separator: string, skipBits: number) =>
  (address: string): string => {
    const data = address.slice(address.lastIndexOf(separator) + 1)
    const bits = Array.from(data)
      .map(char => BECH32_ALPHABET.indexOf(char).toString(2).padStart(5, '0'))
      .join('')
      .slice(skipBits, skipBits + 8 * HASH_BYTES)
    return `0x${(bits.match(/.{8}/g) ?? [])
      .map(byte => parseInt(byte, 2).toString(16).padStart(2, '0'))
      .join('')}`
  }

const ethereumAddress = (publicKey: string): string =>
  utils.computeAddress(publicKey).toLowerCase()
const lowerCase = (address: string): string => address.toLowerCase()

const bip44 = (coinType: number): string => `m/44'/${coinType}'/0'/0/0`

/** The chains the check knows, by wallet type. */
const SEED_CHAINS: Record<string, SeedChain> = {
  'wallet:bitcoin': { path: bip44(0), expected: base58Address(0x00) },
  'wallet:litecoin': { path: bip44(2), expected: base58Address(0x30) },
  'wallet:digibyte': { path: bip44(20), expected: base58Address(0x1e) },
  'wallet:dogecoin': { path: bip44(3), expected: base58Address(0x1e) },
  'wallet:dash': { path: bip44(5), expected: base58Address(0x4c) },
  'wallet:pivx': { path: bip44(119), expected: base58Address(0x1e) },
  'wallet:bitcoincash': {
    path: bip44(145),
    expected: keyHashHex,
    // One byte says what the hash is of:
    comparable: hashAfter(':', 8)
  },
  'wallet:ethereum': {
    path: bip44(60),
    expected: ethereumAddress,
    comparable: lowerCase
  },
  'wallet:ethereumclassic': {
    path: bip44(61),
    expected: ethereumAddress,
    comparable: lowerCase
  },
  'wallet:ripple': { path: bip44(144), expected: xrpAddress },
  'wallet:osmosis': {
    path: bip44(118),
    expected: keyHashHex,
    comparable: hashAfter('1', 0)
  }
}

/** The wallet types `isAddress` can check. */
export const SEED_WALLET_TYPES = Object.keys(SEED_CHAINS)

/** What a seed gives, to compare wallets with. */
export interface SeedWallets {
  /** Whether an address is the first one of a wallet of the type. */
  isAddress: (walletType: string, address: string) => boolean
  /** The extended public key of the first Dogecoin account. */
  dogecoinXpub: () => string
}

export function seedWallets(seed: string): SeedWallets {
  const root = utils.HDNode.fromMnemonic(seed)
  /** By wallet type, since each derivation takes a third of a second. */
  const expectedOf = new Map<string, string>()
  return {
    isAddress(walletType, address) {
      const chain = SEED_CHAINS[walletType]
      if (chain == null) {
        throw new Error(`No seed address known for ${walletType}`)
      }
      const { path, expected, comparable = (text: string) => text } = chain
      const known =
        expectedOf.get(walletType) ?? expected(root.derivePath(path).publicKey)
      expectedOf.set(walletType, known)
      return comparable(address) === known
    },
    dogecoinXpub() {
      const { chainCode, depth, index, parentFingerprint, publicKey } =
        root.derivePath("m/44'/3'/0'")
      return base58Check(
        utils.concat([
          uint32(DOGECOIN_XPUB_VERSION),
          [depth],
          parentFingerprint,
          uint32(index),
          chainCode,
          publicKey
        ])
      )
    }
  }
}
