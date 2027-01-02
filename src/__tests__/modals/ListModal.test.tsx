import { describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import { CountryListModal } from '../../components/modals/CountryListModal'
import { FiatListModal } from '../../components/modals/FiatListModal'
import { ListModal } from '../../components/modals/ListModal'
import { StateProvinceListModal } from '../../components/modals/StateProvinceListModal'
import { EdgeText } from '../../components/themed/EdgeText'
import { ModalFilledTextInput } from '../../components/themed/FilledTextInput'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'

const renderRow = (name: string): React.ReactElement => (
  <EdgeText>{name}</EdgeText>
)

describe('ListModal', () => {
  it('allows dictation in its search, without correction', () => {
    const rendered = render(
      <FakeProviders>
        <ListModal bridge={fakeAirshipBridge} title="Pick" />
      </FakeProviders>
    )
    expect(rendered.UNSAFE_getByType(ModalFilledTextInput).props).toMatchObject(
      { allowDictation: true, autoCorrect: false }
    )
    rendered.unmount()
  })

  it('has no text field when told so', () => {
    const rendered = render(
      <FakeProviders>
        <ListModal
          bridge={fakeAirshipBridge}
          rowComponent={renderRow}
          rowsData={['Alpha']}
          textInput={false}
        />
      </FakeProviders>
    )
    expect(rendered.UNSAFE_queryByType(ModalFilledTextInput)).toBeNull()
    expect(rendered.getByText('Alpha')).toBeTruthy()
    rendered.unmount()
  })

  // Android's ordinary keyboard starts each word with a capital here:
  it('still finds a row by a word with a capital', () => {
    const rendered = render(
      <FakeProviders>
        <CountryListModal bridge={fakeAirshipBridge} countryCode="US" />
      </FakeProviders>
    )
    const field = rendered.UNSAFE_getByType(ModalFilledTextInput)
    const search = (text: string): void => {
      fireEvent(field, 'changeText', text)
    }
    search('Germ')
    expect(rendered.getByText('Germany')).toBeTruthy()
    expect(rendered.queryByText('France')).toBeNull()
    search('germ')
    expect(rendered.getByText('Germany')).toBeTruthy()
    rendered.unmount()
  })

  // A keyboard puts a space after a word picked from its suggestions:
  it('finds and picks a row by a word with a space after it', () => {
    const resolve = jest.fn()
    const bridge: any = { ...fakeAirshipBridge, resolve }
    const rendered = render(
      <FakeProviders>
        <CountryListModal bridge={bridge} countryCode="US" />
      </FakeProviders>
    )
    const field = rendered.UNSAFE_getByType(ModalFilledTextInput)
    fireEvent(field, 'changeText', 'Germany ')
    expect(rendered.getByText('Germany')).toBeTruthy()
    expect(field.props.value).toBe('Germany ')
    fireEvent(field, 'submitEditing')
    expect(resolve).toHaveBeenCalledWith('DE')
    rendered.unmount()
  })

  it('returns typed text without the spaces around it', () => {
    const resolve = jest.fn()
    const bridge: any = { ...fakeAirshipBridge, resolve }
    const rendered = render(
      <FakeProviders>
        <ListModal bridge={bridge} title="Pick" />
      </FakeProviders>
    )
    const field = rendered.UNSAFE_getByType(ModalFilledTextInput)
    fireEvent(field, 'changeText', 'Green Garden ')
    fireEvent(field, 'submitEditing')
    expect(resolve).toHaveBeenCalledWith('Green Garden')
    rendered.unmount()
  })

  it('leaves text it opened with alone when nothing was typed', () => {
    const resolve = jest.fn()
    const bridge: any = { ...fakeAirshipBridge, resolve }
    const rendered = render(
      <FakeProviders>
        <ListModal bridge={bridge} initialValue="Green Garden " title="Pick" />
      </FakeProviders>
    )
    const field = rendered.UNSAFE_getByType(ModalFilledTextInput)
    fireEvent(field, 'submitEditing')
    expect(resolve).toHaveBeenCalledWith('Green Garden ')
    rendered.unmount()
  })

  // The list reports its rows again and again while the keyboard moves:
  it.each([
    [
      'FiatListModal',
      (bridge: any) => <FiatListModal bridge={bridge} />,
      { label: 'EUR', value: 'iso:EUR' },
      { label: 'EUR', value: 'iso:EUR' }
    ],
    [
      'StateProvinceListModal',
      (bridge: any) => (
        <StateProvinceListModal
          bridge={bridge}
          countryCode="US"
          stateProvinces={[{ name: 'Texas', 'alpha-2': 'TX' }]}
        />
      ),
      { name: 'Texas', 'alpha-2': 'TX' },
      'TX'
    ]
  ])(
    'picks the row that is left, which costs no render, in %s',
    (name, makeModal, item, picked) => {
      const resolve = jest.fn()
      const onRender = jest.fn()
      const rendered = render(
        <FakeProviders>
          <React.Profiler id="modal" onRender={onRender}>
            {makeModal({ ...fakeAirshipBridge, resolve })}
          </React.Profiler>
        </FakeProviders>
      )
      const list = rendered.UNSAFE_getByType(ListModal)
      const field = rendered.UNSAFE_getByType(ModalFilledTextInput)
      onRender.mockClear()
      const report = (items: unknown[]): void => {
        act(() => {
          list.props.onViewableItemsChanged({
            viewableItems: items.map(item => ({ item })),
            changed: []
          })
        })
        fireEvent(field, 'submitEditing')
      }
      report([])
      if (name === 'FiatListModal') report([item, item])
      expect(resolve).not.toHaveBeenCalled()
      report([item])
      expect(resolve).toHaveBeenCalledWith(picked)
      expect(onRender).not.toHaveBeenCalled()
      rendered.unmount()
    }
  )
})
