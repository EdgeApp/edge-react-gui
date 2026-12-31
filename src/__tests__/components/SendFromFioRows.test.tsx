import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import { TextInputModal } from '../../components/modals/TextInputModal'
import { Airship } from '../../components/services/AirshipInstance'
import { getTheme } from '../../components/services/ThemeContext'
import { SendFromFioRowsComponent } from '../../components/themed/SendFromFioRows'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

describe('SendFromFioRows', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  /** Opens the memo modal, answers it, and returns what it was given. */
  const enterMemo = async (
    answer: string | undefined
  ): Promise<{
    modal: React.ReactElement
    onMemoChange: jest.Mock
  }> => {
    const show = jest.spyOn(Airship, 'show').mockResolvedValue(answer)
    const onMemoChange = jest.fn()
    const fakeWallet: any = {
      id: 'fake',
      otherMethods: { getFioAddressNames: async () => ['tester@edge'] }
    }
    const navigation: any = fakeNavigation
    const rendered = render(
      <FakeProviders>
        <SendFromFioRowsComponent
          coreWallet={fakeWallet}
          currencyCode="BTC"
          fioAddresses={[]}
          fioWallets={[fakeWallet]}
          isSendUsingFioAddress
          memo=""
          memoError=""
          navigation={navigation}
          refreshAllFioAddresses={() => {}}
          selected="tester@edge"
          theme={getTheme()}
          onMemoChange={onMemoChange}
          onSelect={() => {}}
        />
      </FakeProviders>
    )
    await act(async () => {})
    fireEvent.press(rendered.getByText(lstrings.fio_sender_memo_placeholder))
    await act(async () => {})
    const modal = show.mock.calls[0][0](fakeAirshipBridge)
    rendered.unmount()
    return { modal: modal as React.ReactElement, onMemoChange }
  }

  it('offers dictation and correction for the memo', async () => {
    const { modal, onMemoChange } = await enterMemo(undefined)
    expect(modal.type).toBe(TextInputModal)
    expect(modal.props).toMatchObject({
      allowDictation: true,
      autoCorrect: true
    })
    expect(onMemoChange).not.toHaveBeenCalled()
  })

  it('accepts a plain memo', async () => {
    const { onMemoChange } = await enterMemo("Today's lunch")
    expect(onMemoChange).toHaveBeenCalledWith("Today's lunch", '')
  })

  // Dictation can write a curly quote, which FIO does not take:
  it('refuses a memo with a curly quote', async () => {
    const { onMemoChange } = await enterMemo('Today\u2019s lunch')
    expect(onMemoChange).toHaveBeenCalledWith(
      'Today\u2019s lunch',
      lstrings.send_fio_request_error_memo_invalid_character
    )
  })
})
