import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import { FlatList, StyleSheet, Text } from 'react-native'

import { AnimatedHeight } from '../../components/common/AnimatedHeight'
import { ShareWalletList } from '../../components/rows/ShareWalletList'
import { countFades, passTime } from '../../util/fake/fakeFades'
import { getRowHeight, measureCreated } from '../../util/fake/fakeMeasure'
import { FakeProviders } from '../../util/fake/FakeProviders'

type Rendered = ReturnType<typeof render>

interface State {
  ids: string[]
  created?: string[]
  searchText?: string
  selected?: string[]
}

const CREATE = 'Create one'
const onCreate = jest.fn<() => void>()

/** Counts what each row costs. */
const renders = new Map<string, number>()
const TestRow = React.memo((props: { id: string; selected: boolean }) => {
  const { id, selected } = props
  renders.set(id, (renders.get(id) ?? 0) + 1)
  return <Text>{`${id}${selected ? ' chosen' : ''}`}</Text>
})
TestRow.displayName = 'TestRow'

const renderRow = (
  row: { key: string },
  selected: boolean
): React.ReactElement => <TestRow id={row.key} selected={selected} />

/** The list takes another object with the same key for a change. */
const rowCache = new Map<string, { key: string }>()
const makeRow = (key: string): { key: string } => {
  const row = rowCache.get(key) ?? { key }
  rowCache.set(key, row)
  return row
}

const makeElement = (state: State, canCreate = true): React.ReactElement => (
  <FakeProviders>
    <ShareWalletList
      rows={state.ids.map(makeRow)}
      createdKeys={new Set(state.created)}
      selectedKeys={new Set(state.selected)}
      searchText={state.searchText}
      renderRow={renderRow}
      createTitle={canCreate ? CREATE : undefined}
      onCreate={onCreate}
    />
  </FakeProviders>
)

/**
 * The list memoizes on its props, so this keeps them while time passes. Only
 * `setState` renders again.
 */
const renderList = (
  initial: State,
  canCreate?: boolean
): { rendered: Rendered; setState: (state: State) => void } => {
  const rendered = render(makeElement(initial, canCreate))
  return {
    rendered,
    setState: state => {
      rendered.rerender(makeElement(state, canCreate))
    }
  }
}

const getList = (
  rendered: Rendered
): ReturnType<Rendered['UNSAFE_getByType']> =>
  rendered.UNSAFE_getByType(FlatList)
const getKeys = (rendered: Rendered): string[] =>
  getList(rendered).props.data.map((row: { key: string }) => row.key)

const measure = (
  rendered: Rendered,
  viewHeight: number,
  contentHeight: number
): void => {
  act(() => {
    const { onContentSizeChange, onLayout } = getList(rendered).props
    onLayout({ nativeEvent: { layout: { height: viewHeight } } })
    onContentSizeChange(300, contentHeight)
  })
}

const getHeight = (rendered: Rendered): number | undefined => {
  const [view] = rendered
    .UNSAFE_getByType(AnimatedHeight)
    .findAll(node => typeof node.type === 'string')
  const { jestAnimatedStyle, style } = view.props
  return StyleSheet.flatten([style, jestAnimatedStyle?.value]).height
}

describe('ShareWalletList', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('ends with a row to create a wallet, if there can be one', async () => {
    const { rendered } = renderList({ ids: ['a', 'b'] })
    expect(getKeys(rendered)).toEqual(['a', 'b', 'create'])
    fireEvent.press(rendered.getByText(CREATE))
    await passTime(20)
    expect(onCreate).toHaveBeenCalledTimes(1)
    rendered.unmount()

    const without = renderList({ ids: ['a'] }, false).rendered
    expect(getKeys(without)).toEqual(['a'])
    without.unmount()

    const empty = renderList({ ids: [] }, false).rendered
    await passTime(20)
    expect(getHeight(empty)).toBe(0)
    empty.unmount()
  })

  it('draws one row again when one is chosen', () => {
    const ids = ['a', 'b', 'c']
    const { rendered, setState } = renderList({ ids })
    renders.clear()
    setState({ ids, selected: ['b'] })
    expect(rendered.queryByText('b chosen')).not.toBeNull()
    expect([...renders]).toEqual([['b', 1]])
    rendered.unmount()
  })

  it('stretches a created row in without a fade, as the sheet grows', async () => {
    const { rendered, setState } = renderList({ ids: ['a'] })
    measure(rendered, 120, 120)
    await passTime(20)
    expect(getHeight(rendered)).toBe(120)
    // Rows that are there at first do not enter:
    expect(getRowHeight(rendered.getByText('a'))).toBeUndefined()
    const scroll = jest.spyOn(getList(rendered).instance, 'scrollToOffset')

    setState({ ids: ['a', 'b'], created: ['b'], selected: ['b'] })
    // Nothing moves until its height is known:
    expect(getKeys(rendered)).toEqual(['a', 'create'])
    measureCreated(rendered, 60)
    // It is there and chosen from its first frame:
    expect(getKeys(rendered)).toEqual(['a', 'b', 'create'])
    expect(rendered.queryByText('b chosen')).not.toBeNull()
    expect(getRowHeight(rendered.getByText('b chosen'))).toBe(0)
    expect(getRowHeight(rendered.getByText('a'))).toBeUndefined()
    expect(getRowHeight(rendered.getByText(CREATE))).toBeUndefined()

    // The sheet grows by as much in every frame, so nothing is cut off:
    for (let i = 0; i < 7; ++i) {
      expect(await countFades(rendered, 20)).toBe(0)
      const height = getRowHeight(rendered.getByText('b chosen')) ?? NaN
      expect(getHeight(rendered)).toBeCloseTo(120 + height)
    }
    expect(getHeight(rendered)).toBeGreaterThan(120)
    expect(getHeight(rendered)).toBeLessThan(180)
    measure(rendered, 120, 180)
    measure(rendered, 180, 180)
    await passTime(300)
    expect(getHeight(rendered)).toBe(180)
    expect(getRowHeight(rendered.getByText('b chosen'))).toBe(60)
    expect(scroll).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('fades when a wallet loads before a created row is measured', async () => {
    const { rendered, setState } = renderList({ ids: ['a'] })
    measure(rendered, 120, 120)
    setState({ ids: ['a', 'c'], created: ['c'] })
    expect(getKeys(rendered)).toEqual(['a', 'create'])
    setState({ ids: ['a', 'b', 'c'], created: ['c'] })
    expect(await countFades(rendered, 400)).toBe(1)
    expect(getKeys(rendered)).toEqual(['a', 'b', 'c', 'create'])
    expect(getRowHeight(rendered.getByText('c'))).toBeUndefined()
    rendered.unmount()
  })

  it('scrolls to a created row when the sheet is full', async () => {
    const { rendered, setState } = renderList({ ids: ['a'] })
    measure(rendered, 120, 300)
    const scroll = jest
      .spyOn(getList(rendered).instance, 'scrollToOffset')
      .mockImplementation(() => {})
    setState({ ids: ['a', 'b'], created: ['b'] })
    measureCreated(rendered, 60)
    // The row is still growing:
    measure(rendered, 120, 330)
    await passTime(60)
    measure(rendered, 120, 360)
    await passTime(60)
    expect(scroll).not.toHaveBeenCalled()
    await passTime(60)
    expect(scroll.mock.calls).toEqual([[{ offset: 240, animated: true }]])
    rendered.unmount()
  })

  it('scrolls after growing when the new row does not fit', async () => {
    const { rendered, setState } = renderList({ ids: ['a'] })
    measure(rendered, 120, 120)
    const scroll = jest
      .spyOn(getList(rendered).instance, 'scrollToOffset')
      .mockImplementation(() => {})
    setState({ ids: ['a', 'b'], created: ['b'] })
    measureCreated(rendered, 60)
    measure(rendered, 120, 180)
    await passTime(60)
    measure(rendered, 150, 180)
    await passTime(60)
    expect(scroll).not.toHaveBeenCalled()
    await passTime(60)
    expect(scroll.mock.calls).toEqual([[{ offset: 30, animated: true }]])
    rendered.unmount()
  })

  it('starts a new list when a search changes the rows', async () => {
    const ids = ['a', 'b', 'c']
    const { rendered, setState } = renderList({ ids })
    const before = getList(rendered).instance

    // The same rows change nothing:
    setState({ ids, searchText: ' ' })
    expect(await countFades(rendered, 400)).toBe(0)
    expect(getList(rendered).instance).toBe(before)

    setState({ ids: ['b'], searchText: 'b' })
    // The old rows stay until they are invisible:
    expect(getKeys(rendered)).toEqual(['a', 'b', 'c', 'create'])
    expect(getList(rendered).instance).toBe(before)
    expect(await countFades(rendered, 400)).toBe(1)
    expect(getKeys(rendered)).toEqual(['b', 'create'])
    expect(getList(rendered).instance).not.toBe(before)
    rendered.unmount()
  })

  it('keeps its place when a wallet loads, and nothing slides', async () => {
    const { rendered, setState } = renderList({ ids: ['a'] })
    const before = getList(rendered).instance
    setState({ ids: ['a', 'b'] })
    expect(getKeys(rendered)).toEqual(['a', 'create'])
    expect(await countFades(rendered, 200)).toBe(1)
    expect(getKeys(rendered)).toEqual(['a', 'b', 'create'])
    expect(getList(rendered).instance).toBe(before)
    expect(getRowHeight(rendered.getByText('b'))).toBeUndefined()
    rendered.unmount()
  })

  it('follows a row that another one replaced, created ones too', async () => {
    const { rendered, setState } = renderList({ ids: ['a', 'b'] })
    const before = getList(rendered).instance
    setState({ ids: ['a', 'b', 'c'], created: ['c'] })
    measureCreated(rendered, 60)
    await passTime(400)
    for (const key of ['a', 'c']) {
      rowCache.delete(key)
      setState({ ids: ['a', 'b', 'c'], created: ['c'] })
      expect(await countFades(rendered, 400)).toBe(1)
      expect(getList(rendered).props.data).toContain(rowCache.get(key))
      expect(getKeys(rendered)).toEqual(['a', 'b', 'c', 'create'])
      expect(getList(rendered).instance).toBe(before)
    }
    rendered.unmount()
  })

  it('fades a created row in with a loaded one, and scrolls to it', async () => {
    const { rendered, setState } = renderList({ ids: ['a'] })
    measure(rendered, 120, 300)
    const scroll = jest
      .spyOn(getList(rendered).instance, 'scrollToOffset')
      .mockImplementation(() => {})
    setState({ ids: ['a', 'b', 'c'], created: ['c'] })
    expect(await countFades(rendered, 400)).toBe(1)
    expect(getRowHeight(rendered.getByText('c'))).toBeUndefined()
    measure(rendered, 120, 420)
    await passTime(120)
    expect(scroll.mock.calls).toEqual([[{ offset: 300, animated: true }]])

    // A search that brings it back is not news:
    setState({ ids: ['a'], created: ['c'], searchText: 'a' })
    await passTime(400)
    setState({ ids: ['a', 'b', 'c'], created: ['c'], searchText: '' })
    await passTime(400)
    measure(rendered, 120, 420)
    await passTime(120)
    expect(scroll).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })
})
