import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { makeMemoryDisklet } from 'disklet'
import type { EdgeAccount } from 'edge-core-js'
import SafariView from 'react-native-safari-view'

import { executePlugin } from '../../../plugins/gui/fiatPlugin'
import type { FiatPluginUi } from '../../../plugins/gui/fiatPluginTypes'
import type { GuiPlugin } from '../../../types/GuiPluginTypes'
import type { Dispatch } from '../../../types/reduxTypes'
import { debugLog } from '../../../util/logger'

jest.mock('../../../util/logger', () => ({
  ...jest.requireActual<object>('../../../util/logger'),
  debugLog: jest.fn()
}))

describe('executePlugin', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('opens the whole URL a provider asks for, and logs it without the query', async () => {
    const show = jest.spyOn(SafariView, 'show')
    const url = 'https://buy.moonpay.com/?apiKey=pk_live&walletAddress=bc1own'
    const openWidget = async (showUi: FiatPluginUi): Promise<void> => {
      await showUi.openExternalWebView({ url })
    }
    const guiPlugin: GuiPlugin = {
      pluginId: 'test-plugin',
      storeId: 'test-plugin',
      baseUri: '',
      displayName: 'Test plugin',
      nativePlugin: async ({ showUi }) => ({
        pluginId: 'test-plugin',
        startPlugin: async () => {
          await openWidget(showUi)
        }
      })
    }

    await executePlugin({
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      account: {} as EdgeAccount,
      defaultIsoFiat: 'iso:USD',
      deviceId: 'test-device',
      direction: 'buy',
      disklet: makeMemoryDisklet(),
      dispatch: (() => {}) as unknown as Dispatch,
      guiPlugin,
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      navigation: {} as Parameters<typeof executePlugin>[0]['navigation'],
      onLogEvent: () => {},
      regionCode: { countryCode: 'US' }
    })

    expect(show).toHaveBeenCalledWith({ url })
    expect(debugLog).toHaveBeenCalledWith(
      'fiatplugin',
      'openExternalWebView https://buy.moonpay.com/'
    )
  })
})
