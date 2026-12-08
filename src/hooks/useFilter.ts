import * as React from 'react'

const CACHE_MAX_SIZE = 10

interface FilterCache<T> {
  data: T[]
  results: Map<string, T[]>
  fifo: string[]
}

/**
 * Filters a list by a text filter, caching recent results.
 *
 * The rows follow `allData` as it changes (such as contacts that finish
 * loading while a list is open). Callers that rebuild an equal array on
 * every render keep the same filtered array, since only a change in the
 * array's contents counts as new data.
 */
export function useFilter<T>(
  allData: T[],
  filterData: (filter: string, item: T, index: number) => boolean = () => true
): [T[], (filter: string) => void] {
  const [filter, setFilter] = React.useState('')

  // Only replace the rows when their contents change. The ref advances only
  // on a real difference, so repeating a render gives the same answer:
  const stableDataRef = React.useRef(allData)
  if (!isSameArray(stableDataRef.current, allData)) {
    stableDataRef.current = allData
  }
  const stableData = stableDataRef.current

  // Start a fresh cache whenever the rows change:
  const cache = React.useMemo<FilterCache<T>>(
    () => ({ data: stableData, results: new Map(), fifo: [] }),
    [stableData]
  )

  const filteredData = React.useMemo(() => {
    if (filter === '') return cache.data

    const cached = cache.results.get(filter)
    if (cached != null) return cached

    const out = cache.data.filter((item, index) =>
      filterData(filter, item, index)
    )
    cache.results.set(filter, out)
    cache.fifo.unshift(filter)
    if (cache.fifo.length > CACHE_MAX_SIZE) {
      const oldestFilter = cache.fifo.pop()
      if (oldestFilter != null) cache.results.delete(oldestFilter)
    }
    return out
  }, [cache, filter, filterData])

  return [filteredData, setFilter]
}

function isSameArray<T>(a: T[], b: T[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; ++i) {
    if (a[i] !== b[i]) return false
  }
  return true
}
