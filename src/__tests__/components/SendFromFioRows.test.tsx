import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import { TextInputModal } from '../../components/modals/TextInputModal'
import { Airship } from '../../components/services/AirshipInstance'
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
    modal: React.ReactElement<any>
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
          navigation={navigation}
          refreshAllFioAddresses={() => {}}
          selected="tester@edge"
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
    return { modal: modal as React.ReactElement<any>, onMemoChange }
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

  // Dictation can write a curly quote, which FIO does not take:
  it.each(["Today's lunch", 'Today\u2019s lunch'])(
    'takes the memo "%s" with plain punctuation',
    async text => {
      const { modal, onMemoChange } = await enterMemo(text)
      expect(await modal.props.onSubmit(text)).toBe(true)
      expect(onMemoChange).toHaveBeenCalledWith("Today's lunch")
    }
  )

  // The memo of a request being paid can have some:
  it('makes one line of several', async () => {
    const text = 'Lunch \nDinner\n'
    const { modal, onMemoChange } = await enterMemo(text)
    expect(await modal.props.onSubmit(text)).toBe(true)
    expect(onMemoChange).toHaveBeenCalledWith('Lunch Dinner')
  })

  // The send itself does not check the memo:
  const invalid = lstrings.send_fio_request_error_memo_invalid_character
  const tooLong = lstrings.send_fio_request_error_memo_inline
  it.each([
    ['an emoji', 'Lunch \u{1F355}', invalid],
    ['more than 64 letters', 'a'.repeat(65), tooLong]
  ])('keeps a memo with %s in the modal', async (_, text, error) => {
    const { modal } = await enterMemo(undefined)
    expect(await modal.props.onSubmit(text)).toBe(error)
  })
})
