import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import { HelpModal } from '../../components/modals/HelpModal'
import { showLiveChatModal } from '../../components/modals/LiveChatModal'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'
import { openBrowserUri } from '../../util/WebUtils'

jest.mock('../../components/modals/LiveChatModal', () => ({
  showLiveChatModal: jest.fn(async () => {})
}))
jest.mock('../../util/WebUtils', () => ({
  openBrowserUri: jest.fn(async () => {})
}))

const mockShowLiveChatModal = jest.mocked(showLiveChatModal)
const mockOpenBrowserUri = jest.mocked(openBrowserUri)

/** Renders the modal with the chat settings swapped in, then restores them. */
const renderWithChatConfig = (
  chat: { appId?: string; site?: string },
  body: (rendered: ReturnType<typeof render>) => Promise<void> | void
): (() => Promise<void>) => {
  return async () => {
    const { supportChatIntercomAppId, supportChatSite } = config
    config.supportChatIntercomAppId = chat.appId
    config.supportChatSite = chat.site
    try {
      const rendered = render(
        <FakeProviders>
          <HelpModal bridge={fakeAirshipBridge} navigation={fakeNavigation} />
        </FakeProviders>
      )
      await body(rendered)
      rendered.unmount()
    } finally {
      config.supportChatIntercomAppId = supportChatIntercomAppId
      config.supportChatSite = supportChatSite
    }
  }
}

describe('HelpModal', () => {
  beforeEach(() => {
    mockShowLiveChatModal.mockClear()
    mockOpenBrowserUri.mockClear()
  })

  it('should render with loading props', () => {
    const rendered = render(
      <FakeProviders>
        <HelpModal bridge={fakeAirshipBridge} navigation={fakeNavigation} />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it(
    'opens the in-app chat when an Intercom app id is set',
    renderWithChatConfig(
      { appId: 'ourx4xix', site: 'https://chat.example/' },
      async rendered => {
        await act(async () => {
          fireEvent.press(rendered.getByText(lstrings.help_live_chat))
        })
        expect(mockShowLiveChatModal).toHaveBeenCalledWith('ourx4xix')
        expect(mockOpenBrowserUri).not.toHaveBeenCalled()
      }
    )
  )

  it(
    'opens the chat site in the browser without an app id',
    renderWithChatConfig({ site: 'https://chat.example/' }, async rendered => {
      await act(async () => {
        fireEvent.press(rendered.getByText(lstrings.help_live_chat))
      })
      expect(mockOpenBrowserUri).toHaveBeenCalledWith('https://chat.example/')
      expect(mockShowLiveChatModal).not.toHaveBeenCalled()
    })
  )

  it(
    'hides the Live Chat row when no chat is configured',
    renderWithChatConfig({}, rendered => {
      expect(rendered.queryByText(lstrings.help_live_chat)).toBeNull()
    })
  )
})
