import * as React from 'react'

const CACHE_MAX_SIZE = 10

/**
 * Filters a list by a search string, caching recent results.
 * The filtered rows follow `allData`, so rows that arrive after mount show up
 * under the current filter text.
 */
export function useFilter<T>(
  allData: T[],
  filterData: (filter: string, item: T, index: number) => boolean = () => true
): [T[], (filter: string) => void] {
  const [filter, setFilter] = React.useState('')

  // Callers pass inline filter functions, so read the latest one from a ref
  // rather than invalidating the cache on every render:
  const filterDataRef = React.useRef(filterData)
  filterDataRef.current = filterData

  // A new data array starts a new cache:
  const cache = React.useMemo(() => {
    return { results: new Map<string, T[]>([['', allData]]), order: [''] }
  }, [allData])

  const filteredData = React.useMemo(() => {
    const cached = cache.results.get(filter)
    if (cached != null) return cached

    const result = allData.filter((item, index) =>
      filterDataRef.current(filter, item, index)
    )
    cache.results.set(filter, result)
    cache.order.unshift(filter)
    if (cache.order.length >= CACHE_MAX_SIZE) {
      const oldest = cache.order.pop()
      if (oldest != null) cache.results.delete(oldest)
    }
    return result
  }, [allData, cache, filter])

  return [filteredData, setFilter]
}
