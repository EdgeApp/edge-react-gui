import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import { type Disklet, makeMemoryDisklet } from 'disklet'
import type { EdgeAccount } from 'edge-core-js'
import * as React from 'react'

import {
  LOCAL_SETTINGS_FILENAME,
  resetLocalAccountSettingsCache,
  writeAccountNotifInfo,
  writeNymWarningShown
} from '../../actions/LocalSettingsActions'
import { NotificationView } from '../../components/notification/NotificationView'
import { NotificationCenterScene } from '../../components/scenes/NotificationCenterScene'
import { lstrings } from '../../locales/strings'
import { asLocalAccountSettings } from '../../types/types'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import {
  fakeEdgeAppSceneProps,
  fakeNavigation
} from '../../util/fake/fakeSceneProps'
import { flushPromises } from '../../util/fake/flushPromises'
import { openBrowserUri } from '../../util/WebUtils'

jest.mock('../../util/WebUtils', () => ({
  openBrowserUri: jest.fn(async () => {})
}))

describe('the 2FA notification', () => {
  let disklet: Disklet
  let account: EdgeAccount
  let state: FakeState

  const readSettings = async (): Promise<
    ReturnType<typeof asLocalAccountSettings>
  > =>
    asLocalAccountSettings(
      JSON.parse(await disklet.getText(LOCAL_SETTINGS_FILENAME))
    )

  beforeEach(async () => {
    jest.mocked(openBrowserUri).mockClear()
    disklet = makeMemoryDisklet()
    const fakeAccount = {
      username: 'some user',
      currencyConfig: {},
      currencyWallets: {},
      localDisklet: disklet,
      watch: () => () => {}
    }
    account = fakeAccount as unknown as EdgeAccount
    state = { core: { account: fakeAccount, enabledDetectedTokens: {} } }
    await writeAccountNotifInfo(account, 'ip2FaReminder', {
      isBannerHidden: false,
      isPriority: true
    })
  })

  afterEach(() => {
    resetLocalAccountSettingsCache(account)
  })

  it('is marked as shown when opened from the list', async () => {
    const rendered = render(
      <FakeProviders initialState={state}>
        <NotificationCenterScene
          {...fakeEdgeAppSceneProps('notificationCenter', undefined)}
        />
      </FakeProviders>
    )
    // A setting that changes after the scene opened must survive the press:
    await act(async () => {
      await writeNymWarningShown(account)
      fireEvent.press(
        rendered.getByText(lstrings.notif_ip_validation_enabled_title)
      )
      await flushPromises()
    })

    expect(openBrowserUri).toHaveBeenCalledTimes(1)
    expect(await readSettings()).toMatchObject({
      accountNotifDismissInfo: { ip2FaNotifShown: true },
      isNymWarningShown: true
    })
    rendered.unmount()
  })

  it('hides its banner when opened from the banner', async () => {
    const rendered = render(
      <FakeProviders initialState={state}>
        <NotificationView
          footerHeight={0}
          hasTabs={false}
          navigation={fakeNavigation}
        />
      </FakeProviders>
    )
    await act(async () => {
      jest.advanceTimersByTime(5000)
      await flushPromises()
    })
    await act(async () => {
      await writeNymWarningShown(account)
      fireEvent.press(
        rendered.getByText(lstrings.notif_ip_validation_enabled_title)
      )
      await flushPromises()
    })

    expect(openBrowserUri).toHaveBeenCalledTimes(1)
    expect(await readSettings()).toMatchObject({
      accountNotifDismissInfo: { ip2FaNotifShown: true },
      isNymWarningShown: true,
      notifState: { ip2FaReminder: { isBannerHidden: true, isPriority: true } }
    })
    rendered.unmount()
  })
})
