import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import * as React from 'react'
// @ts-expect-error The mock has no types
import MockNativeMethods from 'react-native/jest/MockNativeMethods'
import {
  check,
  openSettings,
  type PermissionStatus,
  request
} from 'react-native-permissions'
import { Provider } from 'react-redux'
import { applyMiddleware, legacy_createStore as createStore } from 'redux'
import thunk from 'redux-thunk'

import { writeContactsPermissionShown } from '../../actions/LocalSettingsActions'
import { ContactListModal } from '../../components/modals/ContactListModal'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { Airship } from '../../components/services/AirshipInstance'
import { rootReducer } from '../../reducers/RootReducer'
import type { Store } from '../../types/reduxTypes'
import type { GuiContact } from '../../types/types'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'

jest.mock('../../actions/LocalSettingsActions', () => ({
  writeContactsPermissionShown: jest.fn(async () => ({}))
}))

const mockCheck = jest.mocked(check)
const mockRequest = jest.mocked(request)
const mockOpenSettings = jest.mocked(openSettings)
const mockWriteShown = jest.mocked(writeContactsPermissionShown)

const alice: GuiContact = {
  givenName: 'Alice',
  familyName: 'Smith',
  hasThumbnail: false,
  thumbnailPath: '',
  company: null,
  displayName: null
}

function makeStore(
  contacts: PermissionStatus,
  contactsPermissionShown: boolean
): Store {
  const fakeAccount: any = {}
  const store = createStore(
    rootReducer,
    {
      core: { account: fakeAccount },
      contacts: contacts === 'denied' ? [] : [alice],
      permissions: { camera: 'denied', contacts, location: 'denied' },
      ui: { settings: { contactsPermissionShown } }
    } as any,
    applyMiddleware(thunk)
  )
  return store as any
}

function renderModal(store: Store): ReturnType<typeof render> {
  return render(
    <FakeProviders>
      <Provider store={store}>
        <ContactListModal
          bridge={fakeAirshipBridge}
          contactType="Sender"
          contactName=""
        />
      </Provider>
    </FakeProviders>
  )
}

describe('ContactListModal', () => {
  afterEach(() => {
    jest.clearAllMocks()
    jest.restoreAllMocks()
    mockCheck.mockImplementation(async () => 'granted')
    mockOpenSettings.mockImplementation(async () => {})
  })

  it('shows only contacts once access is granted', () => {
    const rendered = renderModal(makeStore('granted', false))

    expect(rendered.getByText('Enter a Sender')).toBeTruthy()
    expect(rendered.getByText('Alice Smith')).toBeTruthy()
    expect(rendered.queryByText('Access to Contacts')).toBeNull()
    expect(rendered.queryByText('Grant Contacts Access')).toBeNull()
    rendered.unmount()
  })

  it.each<PermissionStatus>(['limited', 'unavailable'])(
    'shows no permission prompt when access is %s',
    status => {
      const rendered = renderModal(makeStore(status, false))

      expect(rendered.queryByText('Access to Contacts')).toBeNull()
      expect(rendered.queryByText('Grant Contacts Access')).toBeNull()
      expect(
        rendered.getByTestId('Enter a Sender.textInput').props.autoFocus
      ).toBe(true)
      rendered.unmount()
    }
  )

  it('explains the permission until the user answers it', () => {
    const rendered = renderModal(makeStore('denied', false))

    expect(rendered.getByText('Access to Contacts')).toBeTruthy()
    expect(rendered.getByText('Allow')).toBeTruthy()
    expect(rendered.getByText('Deny')).toBeTruthy()
    expect(
      rendered.getByTestId('Enter a Sender.textInput').props.autoFocus
    ).toBe(false)
    rendered.unmount()
  })

  it('switches to the compact row after Deny', async () => {
    const store = makeStore('denied', false)
    const rendered = renderModal(store)

    await act(async () => {
      fireEvent.press(rendered.getByText('Deny'))
    })

    await waitFor(() => {
      expect(rendered.getByText('Grant Contacts Access')).toBeTruthy()
    })
    expect(rendered.queryByText('Access to Contacts')).toBeNull()
    expect(store.getState().ui.settings.contactsPermissionShown).toBe(true)
    expect(mockRequest).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('focuses the field after Deny', async () => {
    const focus = jest.mocked(MockNativeMethods.focus)
    const rendered = renderModal(makeStore('denied', false))
    focus.mockClear()

    await act(async () => {
      fireEvent.press(rendered.getByText('Deny'))
    })

    expect(focus).toHaveBeenCalled()
    rendered.unmount()
  })

  it('shows contacts that load after Allow', async () => {
    mockCheck.mockResolvedValueOnce('denied')
    mockRequest.mockResolvedValueOnce('granted')
    const store = makeStore('denied', false)
    const rendered = renderModal(store)

    await act(async () => {
      fireEvent.press(rendered.getByText('Allow'))
    })

    await waitFor(() => {
      expect(rendered.queryByText('Access to Contacts')).toBeNull()
    })
    expect(rendered.queryByText('Grant Contacts Access')).toBeNull()
    expect(store.getState().permissions.contacts).toBe('granted')

    act(() => {
      store.dispatch({
        type: 'CONTACTS/LOAD_CONTACTS_SUCCESS',
        data: { contacts: [alice] }
      })
    })
    expect(rendered.getByText('Alice Smith')).toBeTruthy()
    rendered.unmount()
  })

  it('autofocuses the field once the user has answered', () => {
    const rendered = renderModal(makeStore('denied', true))

    expect(rendered.getByText('Grant Contacts Access')).toBeTruthy()
    expect(rendered.queryByText('Access to Contacts')).toBeNull()
    expect(
      rendered.getByTestId('Enter a Sender.textInput').props.autoFocus
    ).toBe(true)
    rendered.unmount()
  })

  it('opens the full modal from the compact row', async () => {
    const show = jest
      .spyOn(Airship, 'show')
      .mockImplementation(async (render: any) => {
        render(fakeAirshipBridge)
        return 'allow'
      })
    mockCheck.mockResolvedValueOnce('denied')
    mockRequest.mockResolvedValueOnce('granted')
    const store = makeStore('denied', true)
    const rendered = renderModal(store)

    await act(async () => {
      fireEvent.press(rendered.getByText('Grant Contacts Access'))
    })

    await waitFor(() => {
      expect(store.getState().permissions.contacts).toBe('granted')
    })
    expect(show).toHaveBeenCalledTimes(1)
    expect(rendered.queryByText('Grant Contacts Access')).toBeNull()
    rendered.unmount()
  })

  it('keeps the compact row when the full modal is denied', async () => {
    jest.spyOn(Airship, 'show').mockImplementation(async () => 'deny')
    const focus = jest.mocked(MockNativeMethods.focus)
    const store = makeStore('denied', true)
    const rendered = renderModal(store)
    focus.mockClear()

    await act(async () => {
      fireEvent.press(rendered.getByText('Grant Contacts Access'))
    })

    expect(focus).toHaveBeenCalled()
    expect(mockRequest).not.toHaveBeenCalled()
    expect(rendered.getByText('Grant Contacts Access')).toBeTruthy()
    rendered.unmount()
  })

  it('filters contacts by the typed name', () => {
    const bob: GuiContact = { ...alice, givenName: 'Bob', familyName: null }
    const store = makeStore('granted', false)
    store.dispatch({
      type: 'CONTACTS/LOAD_CONTACTS_SUCCESS',
      data: {
        contacts: [
          alice,
          bob,
          { ...alice, givenName: null, familyName: null, company: 'Acme' }
        ]
      }
    })
    const rendered = renderModal(store)

    fireEvent.changeText(
      rendered.getByTestId('Enter a Sender.textInput'),
      'smi'
    )
    expect(rendered.getByText('Alice Smith')).toBeTruthy()
    expect(rendered.queryByText('Bob')).toBeNull()
    expect(rendered.queryByText('Acme')).toBeNull()
    rendered.unmount()
  })

  it('reports a failed save of the answer', async () => {
    const error = new Error('disk full')
    const showError = jest
      .spyOn(AirshipInstance, 'showError')
      .mockImplementation(() => undefined)
    mockWriteShown.mockRejectedValueOnce(error)
    const store = makeStore('denied', false)
    const rendered = renderModal(store)

    await act(async () => {
      fireEvent.press(rendered.getByText('Deny'))
    })

    expect(showError).toHaveBeenCalledWith(error)
    expect(rendered.getByText('Grant Contacts Access')).toBeTruthy()
    rendered.unmount()
  })

  it('reports a failure to open the settings', async () => {
    const error = new Error('no settings')
    const showError = jest
      .spyOn(AirshipInstance, 'showError')
      .mockImplementation(() => undefined)
    jest.spyOn(Airship, 'show').mockImplementation(async () => 'allow')
    mockCheck.mockResolvedValue('blocked')
    mockOpenSettings.mockRejectedValue(error)
    const rendered = renderModal(makeStore('denied', true))

    await act(async () => {
      fireEvent.press(rendered.getByText('Grant Contacts Access'))
    })

    expect(showError).toHaveBeenCalledWith(error)
    rendered.unmount()
  })

  it('reports a failure from Allow and still collapses the card', async () => {
    const error = new Error('no settings')
    const showError = jest
      .spyOn(AirshipInstance, 'showError')
      .mockImplementation(() => undefined)
    mockCheck.mockResolvedValue('blocked')
    mockOpenSettings.mockRejectedValue(error)
    const rendered = renderModal(makeStore('denied', false))

    await act(async () => {
      fireEvent.press(rendered.getByText('Allow'))
    })

    expect(showError).toHaveBeenCalledWith(error)
    expect(rendered.getByText('Grant Contacts Access')).toBeTruthy()
    rendered.unmount()
  })
})
