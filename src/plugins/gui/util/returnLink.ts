/**
 * Reads the query parameters of a partner's return link.
 *
 * Some partners append their own parameters to our return URL with a second
 * `?` instead of an `&`, as in `?status=success?orderId=abc`, or put a stray
 * `?` in front of a value, as in `?status=?success`. The URL parser leaves
 * those inside the value before them, so this splits them back out. Each key
 * keeps its first value that is not empty.
 */
export const parseReturnLinkQuery = (
  query: Record<string, string | null>
): Map<string, string> => {
  const params = new Map<string, string>()
  const addParam = (key: string, value: string): void => {
    if (value !== '' && !params.has(key)) params.set(key, value)
  }

  for (const [key, value] of Object.entries(query)) {
    const [ownValue, ...appended] = (value ?? '').split('?')
    addParam(key, ownValue)
    for (const pair of appended.flatMap(text => text.split('&'))) {
      const [appendedKey, ...rest] = pair.split('=')
      if (rest.length === 0) addParam(key, appendedKey)
      else addParam(appendedKey, rest.join('='))
    }
  }
  return params
}
