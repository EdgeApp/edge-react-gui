import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import { makeMemoryDisklet } from 'disklet'
import * as React from 'react'
import { Keyboard, TextInput } from 'react-native'
import { check, openSettings, request } from 'react-native-permissions'
import { useStore } from 'react-redux'
import type { Store } from 'redux'

import {
  LOCAL_SETTINGS_FILENAME,
  resetLocalAccountSettingsCache,
  setContactsPermissionShown
} from '../../actions/LocalSettingsActions'
import { ContactListModal } from '../../components/modals/ContactListModal'
import { showContactsPermissionModal } from '../../components/modals/ContactsPermissionModal'
import { Airship } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import type { RootState } from '../../reducers/RootReducer'
import type { Dispatch } from '../../types/reduxTypes'
import type { GuiContact } from '../../types/types'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

const TITLE = 'Enter a Recipient'

type PermissionStatus = 'granted' | 'limited' | 'denied' | 'blocked'

interface Setup {
  permission?: PermissionStatus
  shown?: boolean
}

interface Rendered {
  rendered: ReturnType<typeof render>
  disklet: ReturnType<typeof makeMemoryDisklet>
  getState: () => RootState
  dispatch: Dispatch
}

const makeState = (
  setup: Setup,
  disklet: ReturnType<typeof makeMemoryDisklet>
): FakeState => {
  const { permission = 'denied', shown = false } = setup
  return {
    core: { account: { localDisklet: disklet } as any },
    permissions: { contacts: permission },
    ui: { settings: { contactsPermissionShown: shown } }
  }
}

/** Renders the children inside a fake store, and returns that store. */
const renderWithStore = (
  initialState: FakeState,
  children?: React.ReactNode
): {
  rendered: ReturnType<typeof render>
  getState: () => RootState
  dispatch: Dispatch
} => {
  let store: Store<RootState> | undefined
  const StoreProbe: React.FC = () => {
    store = useStore<RootState>()
    return null
  }

  const rendered = render(
    <FakeProviders initialState={initialState}>
      <StoreProbe />
      {children}
    </FakeProviders>
  )
  if (store == null) throw new Error('Expected the store probe to render')
  const found = store
  return {
    rendered,
    getState: () => found.getState(),
    dispatch: found.dispatch as Dispatch
  }
}

const renderModal = (setup: Setup = {}): Rendered => {
  const disklet = makeMemoryDisklet()
  const modal = (
    <ContactListModal
      bridge={fakeAirshipBridge}
      contactType="Recipient"
      contactName=""
    />
  )
  return { disklet, ...renderWithStore(makeState(setup, disklet), modal) }
}

const getAutoFocus = (rendered: ReturnType<typeof render>): unknown =>
  rendered.getByTestId(`${TITLE}.textInput`).props.autoFocus

const getFocusMock = (rendered: ReturnType<typeof render>): jest.Mock =>
  rendered.UNSAFE_getByType(TextInput).instance.focus

const readSavedShown = async (
  disklet: ReturnType<typeof makeMemoryDisklet>
): Promise<unknown> => {
  const text = await disklet.getText(LOCAL_SETTINGS_FILENAME)
  return JSON.parse(text).contactsPermissionShown
}

const makeContact = (givenName: string): GuiContact => ({
  givenName,
  familyName: null,
  hasThumbnail: false,
  thumbnailPath: '',
  company: null,
  displayName: null
})

describe('ContactListModal', () => {
  afterEach(() => {
    resetLocalAccountSettingsCache()
    jest.restoreAllMocks()
    jest.mocked(check).mockClear().mockResolvedValue('granted')
    jest.mocked(request).mockClear().mockResolvedValue('granted')
    jest.mocked(openSettings).mockClear()
  })

  it('shows the full contacts ask without the keyboard before an answer', () => {
    const { rendered } = renderModal()

    rendered.getByText(TITLE)
    rendered.getByText(lstrings.contacts_permission_modal_title)
    rendered.getByText(lstrings.string_allow)
    rendered.getByText(lstrings.string_deny)
    expect(
      rendered.queryByText(lstrings.contacts_permission_grant_access)
    ).toBeNull()
    expect(getAutoFocus(rendered)).toBe(false)
    rendered.unmount()
  })

  it('shows only the grant access row after an answer', () => {
    const { rendered } = renderModal({ shown: true })

    rendered.getByText(lstrings.contacts_permission_grant_access)
    expect(
      rendered.queryByText(lstrings.contacts_permission_modal_title)
    ).toBeNull()
    expect(rendered.queryByText(lstrings.string_allow)).toBeNull()
    expect(getAutoFocus(rendered)).toBe(true)
    rendered.unmount()
  })

  it('shows no contacts ask once the app has access', () => {
    const { rendered } = renderModal({ permission: 'granted' })

    expect(
      rendered.queryByText(lstrings.contacts_permission_modal_title)
    ).toBeNull()
    expect(
      rendered.queryByText(lstrings.contacts_permission_grant_access)
    ).toBeNull()
    expect(getAutoFocus(rendered)).toBe(true)
    rendered.unmount()
  })

  it('remembers a deny and focuses the text field', async () => {
    const { rendered, disklet, getState } = renderModal()
    const focus = getFocusMock(rendered)
    focus.mockClear()

    fireEvent.press(rendered.getByText(lstrings.string_deny))
    await act(async () => {})

    expect(focus).toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
    expect(getState().ui.settings.contactsPermissionShown).toBe(true)
    expect(await readSavedShown(disklet)).toBe(true)
    rendered.getByText(lstrings.contacts_permission_grant_access)
    rendered.unmount()
  })

  it('hides the ask once access is allowed', async () => {
    const { rendered, disklet, getState } = renderModal()
    const focus = getFocusMock(rendered)
    focus.mockClear()

    fireEvent.press(rendered.getByText(lstrings.string_allow))
    await act(async () => {})

    expect(getState().permissions.contacts).toBe('granted')
    expect(getState().ui.settings.contactsPermissionShown).toBe(true)
    expect(await readSavedShown(disklet)).toBe(true)
    expect(focus).not.toHaveBeenCalled()
    expect(
      rendered.queryByText(lstrings.contacts_permission_modal_title)
    ).toBeNull()
    expect(
      rendered.queryByText(lstrings.contacts_permission_grant_access)
    ).toBeNull()
    rendered.unmount()
  })

  it('shows the grant access row when the system blocks access', async () => {
    const { rendered, getState } = renderModal()
    const focus = getFocusMock(rendered)
    focus.mockClear()
    jest.mocked(check).mockResolvedValue('blocked')
    jest.mocked(request).mockResolvedValue('blocked')

    fireEvent.press(rendered.getByText(lstrings.string_allow))
    await act(async () => {})

    expect(openSettings).toHaveBeenCalled()
    expect(getState().permissions.contacts).toBe('blocked')
    expect(getState().ui.settings.contactsPermissionShown).toBe(true)
    expect(focus).toHaveBeenCalled()
    rendered.getByText(lstrings.contacts_permission_grant_access)
    rendered.unmount()
  })

  it('opens the full modal from the grant access row', async () => {
    const showModal = jest.spyOn(Airship, 'show').mockResolvedValue('deny')
    const dismiss = jest.spyOn(Keyboard, 'dismiss')
    const { rendered } = renderModal({ shown: true })
    const focus = getFocusMock(rendered)
    focus.mockClear()

    fireEvent.press(
      rendered.getByText(lstrings.contacts_permission_grant_access)
    )
    await act(async () => {})

    expect(dismiss).toHaveBeenCalled()
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(request).not.toHaveBeenCalled()
    expect(focus).toHaveBeenCalled()
    rendered.unmount()
  })

  it('lists contacts that load after the modal opens', () => {
    const { rendered, dispatch } = renderModal({ permission: 'granted' })
    expect(rendered.queryByText('Alice')).toBeNull()

    act(() => {
      dispatch({
        type: 'CONTACTS/LOAD_CONTACTS_SUCCESS',
        data: { contacts: [makeContact('Alice')] }
      })
    })

    rendered.getByText('Alice')
    rendered.unmount()
  })
})

describe('setContactsPermissionShown', () => {
  afterEach(() => {
    resetLocalAccountSettingsCache()
  })

  it('updates redux and saves the flag to disk', async () => {
    const disklet = makeMemoryDisklet()
    const { rendered, getState, dispatch } = renderWithStore(
      makeState({}, disklet)
    )

    await dispatch(setContactsPermissionShown(true))

    expect(getState().ui.settings.contactsPermissionShown).toBe(true)
    expect(await readSavedShown(disklet)).toBe(true)
    rendered.unmount()
  })
})

describe('showContactsPermissionModal', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    jest.mocked(check).mockClear()
    jest.mocked(request).mockClear()
  })

  const makeStore = (): ReturnType<typeof renderWithStore> =>
    renderWithStore(makeState({}, makeMemoryDisklet()))

  it('requests access and stores the result on allow', async () => {
    jest.spyOn(Airship, 'show').mockResolvedValue('allow')
    const { rendered, getState, dispatch } = makeStore()

    expect(await dispatch(showContactsPermissionModal())).toBe(true)
    expect(getState().permissions.contacts).toBe('granted')
    rendered.unmount()
  })

  it('requests nothing on deny', async () => {
    jest.spyOn(Airship, 'show').mockResolvedValue('deny')
    const { rendered, getState, dispatch } = makeStore()

    expect(await dispatch(showContactsPermissionModal())).toBe(false)
    expect(request).not.toHaveBeenCalled()
    expect(check).not.toHaveBeenCalled()
    expect(getState().permissions.contacts).toBe('denied')
    rendered.unmount()
  })

  it('shows one modal at a time, and again after it closes', async () => {
    let resolveModal: (result: 'deny') => void = () => undefined
    const showModal = jest.spyOn(Airship, 'show').mockImplementation(
      async () =>
        await new Promise(resolve => {
          resolveModal = resolve
        })
    )
    const { rendered, dispatch } = makeStore()

    const first = dispatch(showContactsPermissionModal())
    expect(await dispatch(showContactsPermissionModal())).toBeUndefined()
    expect(showModal).toHaveBeenCalledTimes(1)

    resolveModal('deny')
    expect(await first).toBe(false)

    showModal.mockResolvedValue('deny')
    expect(await dispatch(showContactsPermissionModal())).toBe(false)
    expect(showModal).toHaveBeenCalledTimes(2)
    rendered.unmount()
  })
})
