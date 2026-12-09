import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'
import { Platform } from 'react-native'
import { check, openSettings, request } from 'react-native-permissions'
import { applyMiddleware, legacy_createStore as createStore } from 'redux'
import thunk from 'redux-thunk'

import { writeContactsPermissionShown } from '../../actions/LocalSettingsActions'
import {
  ContactsPermissionModal,
  requestContactsAccess,
  setContactsPermissionShown
} from '../../components/modals/ContactsPermissionModal'
import { rootReducer } from '../../reducers/RootReducer'
import type { Dispatch, RootState } from '../../types/reduxTypes'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'

jest.mock('../../actions/LocalSettingsActions', () => ({
  writeContactsPermissionShown: jest.fn(async () => ({}))
}))

const mockCheck = jest.mocked(check)
const mockRequest = jest.mocked(request)
const mockOpenSettings = jest.mocked(openSettings)
const mockWriteShown = jest.mocked(writeContactsPermissionShown)

function makeStore(): { dispatch: Dispatch; getState: () => RootState } {
  const fakeAccount: any = {}
  const store = createStore(
    rootReducer,
    { core: { account: fakeAccount } } as any,
    applyMiddleware(thunk)
  )
  return store as any
}

describe('requestContactsAccess', () => {
  afterEach(() => {
    jest.clearAllMocks()
    jest.restoreAllMocks()
  })

  it('keeps an existing grant without prompting', async () => {
    mockCheck.mockResolvedValueOnce('granted')
    const store = makeStore()

    expect(await store.dispatch(requestContactsAccess())).toBe('granted')
    expect(mockRequest).not.toHaveBeenCalled()
    expect(mockOpenSettings).not.toHaveBeenCalled()
    expect(store.getState().permissions.contacts).toBe('granted')
  })

  it('accepts limited access without prompting', async () => {
    mockCheck.mockResolvedValueOnce('limited')
    const store = makeStore()

    expect(await store.dispatch(requestContactsAccess())).toBe('limited')
    expect(mockRequest).not.toHaveBeenCalled()
  })

  it('does not prompt when the device has no contacts', async () => {
    mockCheck.mockResolvedValueOnce('unavailable')
    const store = makeStore()

    expect(await store.dispatch(requestContactsAccess())).toBe('unavailable')
    expect(mockRequest).not.toHaveBeenCalled()
    expect(mockOpenSettings).not.toHaveBeenCalled()
  })

  it('keeps the saved status when the check fails', async () => {
    const error = new Error('check failed')
    mockCheck.mockRejectedValueOnce(error)
    const store = makeStore()
    const before = store.getState().permissions.contacts

    await expect(store.dispatch(requestContactsAccess())).rejects.toBe(error)
    expect(mockRequest).not.toHaveBeenCalled()
    expect(mockOpenSettings).not.toHaveBeenCalled()
    expect(store.getState().permissions.contacts).toBe(before)
  })

  it('opens the settings when the OS no longer prompts', async () => {
    mockCheck.mockResolvedValueOnce('blocked')
    const store = makeStore()

    expect(await store.dispatch(requestContactsAccess())).toBe('blocked')
    expect(mockRequest).not.toHaveBeenCalled()
    expect(mockOpenSettings).toHaveBeenCalledTimes(1)
    expect(store.getState().permissions.contacts).toBe('blocked')
  })

  it('saves the result of the OS prompt', async () => {
    mockCheck.mockResolvedValueOnce('denied')
    mockRequest.mockResolvedValueOnce('granted')
    const store = makeStore()

    expect(await store.dispatch(requestContactsAccess())).toBe('granted')
    expect(mockOpenSettings).not.toHaveBeenCalled()
    expect(store.getState().permissions.contacts).toBe('granted')
  })

  it('does not open the settings after an iOS deny', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios')
    mockCheck.mockResolvedValueOnce('denied')
    mockRequest.mockResolvedValueOnce('blocked')
    const store = makeStore()

    expect(await store.dispatch(requestContactsAccess())).toBe('blocked')
    expect(mockOpenSettings).not.toHaveBeenCalled()
    expect(store.getState().permissions.contacts).toBe('blocked')
  })

  it('opens the settings when Android blocks the prompt', async () => {
    jest.replaceProperty(Platform, 'OS', 'android')
    mockCheck.mockResolvedValueOnce('denied')
    mockRequest.mockResolvedValueOnce('blocked')
    const store = makeStore()

    expect(await store.dispatch(requestContactsAccess())).toBe('blocked')
    expect(mockOpenSettings).toHaveBeenCalledTimes(1)
  })

  it('opens the settings when the OS prompt fails', async () => {
    mockCheck.mockResolvedValueOnce('denied')
    mockRequest.mockRejectedValueOnce(new Error('ERROR_INVALID_ACTIVITY'))
    const store = makeStore()

    expect(await store.dispatch(requestContactsAccess())).toBe('denied')
    expect(mockOpenSettings).toHaveBeenCalledTimes(1)
    expect(store.getState().permissions.contacts).toBe('denied')
  })
})

describe('setContactsPermissionShown', () => {
  it('updates redux before writing to disk', async () => {
    const store = makeStore()
    mockWriteShown.mockImplementationOnce(async () => {
      expect(store.getState().ui.settings.contactsPermissionShown).toBe(true)
      return {} as any
    })

    await store.dispatch(setContactsPermissionShown())
    expect(mockWriteShown).toHaveBeenCalledWith(
      store.getState().core.account,
      true
    )
  })
})

describe('ContactsPermissionModal', () => {
  it('explains the permission with Allow and Deny buttons', () => {
    const rendered = render(
      <FakeProviders>
        <ContactsPermissionModal bridge={fakeAirshipBridge} />
      </FakeProviders>
    )

    expect(rendered.getByText('Access to Contacts')).toBeTruthy()
    expect(rendered.getByText('Allow')).toBeTruthy()
    expect(rendered.getByText('Deny')).toBeTruthy()
    rendered.unmount()
  })
})
