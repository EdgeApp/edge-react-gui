interface LoginSession {
  /** A number that changes whenever the customer logs out. */
  getLoginSession: () => number
  endLoginSession: () => void
  /**
   * Keeps one value per key for as long as the customer stays logged in, so
   * that nothing learned under one account reaches the next.
   */
  makeLoginCache: <Value>(create: () => Value) => (key: string) => Value
}

const makeLoginSession = (): LoginSession => {
  let session = 0
  return {
    getLoginSession: () => session,

    endLoginSession() {
      ++session
    },

    makeLoginCache<Value>(create: () => Value) {
      let cacheSession = session
      let values = new Map<string, Value>()
      return (key: string) => {
        if (cacheSession !== session) {
          cacheSession = session
          values = new Map()
        }
        const value = values.get(key) ?? create()
        values.set(key, value)
        return value
      }
    }
  }
}

export const { endLoginSession, getLoginSession, makeLoginCache } =
  makeLoginSession()
