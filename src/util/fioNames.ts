import { asBoolean, asJSON, asMaybe, asObject } from 'cleaners'
import type { EdgeAccount } from 'edge-core-js'

/**
 * What the app and the CLI share about FIO names.
 *
 * Node-safe: no react-native, no Redux, no Airship.
 */

/**
 * The FIO names the app has seen: ones the user sent to, asked for funds or
 * was paid by, and both sides of every request in the user's list. Anyone can
 * send the user a request, so a name here is no proof of an earlier payment.
 */
export const FIO_ADDRESS_CACHE = 'FioAddressCache.json'

// The fallback is a function, because `addToFioAddressCache` adds to the
// object it gets:
const asFioAddressCache = asJSON(
  asObject({
    addresses: asMaybe(asObject(asMaybe(asBoolean, false)), () => ({}))
  }).withRest
)
export type FioAddresses = ReturnType<typeof asFioAddressCache>

/** Reads the cache. A missing or corrupt file is an empty one. */
export const getFioAddressCache = async (
  account: EdgeAccount
): Promise<FioAddresses> => {
  try {
    return asFioAddressCache(await account.disklet.getText(FIO_ADDRESS_CACHE))
  } catch (error: unknown) {
    return { addresses: {} }
  }
}

/**
 * True when the part of a FIO address before the @ reads like a wallet
 * address rather than a person's name: letters and digits only, at least as
 * long as the shortest common address formats.
 */
export const looksLikeAddress = (namePart: string): boolean =>
  /^[a-zA-Z0-9]{25,}$/.test(namePart)
