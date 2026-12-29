import { seedWallets } from './seedAddresses'

/**
 * What the specs under `tests/wallets/keys/` ask of a key the app has shown.
 * Each answers a yes or a no, or the phrase itself for the caller to hand
 * back here: nothing in this file logs, quotes or keeps what it is given.
 */

/** The close button of the modal that shows a key (`EdgeModal`'s own). */
export const CLOSE_BUTTON = 'modal-close-button'

/** A wallet as a world's `accounts.json` lists it. */
export interface ListedWallet {
  type: string
  receiveAddress?: string
}

/**
 * A recovery phrase, alone or under the heading the account-based plugins
 * give it. The app's own sentences with as many lower-case words all follow
 * a capital, and the heading after the phrase starts with one.
 */
const PHRASE = /(?:^|Seed Phrase:\s+)((?:[a-z]+\s+){11,23}[a-z]+)(?=\s|$)/

/**
 * The recovery phrase in a text the app showed as a wallet's master private
 * key, its words a space apart, or undefined when the text has none.
 */
export function phraseOf(text: string): string | undefined {
  const [, phrase] = PHRASE.exec(text.trim()) ?? []
  return phrase?.split(/\s+/).join(' ')
}

/** Whether a text is, or starts with, a recovery phrase: for a modal's read. */
export const showsPhrase = (text: string): boolean => phraseOf(text) != null

/**
 * Whether a phrase is a BIP39 one of that many words: each word of the list,
 * and the checksum right.
 */
export function isSeedPhrase(phrase: string, words: number): boolean {
  if (phrase.trim().split(/\s+/).length !== words) return false
  try {
    seedWallets(phrase)
    return true
  } catch {
    return false
  }
}

/**
 * Whether a phrase gives the first address the world lists for a wallet, for
 * the wallet types `SEED_WALLET_TYPES` of `rigs/seedAddresses.ts` knows. A
 * wallet the world lists no address for, or a phrase that is not BIP39, is a
 * no.
 */
export function opensWallet(phrase: string, wallet: ListedWallet): boolean {
  const { type, receiveAddress } = wallet
  if (receiveAddress == null) return false
  try {
    return seedWallets(phrase).isAddress(type, receiveAddress)
  } catch {
    return false
  }
}

/** Raw keys as the app shows them: a JSON object, whatever it holds. */
export const showsRawKeys = (text: string): boolean =>
  text.trimStart().startsWith('{')

/** The raw keys a modal showed, or undefined when its text is no JSON object. */
export function rawKeysOf(text: string): Record<string, unknown> | undefined {
  try {
    const keys: unknown = JSON.parse(text)
    return typeof keys === 'object' && keys != null && !Array.isArray(keys)
      ? (keys as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

/** The fields among these that the raw keys lack, or hold no text in. */
export const fieldsMissing = (
  keys: Record<string, unknown>,
  fields: string[]
): string[] =>
  fields.filter(field => {
    const value = keys[field]
    return typeof value !== 'string' || value === ''
  })

/** Every text the raw keys hold, whatever its field. */
export const textsIn = (keys: Record<string, unknown>): string[] =>
  Object.values(keys).flatMap(value =>
    typeof value === 'string' ? [value] : []
  )
