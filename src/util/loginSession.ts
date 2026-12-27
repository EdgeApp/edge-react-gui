let session = 0

/** A number that changes whenever the customer logs out. */
export const getLoginSession = (): number => session

export const endLoginSession = (): void => {
  ++session
}

/**
 * Keeps one value per key for as long as the customer stays logged in, so
 * that nothing learned under one account reaches the next.
 */
export const makeLoginCache = <Value>(
  create: () => Value
): ((key: string) => Value) => {
  let cacheSession = session
  let values = new Map<string, Value>()
  return key => {
    if (cacheSession !== session) {
      cacheSession = session
      values = new Map()
    }
    const value = values.get(key) ?? create()
    values.set(key, value)
    return value
  }
}
