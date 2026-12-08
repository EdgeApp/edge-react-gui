import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor
} from '@testing-library/react-native'
import type { EdgeAccount } from 'edge-core-js'
import * as React from 'react'
import { TextInput } from 'react-native'
import { check, request } from 'react-native-permissions'

import { ContactListModal } from '../../components/modals/ContactListModal'
import { lstrings } from '../../locales/strings'
import type { RootState } from '../../reducers/RootReducer'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type { Dispatch } from '../../types/reduxTypes'
import type { GuiContact } from '../../types/types'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

const PITCH_TITLE = lstrings.contacts_permission_modal_title
const GRANT_ROW = lstrings.contacts_permission_grant_access

const mockCheck = check as jest.MockedFunction<typeof check>
const mockRequest = request as jest.MockedFunction<typeof request>

/** Gives the test a view into the store that FakeProviders builds. */
const storeProbe: {
  state?: RootState
  dispatch?: Dispatch
} = {}

const StoreProbe: React.FC = () => {
  storeProbe.state = useSelector(state => state)
  storeProbe.dispatch = useDispatch()
  return null
}

const makeState = (
  contacts: 'denied' | 'granted',
  contactsPermissionShown: boolean
): FakeState => {
  const fakeAccount = {
    disklet: { getText: async () => '' },
    localDisklet: {
      getText: jest.fn(async () => '{}'),
      setText: jest.fn(async () => {})
    }
  } as unknown as EdgeAccount
  return {
    core: { account: fakeAccount },
    contacts: [],
    permissions: { contacts },
    ui: { settings: { contactsPermissionShown } }
  }
}

const renderModal = (state: FakeState): void => {
  render(
    <FakeProviders initialState={state}>
      <StoreProbe />
      <ContactListModal
        bridge={fakeAirshipBridge}
        contactType="Sender"
        contactName=""
      />
    </FakeProviders>
  )
}

const isAutoFocused = (): boolean =>
  screen.UNSAFE_getByType(TextInput).props.autoFocus === true

describe('ContactListModal', () => {
  beforeEach(() => {
    mockCheck.mockClear()
    mockRequest.mockClear()
  })

  it('asks inline without focusing the input before the user answers', () => {
    renderModal(makeState('denied', false))

    expect(screen.getByText('Enter a Sender')).toBeTruthy()
    expect(screen.getByText(PITCH_TITLE)).toBeTruthy()
    expect(screen.getByText(lstrings.string_allow)).toBeTruthy()
    expect(screen.getByText(lstrings.string_deny)).toBeTruthy()
    expect(screen.queryByText(GRANT_ROW)).toBeNull()
    expect(isAutoFocused()).toBe(false)
  })

  it('swaps the pitch for the grant row after Deny', async () => {
    renderModal(makeState('denied', false))

    fireEvent.press(screen.getByTestId('contactsPermissionDeny'))

    await waitFor(() => {
      expect(screen.getByText(GRANT_ROW)).toBeTruthy()
    })
    expect(screen.queryByText(PITCH_TITLE)).toBeNull()
    expect(storeProbe.state?.ui.settings.contactsPermissionShown).toBe(true)
  })

  it('shows the grant row and focuses the input once answered', () => {
    renderModal(makeState('denied', true))

    expect(screen.getByText(GRANT_ROW)).toBeTruthy()
    expect(screen.queryByText(PITCH_TITLE)).toBeNull()
    expect(isAutoFocused()).toBe(true)
  })

  it('shows no permission UI with access granted', () => {
    renderModal(makeState('granted', false))

    expect(screen.queryByText(PITCH_TITLE)).toBeNull()
    expect(screen.queryByText(GRANT_ROW)).toBeNull()
    expect(isAutoFocused()).toBe(true)
  })

  it('requests access when the user taps Allow', async () => {
    mockCheck.mockResolvedValueOnce('denied').mockResolvedValueOnce('granted')
    renderModal(makeState('denied', false))

    // The request awaits several mocked promises outside React, so let
    // them settle inside act:
    await act(async () => {
      fireEvent.press(screen.getByTestId('contactsPermissionAllow'))
    })

    await waitFor(() => {
      expect(storeProbe.state?.permissions.contacts).toBe('granted')
    })
    expect(mockRequest).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(PITCH_TITLE)).toBeNull()
    expect(screen.queryByText(GRANT_ROW)).toBeNull()
  })

  it('lists contacts that load after the modal opens', () => {
    renderModal(makeState('granted', true))
    const contact: GuiContact = {
      givenName: 'Timmy',
      familyName: 'Tester',
      hasThumbnail: false,
      thumbnailPath: '',
      company: null,
      displayName: null
    }

    act(() => {
      storeProbe.dispatch?.({
        type: 'CONTACTS/LOAD_CONTACTS_SUCCESS',
        data: { contacts: [contact] }
      })
    })

    expect(screen.getByText('Timmy Tester')).toBeTruthy()
  })
})
