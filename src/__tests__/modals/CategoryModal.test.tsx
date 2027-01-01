import { describe, expect, it, jest } from '@jest/globals'
import {
  act,
  fireEvent,
  render,
  type RenderResult
} from '@testing-library/react-native'
import * as React from 'react'
import type { ReactTestInstance } from 'react-test-renderer'

import { defaultCategories } from '../../actions/CategoriesActions'
import { CategoryModal } from '../../components/modals/CategoryModal'
import { ModalFilledTextInput } from '../../components/themed/FilledTextInput'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { makeFakeDiskletAccount } from '../../util/fake/fakeDisklet'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

describe('CategoryModal', () => {
  const fakeState: FakeState = {
    core: {
      account: makeFakeDiskletAccount({ synced: '' })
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

  /** Opens the modal over some saved categories. */
  const open = (
    categories: string[],
    initialCategory: string
  ): {
    field: ReactTestInstance
    rendered: RenderResult
    resolve: jest.Mock
    writes: string[]
  } => {
    const resolve = jest.fn()
    const writes: string[] = []
    const bridge: any = { ...fakeAirshipBridge, resolve }
    const account = makeFakeDiskletAccount({
      synced: JSON.stringify({ categories }),
      onSyncedWrite: (path, text) => writes.push(text)
    })
    const rendered = render(
      <FakeProviders
        initialState={{ core: { account }, ui: { subcategories: categories } }}
      >
        <CategoryModal bridge={bridge} initialCategory={initialCategory} />
      </FakeProviders>
    )
    const field = rendered.UNSAFE_getByType(ModalFilledTextInput)
    return { field, rendered, resolve, writes }
  }

  // Android's ordinary keyboard starts each word with a capital here, and
  // puts a space after a word picked from its suggestions:
  it.each(['Coffee', 'Coffee beans '])(
    'finds a saved category by "%s"',
    async text => {
      const { field, rendered, resolve, writes } = open(
        ['Expense:coffee beans', 'Income:Salary'],
        'Expense:'
      )
      fireEvent(field, 'changeText', text)
      expect(rendered.queryByText('Income:Salary')).toBeNull()
      fireEvent.press(rendered.getByText('Expense:coffee beans'))
      await act(async () => {})

      expect(resolve).toHaveBeenCalledWith('Expense:coffee beans')
      expect(writes).toEqual([])
      rendered.unmount()
    }
  )

  it.each(['Coffee Beans ', 'coffee beans', 'Coffee beans '])(
    'saves no second category for "%s"',
    async text => {
      const { field, rendered, resolve, writes } = open(
        ['Expense:Coffee Beans'],
        'Expense:'
      )
      fireEvent(field, 'changeText', text)
      expect(field.props.value).toBe(text)
      // No row offers to add it either:
      expect(rendered.queryByText(`Expense:${text.trim()}`) == null).toBe(
        text.trim() !== 'Coffee Beans'
      )
      fireEvent(field, 'submitEditing')
      await act(async () => {})

      expect(resolve).toHaveBeenCalledWith('Expense:Coffee Beans')
      expect(writes).toEqual([])
      rendered.unmount()
    }
  )

  it('saves a new category without the spaces around it', async () => {
    const { field, rendered, resolve, writes } = open(
      ['Expense:Coffee Beans'],
      'Expense:'
    )
    fireEvent(field, 'changeText', 'Tea ')
    fireEvent(field, 'submitEditing')
    await act(async () => {})

    expect(resolve).toHaveBeenCalledWith('Expense:Tea')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(writes[0]).categories).toContain('Expense:Tea')
    rendered.unmount()
  })

  it.each([
    ['the one typed of two alike', 'Expense:', 'food', 'Expense:food'],
    ['the one it opened with', 'Expense:Tea ', 'Tea', 'Expense:Tea ']
  ])('picks %s', async (_, initialCategory, text, picked) => {
    const { field, rendered, resolve, writes } = open(
      ['Expense:Food', 'Expense:food', 'Expense:Tea '],
      initialCategory
    )
    fireEvent(field, 'changeText', text)
    fireEvent(field, 'submitEditing')
    await act(async () => {})

    expect(resolve).toHaveBeenCalledWith(picked)
    expect(writes).toEqual([])
    rendered.unmount()
  })

  // One can be there from before, or from another app:
  it.each(['Expense:Food ', 'Expense: Food', 'Expense:food'])(
    'leaves "%s" alone when nothing was typed',
    async saved => {
      const { field, rendered, resolve, writes } = open(
        ['Expense:Food', saved],
        saved
      )
      fireEvent(field, 'submitEditing')
      await act(async () => {})

      expect(resolve).toHaveBeenCalledWith(saved)
      expect(writes).toEqual([])
      rendered.unmount()
    }
  )

  it.each([
    ['Food', ['Expense:food']],
    ['FOOD ', ['Expense:food']],
    // An older spelling is saved too:
    ['FOOD', ['Expense:Food', 'Expense:food']]
  ])(
    'keeps new capitals of the category it opened with, as "%s" with %j',
    async (text, categories) => {
      const { field, rendered, resolve, writes } = open(
        categories,
        'Expense:food'
      )
      const typed = `Expense:${text.trim()}`
      fireEvent(field, 'changeText', text)
      expect(rendered.getByText(typed)).toBeTruthy()
      fireEvent(field, 'submitEditing')
      await act(async () => {})

      expect(resolve).toHaveBeenCalledWith(typed)
      expect(writes).toHaveLength(1)
      rendered.unmount()
    }
  )

  it('leaves the spaces behind when only the main category changes', async () => {
    const { field, rendered, resolve } = open(
      ['Expense:Coffee '],
      'Expense:Coffee '
    )
    expect(rendered.getByText('Transfer:Coffee')).toBeTruthy()
    fireEvent.press(rendered.getByText('Income'))
    fireEvent(field, 'submitEditing')
    await act(async () => {})

    expect(resolve).toHaveBeenCalledWith('Income:Coffee')
    rendered.unmount()
  })

  it('finds the saved category under another main category', async () => {
    const { field, rendered, resolve, writes } = open(
      ['Expense:food', 'Income:Food'],
      'Expense:food'
    )
    fireEvent.press(rendered.getByText('Income'))
    fireEvent(field, 'submitEditing')
    await act(async () => {})

    expect(resolve).toHaveBeenCalledWith('Income:Food')
    expect(writes).toEqual([])
    rendered.unmount()
  })
})
