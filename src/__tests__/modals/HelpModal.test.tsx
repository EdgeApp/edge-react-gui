import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import { HelpModal } from '../../components/modals/HelpModal'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'
import { openBrowserUri } from '../../util/WebUtils'

jest.mock('../../util/WebUtils', () => ({
  openBrowserUri: jest.fn(async () => {})
}))

const { intercomChat, supportChatSite } = config

describe('HelpModal', () => {
  afterEach(() => {
    config.intercomChat = intercomChat
    config.supportChatSite = supportChatSite
    jest.mocked(openBrowserUri).mockClear()
  })

  function renderModal(): ReturnType<typeof render> {
    return render(
      <FakeProviders>
        <HelpModal bridge={fakeAirshipBridge} navigation={fakeNavigation} />
      </FakeProviders>
    )
  }

  it('should render with loading props', () => {
    const rendered = renderModal()

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('opens the in-app chat', async () => {
    const rendered = renderModal()

    await act(async () => {
      fireEvent.press(rendered.getByText(lstrings.help_live_chat))
    })
    expect(rendered.getByTestId('intercomChat')).toBeTruthy()
    expect(rendered.getByText(lstrings.help_live_chat)).toBeTruthy()
    expect(rendered.queryByText(lstrings.help_faq)).toBeNull()
    expect(openBrowserUri).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('opens the chat site without an Intercom workspace', async () => {
    config.intercomChat = undefined
    config.supportChatSite = 'https://example.com/chat'
    const rendered = renderModal()

    await act(async () => {
      fireEvent.press(rendered.getByText(lstrings.help_live_chat))
    })
    expect(openBrowserUri).toHaveBeenCalledWith('https://example.com/chat')
    expect(rendered.queryByTestId('intercomChat')).toBeNull()
    rendered.unmount()
  })

  it('hides the chat row without any chat', () => {
    config.intercomChat = undefined
    config.supportChatSite = undefined
    const rendered = renderModal()

    expect(rendered.queryByText(lstrings.help_live_chat)).toBeNull()
    rendered.unmount()
  })
})
