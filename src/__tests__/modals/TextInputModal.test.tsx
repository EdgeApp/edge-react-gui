import { describe, expect, it } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'

import { TextInputModal } from '../../components/modals/TextInputModal'
import {
  ModalFilledTextInput,
  type ModalFilledTextInputProps
} from '../../components/themed/FilledTextInput'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

describe('TextInputModal', () => {
  const fakeAccount: any = { disklet: { getText: async () => '' } }
  const fakeState: FakeState = {
    core: {
      account: fakeAccount
    }
  }

  it('should render with a blank input field', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <TextInputModal
          bridge={fakeAirshipBridge}
          title="title"
          message="message"
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('should render with a populated input field', () => {
    const rendered = render(
      <FakeProviders initialState={fakeState}>
        <TextInputModal
          bridge={fakeAirshipBridge}
          title="title"
          message="message"
          initialValue="initialValue"
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('allows dictation only when asked to, and hands the keyboard type on', () => {
    const fieldProps = (
      props: Partial<React.ComponentProps<typeof TextInputModal>>
    ): Partial<ModalFilledTextInputProps> => {
      const rendered = render(
        <FakeProviders initialState={fakeState}>
          <TextInputModal bridge={fakeAirshipBridge} {...props} />
        </FakeProviders>
      )
      const out = rendered.UNSAFE_getByType(ModalFilledTextInput).props
      rendered.unmount()
      return out
    }
    expect(fieldProps({}).allowDictation).toBeUndefined()
    expect(fieldProps({ allowDictation: true }).allowDictation).toBe(true)
    expect(fieldProps({ keyboardType: 'visible-password' }).keyboardType).toBe(
      'visible-password'
    )
  })
})
