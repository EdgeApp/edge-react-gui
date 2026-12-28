import { asJSON, asMaybe, asObject, asString } from 'cleaners'

import { makeResponseError } from '../../../util/utils'

export const asBanxaError = asObject({
  errors: asObject({
    title: asString
  })
})

/** Makes the error for a failed reply, with Banxa's own reason if it gave one. */
export const makeBanxaResponseError = (
  path: string,
  status: number,
  text: string
): Error => {
  const banxaError = asMaybe(asJSON(asBanxaError))(text)
  return makeResponseError(
    `Banxa: Unable to fetch ${path}`,
    status,
    banxaError?.errors.title ?? text
  )
}
