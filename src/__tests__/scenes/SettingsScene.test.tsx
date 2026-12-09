import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import * as React from 'react'
import { check, openSettings, request } from 'react-native-permissions'

import * as DeviceSettingsActions from '../../actions/DeviceSettingsActions'
import { SettingsScene } from '../../components/scenes/SettingsScene'
import { Airship } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { initialState as initialSettings } from '../../reducers/scenes/SettingsReducer'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

describe('SettingsScene', () => {
  const mockState: FakeState = {
    core: {
      account: {
        rootLoginId: 'XXX',
        currencyConfig: {},
        username: 'some user',
        watch: () => () => {}
      },
      context: {
        logSettings: { defaultLogLevel: 'silent' },
        watch: () => () => {}
      }
    }
  }

  afterEach(() => {
    jest.restoreAllMocks()
    // The permission mocks are plain jest.fn's, so put back their defaults:
    jest.mocked(check).mockResolvedValue('granted')
    jest.mocked(openSettings).mockClear()
    jest.mocked(request).mockClear()
  })

  it('should render SettingsScene', () => {
    const rendered = render(
      <FakeProviders initialState={mockState}>
        <SettingsScene
          {...fakeEdgeAppSceneProps('settingsOverview', undefined)}
        />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    rendered.unmount()
  })

  it('saves the mode picked in the theme modal', async () => {
    const developerState: FakeState = {
      ...mockState,
      ui: { settings: { ...initialSettings, developerModeOn: true } }
    }
    const write = jest
      .spyOn(DeviceSettingsActions, 'writeThemeMode')
      .mockResolvedValue(undefined)
    jest.spyOn(Airship, 'show').mockResolvedValue('light' as never)

    const rendered = render(
      <FakeProviders initialState={developerState}>
        <SettingsScene
          {...fakeEdgeAppSceneProps('settingsOverview', undefined)}
        />
      </FakeProviders>
    )
    fireEvent.press(rendered.getByText(lstrings.settings_theme))
    await waitFor(() => {
      expect(write).toHaveBeenCalledWith('light')
    })
    rendered.unmount()
  })

  it('shows iOS 18 limited contacts access as on', async () => {
    jest.mocked(check).mockResolvedValue('limited')

    const rendered = render(
      <FakeProviders initialState={mockState}>
        <SettingsScene
          {...fakeEdgeAppSceneProps('settingsOverview', undefined)}
        />
      </FakeProviders>
    )
    // Let the permission check resolve and the scene re-render:
    await act(async () => {
      jest.advanceTimersByTime(100)
    })
    const label = lstrings.settings_button_contacts_access_permission
    const switchValues = rendered
      .UNSAFE_queryAllByProps({ label })
      .map(node => node.props.value)
    expect(switchValues).toContain(true)

    // With the switch on, a tap turns access off, which only the OS settings
    // can do:
    fireEvent.press(rendered.getByText(label))
    await act(async () => {
      jest.advanceTimersByTime(100)
    })
    expect(openSettings).toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
    rendered.unmount()
  })
})
