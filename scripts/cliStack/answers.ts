/** Cleaners for the answers that more than one file here reads. */
import { asArray, asBoolean, asObject, asOptional, asString } from 'cleaners'

/** `check-password` and `check-pin`. */
export const asOk = asObject({ ok: asBoolean })

/** `get-login-key`. */
export const asLoginKey = asObject({ loginKey: asString })

/** `local-users`. */
export const asLocalUsers = asObject({
  localUsers: asArray(
    asObject({ loginId: asString, username: asOptional(asString) })
  )
})

/** `username-available`. */
export const asAvailable = asObject({
  username: asString,
  available: asBoolean
})

/** A new wallet, or any other. */
export const asWalletId = asObject({ walletId: asString })
