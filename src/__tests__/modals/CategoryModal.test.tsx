import { describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import { defaultCategories } from '../../actions/CategoriesActions'
import { CategoryModal } from '../../components/modals/CategoryModal'
import { ModalFilledTextInput } from '../../components/themed/FilledTextInput'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

describe('CategoryModal', () => {
  const fakeAccount: any = { disklet: { getText: async () => '' } }
  const fakeState: FakeState = {
    core: {
      account: fakeAccount
    },
    ui: {
      subcategories: defaultCategories.slice(0, 4)
    }
  }

  it('should render with an empty subcategory', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <CategoryModal bridge={fakeAirshipBridge} initialCategory="Exchange:" />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('should render with a subcategory', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <CategoryModal
          bridge={fakeAirshipBridge}
          initialCategory="Income:Paycheck"
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  // Android's ordinary keyboard starts each word with a capital here, and
  // puts a space after a word picked from its suggestions:
  it.each(['Coffee', 'Coffee beans '])(
    'finds a saved category by "%s"',
    async text => {
      const setText = jest.fn(async () => {})
      const resolve = jest.fn()
      const bridge: any = { ...fakeAirshipBridge, resolve }
      const saved = { categories: ['Expense:coffee beans', 'Income:Salary'] }
      const rendered = render(
        <FakeProviders
          initialState={{
            core: {
              account: {
                disklet: { getText: async () => JSON.stringify(saved), setText }
              } as any
            },
            ui: { subcategories: saved.categories }
          }}
        >
          <CategoryModal bridge={bridge} initialCategory="Expense:" />
        </FakeProviders>
      )
      fireEvent(
        rendered.UNSAFE_getByType(ModalFilledTextInput),
        'changeText',
        text
      )
      expect(rendered.queryByText('Income:Salary')).toBeNull()
      fireEvent.press(rendered.getByText('Expense:coffee beans'))
      await act(async () => {})

      expect(resolve).toHaveBeenCalledWith('Expense:coffee beans')
      expect(setText).not.toHaveBeenCalled()
      rendered.unmount()
    }
  )

  it('saves no second category for a space at the end', async () => {
    const setText = jest.fn(async () => {})
    const resolve = jest.fn()
    const bridge: any = { ...fakeAirshipBridge, resolve }
    const saved = { categories: ['Expense:Coffee Beans'] }
    const rendered = render(
      <FakeProviders
        initialState={{
          core: {
            account: {
              disklet: { getText: async () => JSON.stringify(saved), setText }
            } as any
          },
          ui: { subcategories: saved.categories }
        }}
      >
        <CategoryModal bridge={bridge} initialCategory="Expense:" />
      </FakeProviders>
    )
    const field = rendered.UNSAFE_getByType(ModalFilledTextInput)
    fireEvent(field, 'changeText', 'Coffee Beans ')
    expect(field.props.value).toBe('Coffee Beans ')
    fireEvent(field, 'submitEditing')
    await act(async () => {})

    expect(resolve).toHaveBeenCalledWith('Expense:Coffee Beans')
    expect(setText).not.toHaveBeenCalled()
    rendered.unmount()
  })
})
