import { describe, expect, it } from '@jest/globals'
import { fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import { AlertCardUi4 } from '../../components/cards/AlertCard'
import { ErrorCard, I18nError } from '../../components/cards/ErrorCard'
import { lstrings } from '../../locales/strings'
import { FakeProviders } from '../../util/fake/FakeProviders'

const DETAILS = 'No addresses to process'

const renderCard = (error: unknown): ReturnType<typeof render> =>
  render(
    <FakeProviders>
      <ErrorCard error={error} />
    </FakeProviders>
  )

describe('ErrorCard', () => {
  it('shows a plain I18nError in the error style without a details row', () => {
    const rendered = renderCard(new I18nError('Title', 'Message'))

    expect(rendered.UNSAFE_getByType(AlertCardUi4).props.type).toBe('error')
    expect(rendered.queryByText('Title')).not.toBeNull()
    expect(rendered.queryByText('Message')).not.toBeNull()
    expect(rendered.queryByText(lstrings.error_details_title)).toBeNull()
    rendered.unmount()
  })

  it('shows a warning I18nError in the warning style', () => {
    const rendered = renderCard(
      new I18nError('Title', 'Message', { type: 'warning' })
    )

    expect(rendered.UNSAFE_getByType(AlertCardUi4).props.type).toBe('warning')
    rendered.unmount()
  })

  it('expands and collapses the details', () => {
    const rendered = renderCard(
      new I18nError('Title', 'Message', { details: DETAILS })
    )
    expect(rendered.queryByText(DETAILS)).toBeNull()

    fireEvent.press(rendered.getByText(lstrings.error_details_title))
    expect(rendered.queryByText(DETAILS)).not.toBeNull()
    expect(rendered.queryByText('Message')).not.toBeNull()

    fireEvent.press(rendered.getByText(lstrings.error_details_title))
    expect(rendered.queryByText(DETAILS)).toBeNull()
    rendered.unmount()
  })

  it('tells screen readers whether the details are expanded', () => {
    const rendered = renderCard(
      new I18nError('Title', 'Message', { details: DETAILS })
    )
    const name = lstrings.error_details_title
    expect(
      rendered.queryByRole('button', { name, expanded: false })
    ).not.toBeNull()

    fireEvent.press(rendered.getByText(name))
    expect(
      rendered.queryByRole('button', { name, expanded: true })
    ).not.toBeNull()
    rendered.unmount()
  })

  it('shows no details row for empty details', () => {
    const rendered = renderCard(
      new I18nError('Title', 'Message', { details: '' })
    )

    expect(rendered.queryByText(lstrings.error_details_title)).toBeNull()
    rendered.unmount()
  })

  it('collapses the details when the error changes', () => {
    const rendered = renderCard(
      new I18nError('Title', 'Message', { details: DETAILS })
    )
    fireEvent.press(rendered.getByText(lstrings.error_details_title))
    expect(rendered.queryByText(DETAILS)).not.toBeNull()

    rendered.rerender(
      <FakeProviders>
        <ErrorCard
          error={new I18nError('Title', 'Message', { details: 'Other text' })}
        />
      </FakeProviders>
    )
    expect(rendered.queryByText(lstrings.error_details_title)).not.toBeNull()
    expect(rendered.queryByText(DETAILS)).toBeNull()
    expect(rendered.queryByText('Other text')).toBeNull()
    rendered.unmount()
  })
})
