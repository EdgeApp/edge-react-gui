import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import type { AirshipBridge } from 'react-native-airship'

import { SurveyModal } from '../../components/modals/SurveyModal'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'

const mockLogEvent = jest.fn()
jest.mock('../../util/tracking', () => ({
  ...jest.requireActual<object>('../../util/tracking'),
  logEvent: (...args: unknown[]) => {
    mockLogEvent(...args)
    return () => {}
  }
}))

// The end-to-end scenario (`e2e/tests/accounts/login/survey.e2e.ts`) only
// dismisses the survey.
describe('SurveyModal', () => {
  it("submits an answer in the user's own words, and closes", () => {
    const resolve = jest.fn()
    const bridge = {
      ...fakeAirshipBridge,
      resolve
    } as unknown as AirshipBridge<void>
    const rendered = render(
      <FakeProviders>
        <SurveyModal bridge={bridge} />
      </FakeProviders>
    )
    fireEvent.press(rendered.getByText('Other (Specify)'))
    fireEvent.changeText(
      rendered.getByTestId('undefined.textInput'),
      'A friend told me'
    )
    expect(resolve).not.toHaveBeenCalled()
    fireEvent.press(rendered.getByText('Submit'))

    expect(mockLogEvent.mock.calls).toEqual([
      [
        'Survey_Discover2',
        { surveyCategory2: 'None', surveyResponse2: 'Other: A friend told me' }
      ]
    ])
    expect(resolve).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })
})
