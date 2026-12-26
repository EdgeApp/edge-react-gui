import { ripemd160 } from '@noble/hashes/legacy'
import { sha256 } from '@noble/hashes/sha2'
import { utils } from 'ethers'
import { codec } from 'rfc4648'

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

/** The key hash's length in characters of that alphabet, 5 bits each. */
const HASH_CHARS = 32
/** Dogecoin's version of an extended public key, as its `dgub` prefix. */
const DOGECOIN_XPUB_VERSION = 0x02facafd

interface SeedChain {
  path: string
  /** What the key at the path gives, in the form `comparable` answers. */
  expected: (publicKey: string) => string
  /** An address in that form; as it is, by default. Throws for what is no address of the chain. */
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

/** Base58 with a four-byte checksum, in XRP's alphabet. */
export const xrpBase58Check = (payload: Uint8Array): string =>
  Array.from(base58Check(payload))
    .map(char => XRP_ALPHABET[BITCOIN_ALPHABET.indexOf(char)])
    .join('')

const xrpAddress = (publicKey: string): string =>
  xrpBase58Check(utils.concat([[0], keyHash(publicKey)]))

/** The bytes in the first `chars` characters of an address's data. */
const bech32Bytes = (data: string, chars: number): Uint8Array =>
  codec.parse(
    data.slice(0, chars),
    { chars: BECH32_ALPHABET, bits: 5 },
    // The bits left over at the end belong to what follows:
    { loose: true }
  )

/**
 * The key hash in a cash address, whose prefix may be left out. Neither the
 * byte that says what the hash is of nor the checksum is checked.
 */
function cashAddressHash(address: string): string {
  const data = address.replace(/^bitcoincash:/, '')
  // That byte comes before the hash:
  return utils.hexlify(bech32Bytes(data, HASH_CHARS + 2).slice(1, 21))
}

/**
 * The key hash in an Osmosis address, whose checksum is not checked. The
 * prefix is, since other chains' prefixes go with the same hash.
 */
function osmosisHash(address: string): string {
  const [, data] = /^osmo1(.+)$/.exec(address) ?? []
  if (data == null) throw new Error('No Osmosis address')
  return utils.hexlify(bech32Bytes(data, HASH_CHARS))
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
    comparable: cashAddressHash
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
    comparable: osmosisHash
  }
}

/** The wallet types `isAddress` can check. */
export const SEED_WALLET_TYPES = Object.keys(SEED_CHAINS)

/** What a seed gives, to compare wallets with. */
export interface SeedWallets {
  /**
   * Whether an address is the first one of a wallet of the type. For Bitcoin
   * Cash and Osmosis it compares the key hash alone, so an address with a wrong
   * checksum passes, and so does a Bitcoin Cash script address of that hash.
   */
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
      try {
        return comparable(address) === known
      } catch {
        // No address of the chain at all:
        return false
      }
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
