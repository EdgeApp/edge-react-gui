import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import { TextInputModal } from '../../components/modals/TextInputModal'
import { FioRequestConfirmationConnected } from '../../components/scenes/Fio/FioRequestConfirmationScene'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { getTheme } from '../../components/services/ThemeContext'
import { ModalFilledTextInput } from '../../components/themed/FilledTextInput'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

describe('FioRequestConfirmationScene', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  /** Opens the memo modal, answers it, and returns what happened. */
  const enterMemo = async (
    answer: string | undefined,
    kept = "Today's lunch"
  ): Promise<{
    errors: unknown[]
    isShown: boolean
    modal: React.ReactElement<React.ComponentProps<typeof TextInputModal>>
  }> => {
    const show = jest
      .spyOn(AirshipInstance.Airship, 'show')
      .mockResolvedValue(answer)
    const showError = jest
      .spyOn(AirshipInstance, 'showError')
      .mockImplementation(() => {})
    const fakeAny: any = {}
    const denomination = { multiplier: '1', name: 'FIO' }
    const rendered = render(
      <FakeProviders>
        <FioRequestConfirmationConnected
          {...fakeEdgeAppSceneProps('fioRequestConfirmation', {
            amounts: {
              exchangeAmount: '1',
              nativeAmount: '1',
              fiatAmount: '1',
              fieldChanged: 'crypto'
            },
            fioAddressTo: 'tester@edge',
            tokenId: null,
            walletId: 'fake'
          })}
          account={fakeAny}
          chainCode="FIO"
          connectedWalletsByFioAddress={{}}
          currencyCode="FIO"
          defaultIsoFiat="iso:USD"
          displayDenomination={denomination}
          exchangeDenomination={denomination}
          exchangeSecondaryToPrimaryRatio={1}
          fioWallets={[]}
          isConnected
          theme={getTheme()}
          wallet={fakeAny}
        />
      </FakeProviders>
    )
    fireEvent.press(rendered.getByText(lstrings.fio_confirm_request_memo))
    await act(async () => {})
    const out = {
      errors: showError.mock.calls.map(([error]) => error),
      isShown:
        answer != null &&
        rendered.queryByText(kept, { normalizer: text => text }) != null,
      modal: show.mock.calls[0][0](fakeAirshipBridge) as any
    }
    rendered.unmount()
    return out
  }

  it('offers dictation and correction for the memo', async () => {
    const { errors, modal } = await enterMemo(undefined)
    expect(modal.type).toBe(TextInputModal)
    expect(modal.props).toMatchObject({
      allowDictation: true,
      autoCorrect: true
    })
    expect(errors).toEqual([])
  })

  it('keeps the lines of a memo, unlike a sent one', async () => {
    const text = 'Lunch\nDinner'
    const { isShown, modal } = await enterMemo(text, text)
    expect(await modal.props.onSubmit?.(text)).toBe(true)
    expect(isShown).toBe(true)
  })

  // Dictation can write a curly quote, which FIO does not take:
  it.each(["Today's lunch", 'Today\u2019s lunch'])(
    'keeps the memo "%s" with plain punctuation',
    async text => {
      const { errors, isShown } = await enterMemo(text)
      expect(errors).toEqual([])
      expect(isShown).toBe(true)
    }
  )

  it.each([
    [
      'an emoji',
      'Lunch \u{1F355}',
      lstrings.send_fio_request_error_memo_invalid_character
    ],
    [
      'more than 64 letters',
      'a'.repeat(65),
      lstrings.send_fio_request_error_memo_inline
    ]
  ])('keeps a memo with %s in the modal', async (_, text, error) => {
    const { modal } = await enterMemo(undefined)
    const resolve = jest.fn()
    const bridge: any = { ...fakeAirshipBridge, resolve }
    const rendered = render(
      <FakeProviders>{React.cloneElement(modal, { bridge })}</FakeProviders>
    )
    const field = rendered.UNSAFE_getByType(ModalFilledTextInput)
    fireEvent(field, 'changeText', text)
    fireEvent.press(rendered.getByText(lstrings.string_save))
    await act(async () => {})
    expect(resolve).not.toHaveBeenCalled()
    expect(rendered.getByText(error)).toBeTruthy()
    expect(rendered.UNSAFE_getByType(ModalFilledTextInput).props.value).toBe(
      text
    )

    fireEvent(field, 'changeText', "Today's lunch")
    fireEvent.press(rendered.getByText(lstrings.string_save))
    await act(async () => {})
    expect(resolve).toHaveBeenCalledWith("Today's lunch")
    rendered.unmount()
  })
})
