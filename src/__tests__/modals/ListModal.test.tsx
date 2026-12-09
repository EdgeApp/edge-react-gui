import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import { Keyboard, Text } from 'react-native'

import { ListModal } from '../../components/modals/ListModal'
import type { FilledTextInputRef } from '../../components/themed/FilledTextInput'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'

const renderRow = (row: string): React.ReactElement => <Text>{row}</Text>
const filterRow = (filterText: string, row: string): boolean =>
  row.toLowerCase().includes(filterText.toLowerCase())

describe('ListModal', () => {
  it('renders the list header above the rows', () => {
    const rendered = render(
      <FakeProviders>
        <ListModal
          bridge={fakeAirshipBridge}
          title="Pick"
          listHeader={<Text>Header</Text>}
          rowsData={['Alice']}
          rowComponent={renderRow}
        />
      </FakeProviders>
    )

    expect(rendered.getByText('Header')).toBeTruthy()
    expect(rendered.getByText('Alice')).toBeTruthy()
    rendered.unmount()
  })

  it('exposes the text input through textInputRef', () => {
    const ref = React.createRef<FilledTextInputRef>()
    const rendered = render(
      <FakeProviders>
        <ListModal bridge={fakeAirshipBridge} title="Pick" textInputRef={ref} />
      </FakeProviders>
    )

    expect(typeof ref.current?.focus).toBe('function')
    rendered.unmount()
  })

  it('shows rows that arrive after the modal opened', () => {
    const rendered = render(
      <FakeProviders>
        <ListModal
          bridge={fakeAirshipBridge}
          title="Pick"
          rowsData={['Alice']}
          rowComponent={renderRow}
          rowDataFilter={filterRow}
        />
      </FakeProviders>
    )
    expect(rendered.queryByText('Bob')).toBeNull()

    rendered.rerender(
      <FakeProviders>
        <ListModal
          bridge={fakeAirshipBridge}
          title="Pick"
          rowsData={['Alice', 'Bob']}
          rowComponent={renderRow}
          rowDataFilter={filterRow}
        />
      </FakeProviders>
    )
    expect(rendered.getByText('Bob')).toBeTruthy()
    rendered.unmount()
  })

  it('shows every row for a prefilled field and filters on typing', () => {
    const rendered = render(
      <FakeProviders>
        <ListModal
          bridge={fakeAirshipBridge}
          title="Pick"
          initialValue="Alice"
          rowsData={['Alice', 'Bob']}
          rowComponent={renderRow}
          rowDataFilter={filterRow}
        />
      </FakeProviders>
    )
    expect(rendered.getByText('Alice')).toBeTruthy()
    expect(rendered.getByText('Bob')).toBeTruthy()

    fireEvent.changeText(rendered.getByTestId('Pick.textInput'), 'bo')
    expect(rendered.queryByText('Alice')).toBeNull()
    expect(rendered.getByText('Bob')).toBeTruthy()
    rendered.unmount()
  })

  it('dismisses the keyboard when the user drags the list', () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss')
    const rendered = render(
      <FakeProviders>
        <ListModal
          bridge={fakeAirshipBridge}
          title="Pick"
          rowsData={['Alice']}
          rowComponent={renderRow}
        />
      </FakeProviders>
    )
    const list = rendered.UNSAFE_root.findAll(
      (node: { props: Record<string, unknown> }) =>
        node.props.onScrollBeginDrag != null
    )[0]

    fireEvent(list, 'scrollBeginDrag')
    expect(dismiss).toHaveBeenCalled()
    dismiss.mockRestore()
    rendered.unmount()
  })
})
