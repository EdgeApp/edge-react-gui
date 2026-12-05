import { describe, expect, it } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import * as React from 'react'

import { useFilter } from '../../hooks/useFilter'

const startsWith = (filter: string, item: string): boolean =>
  item.startsWith(filter)

interface ProbeProps {
  data: string[]
  onRender: (rows: string[], setFilter: (filter: string) => void) => void
}

const Probe: React.FC<ProbeProps> = props => {
  const { data, onRender } = props
  const [rows, setFilter] = useFilter(data, startsWith)
  onRender(rows, setFilter)
  return null
}

describe('useFilter', () => {
  it('filters by the search text', () => {
    let rows: string[] = []
    let setFilter: (filter: string) => void = () => undefined
    const handleRender = (
      nextRows: string[],
      nextSetFilter: (filter: string) => void
    ): void => {
      rows = nextRows
      setFilter = nextSetFilter
    }

    render(
      <Probe data={['apple', 'avocado', 'banana']} onRender={handleRender} />
    )
    expect(rows).toEqual(['apple', 'avocado', 'banana'])

    act(() => {
      setFilter('a')
    })
    expect(rows).toEqual(['apple', 'avocado'])

    act(() => {
      setFilter('')
    })
    expect(rows).toEqual(['apple', 'avocado', 'banana'])
  })

  it('re-filters new data with the current search text', () => {
    let rows: string[] = []
    let setFilter: (filter: string) => void = () => undefined
    const handleRender = (
      nextRows: string[],
      nextSetFilter: (filter: string) => void
    ): void => {
      rows = nextRows
      setFilter = nextSetFilter
    }

    const rendered = render(<Probe data={[]} onRender={handleRender} />)
    act(() => {
      setFilter('b')
    })
    expect(rows).toEqual([])

    rendered.rerender(
      <Probe data={['apple', 'banana', 'blueberry']} onRender={handleRender} />
    )
    expect(rows).toEqual(['banana', 'blueberry'])

    act(() => {
      setFilter('')
    })
    expect(rows).toEqual(['apple', 'banana', 'blueberry'])
  })
})
