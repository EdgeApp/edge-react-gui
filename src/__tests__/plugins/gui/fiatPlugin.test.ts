import { describe, expect, it, jest } from '@jest/globals'
import { Linking } from 'react-native'

import { showError } from '../../../components/services/AirshipInstance'
import {
  clearFiatProviderDeeplink,
  executePlugin,
  fiatProviderDeeplinkHandler
} from '../../../plugins/gui/fiatPlugin'
import type {
  FiatPluginFactoryArgs,
  FiatPluginUi
} from '../../../plugins/gui/fiatPluginTypes'
import type { FiatProviderLink } from '../../../types/DeepLinkTypes'

jest.mock('../../../components/services/AirshipInstance', () => ({
  ...jest.requireActual<object>('../../../components/services/AirshipInstance'),
  showError: jest.fn()
}))
jest.mock('react-native-safari-view', () => ({ dismiss: jest.fn() }))

const link: FiatProviderLink = {
  type: 'fiatProvider',
  path: '',
  direction: 'buy',
  providerId: 'banxa',
  query: {},
  uri: 'https://deep.edge.app/fiatprovider/buy/banxa'
}

describe('clearFiatProviderDeeplink', () => {
  it('forgets the checkout that waits for its link', async () => {
    const openUrl = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
    const deeplinkHandler = jest.fn(async () => {})
    // The link only has a handler while the plugin runs:
    const startPlugin = async (showUi: FiatPluginUi): Promise<void> => {
      await showUi.openExternalWebView({
        url: 'https://banxa.test/portal',
        providerId: 'banxa',
        redirectExternal: true,
        deeplinkHandler
      })
      fiatProviderDeeplinkHandler(link)
      expect(deeplinkHandler).toHaveBeenCalledTimes(1)
      expect(showError).not.toHaveBeenCalled()

      clearFiatProviderDeeplink()
      fiatProviderDeeplinkHandler(link)
      expect(deeplinkHandler).toHaveBeenCalledTimes(1)
      expect(showError).toHaveBeenCalledWith(
        'No buy/sell interface currently open to handle fiatProvider deeplink'
      )
    }
    const params = {
      direction: 'buy',
      guiPlugin: {
        pluginId: 'test',
        nativePlugin: async ({ showUi }: FiatPluginFactoryArgs) => ({
          startPlugin: async () => {
            await startPlugin(showUi)
          }
        })
      }
    }
    await executePlugin(
      params as unknown as Parameters<typeof executePlugin>[0]
    )
    expect(openUrl).toHaveBeenCalledTimes(1)
    openUrl.mockRestore()
  })
})
