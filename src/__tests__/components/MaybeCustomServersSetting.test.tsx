import { describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type { EdgeCurrencyConfig, JsonObject } from 'edge-core-js'
import * as React from 'react'

import { Airship } from '../../components/services/AirshipInstance'
import {
  editServerList,
  MaybeCustomServersSetting
} from '../../components/themed/MaybeCustomServersSetting'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders } from '../../util/fake/FakeProviders'

const na = 'https://na.zec.rocks:443'
const eu = 'https://eu.zec.rocks:443'

describe('editServerList', () => {
  it('keeps an edited first entry first', () => {
    expect(editServerList([na, eu], na, 'https://na.zec.rocks:9067')).toEqual([
      'https://na.zec.rocks:9067',
      eu
    ])
  })

  it('appends an added entry', () => {
    expect(editServerList([na], undefined, eu)).toEqual([na, eu])
  })

  it('appends an edit whose entry left the list while the modal was open', () => {
    expect(editServerList([eu], na, 'https://na.zec.rocks:9067')).toEqual([
      eu,
      'https://na.zec.rocks:9067'
    ])
  })

  it('collapses an added entry already in the list', () => {
    expect(editServerList([na], undefined, na)).toEqual([na])
  })

  it('collapses an edit that duplicates another entry', () => {
    expect(editServerList([na, eu], eu, na)).toEqual([na])
  })
})

describe('MaybeCustomServersSetting', () => {
  /**
   * A currency config whose `userSettings` can change underneath the
   * component, the way a sync from another device changes it.
   */
  const makeSyncingConfig = (
    customServers: string[],
    defaultServers: string[] = []
  ): {
    currencyConfig: EdgeCurrencyConfig
    sync: (servers: string[]) => void
  } => {
    const watchers = new Set<() => void>()
    let userSettings: JsonObject = { enableCustomServers: true, customServers }
    const sync = (servers: string[]): void => {
      userSettings = { enableCustomServers: true, customServers: servers }
      for (const watcher of watchers) watcher()
    }
    const currencyConfig: EdgeCurrencyConfig = {
      ...makeFakeCurrencyConfig({
        pluginId: 'zcash',
        defaultSettings: {
          enableCustomServers: false,
          customServers: defaultServers
        }
      }),
      get userSettings() {
        return userSettings
      },
      changeUserSettings: jest.fn(async (settings: JsonObject) => {
        userSettings = settings
      }),
      watch: (_name, callback) => {
        const watcher = (): void => {
          callback(userSettings as never)
        }
        watchers.add(watcher)
        return () => watchers.delete(watcher)
      }
    }
    return { currencyConfig, sync }
  }

  const editWhileSyncing = async (
    synced: string[],
    text: string
  ): Promise<JsonObject | undefined> => {
    const showModal = jest
      .spyOn(Airship, 'show')
      .mockReturnValue(new Promise(() => {}))
    const { currencyConfig, sync } = makeSyncingConfig([na])
    const rendered = render(
      <FakeProviders>
        <MaybeCustomServersSetting currencyConfig={currencyConfig} />
      </FakeProviders>
    )

    fireEvent.press(rendered.getByText(na))
    act(() => {
      sync(synced)
    })
    const [renderModal] = showModal.mock.calls[0]
    const modal = renderModal(fakeAirshipBridge) as React.ReactElement<{
      onSubmit: (text: string) => Promise<boolean>
    }>
    await act(async () => {
      await modal.props.onSubmit(text)
    })

    rendered.unmount()
    showModal.mockRestore()
    return currencyConfig.userSettings ?? undefined
  }

  it('keeps an entry synced in while the edit modal was open', async () => {
    const edited = 'https://na.zec.rocks:9067'
    expect(await editWhileSyncing([na, eu], edited)).toEqual({
      enableCustomServers: true,
      customServers: [edited, eu]
    })
  })

  it('appends an edit whose entry a sync removed while the modal was open', async () => {
    const edited = 'https://na.zec.rocks:9067'
    expect(await editWhileSyncing([eu], edited)).toEqual({
      enableCustomServers: true,
      customServers: [eu, edited]
    })
  })

  const renderSetting = (
    customServers: string[],
    defaultServers?: string[]
  ): {
    currencyConfig: EdgeCurrencyConfig
    pressDelete: (index: number) => Promise<void>
    pressToggle: () => Promise<void>
  } => {
    const { currencyConfig } = makeSyncingConfig(customServers, defaultServers)
    const rendered = render(
      <FakeProviders>
        <MaybeCustomServersSetting currencyConfig={currencyConfig} />
      </FakeProviders>
    )
    // The handlers as rendered, so calling two of them in a row acts like
    // two presses before the component renders again:
    const rows = rendered.UNSAFE_queryAllByProps({ action: 'delete' })
    const toggle = rendered.UNSAFE_getByProps({
      label: lstrings.settings_enable_custom_nodes,
      value: true
    })
    return {
      currencyConfig,
      pressDelete: async index => {
        await rows[index].props.onPress?.()
      },
      pressToggle: async () => {
        await toggle.props.onPress?.()
      }
    }
  }

  it('deletes the first entry and keeps the rest', async () => {
    const { currencyConfig, pressDelete } = renderSetting([na, eu])
    await pressDelete(0)
    expect(currencyConfig.userSettings).toEqual({
      enableCustomServers: true,
      customServers: [eu]
    })
  })

  it('deletes the last remaining entry', async () => {
    const { currencyConfig, pressDelete } = renderSetting([na])
    await pressDelete(0)
    expect(currencyConfig.userSettings).toEqual({
      enableCustomServers: true,
      customServers: []
    })
  })

  it('deletes every copy of a duplicated entry', async () => {
    const { currencyConfig, pressDelete } = renderSetting([na, eu, na])
    await pressDelete(0)
    expect(currencyConfig.userSettings).toEqual({
      enableCustomServers: true,
      customServers: [eu]
    })
  })

  it('applies both of two deletes made before a re-render', async () => {
    const { currencyConfig, pressDelete } = renderSetting([na, eu])
    await Promise.all([pressDelete(0), pressDelete(1)])
    expect(currencyConfig.userSettings).toEqual({
      enableCustomServers: true,
      customServers: []
    })
  })

  it('keeps an entry whose delete failed to save', async () => {
    const { currencyConfig, pressDelete } = renderSetting([na, eu])
    jest
      .mocked(currencyConfig.changeUserSettings)
      .mockRejectedValueOnce(new Error('save failed'))
    await expect(pressDelete(0)).rejects.toThrow('save failed')
    await pressDelete(1)
    expect(currencyConfig.userSettings).toEqual({
      enableCustomServers: true,
      customServers: [na]
    })
  })

  it('de-duplicates stored entries when toggled', async () => {
    const { currencyConfig, pressToggle } = renderSetting([na, eu, na])
    await pressToggle()
    expect(currencyConfig.userSettings).toEqual({
      enableCustomServers: false,
      customServers: [na, eu]
    })
  })

  it('falls back to the default list when toggled with no entries', async () => {
    const { currencyConfig, pressToggle } = renderSetting([], [na])
    await pressToggle()
    expect(currencyConfig.userSettings).toEqual({
      enableCustomServers: false,
      customServers: [na]
    })
  })
})
