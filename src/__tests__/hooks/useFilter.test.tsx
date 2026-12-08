import { describe, expect, it } from '@jest/globals'
import { act, renderHook } from '@testing-library/react-native'

import { useFilter } from '../../hooks/useFilter'

const startsWith = (filter: string, item: string): boolean =>
  item.startsWith(filter)

describe('useFilter', () => {
  it('keeps the same rows for an equal array built on each render', () => {
    const { result, rerender } = renderHook(
      ({ data }: { data: string[] }) => useFilter(data, startsWith),
      { initialProps: { data: ['apple', 'banana'] } }
    )
    const first = result.current[0]

    rerender({ data: ['apple', 'banana'] })
    expect(result.current[0]).toBe(first)
  })

  it('shows rows that arrive after mount', () => {
    const { result, rerender } = renderHook(
      ({ data }: { data: string[] }) => useFilter(data, startsWith),
      { initialProps: { data: [] as string[] } }
    )
    expect(result.current[0]).toEqual([])

    rerender({ data: ['apple', 'banana'] })
    expect(result.current[0]).toEqual(['apple', 'banana'])
  })

  it('applies the current filter to new rows', () => {
    const { result, rerender } = renderHook(
      ({ data }: { data: string[] }) => useFilter(data, startsWith),
      { initialProps: { data: ['apple', 'banana'] } }
    )
    act(() => {
      result.current[1]('a')
    })
    expect(result.current[0]).toEqual(['apple'])

    rerender({ data: ['apple', 'banana', 'avocado'] })
    expect(result.current[0]).toEqual(['apple', 'avocado'])
  })
})
