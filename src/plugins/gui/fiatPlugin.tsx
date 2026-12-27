import Clipboard from '@react-native-clipboard/clipboard'
import type { Disklet } from 'disklet'
import type { EdgeAccount, EdgeTransaction } from 'edge-core-js'
import type { PluginPromotion } from 'edge-info-server'
import * as React from 'react'
import { Linking, Platform } from 'react-native'
import { CustomTabs } from 'react-native-custom-tabs'
import SafariView from 'react-native-safari-view'

import type {
  DisablePluginMap,
  NestedDisableMap
} from '../../actions/ExchangeInfoActions'
import {
  launchPaymentProto,
  type LaunchPaymentProtoParams
} from '../../actions/PaymentProtoActions'
import { updateFiatPurchaseCount } from '../../actions/RequestReviewActions'
import { addressWarnings } from '../../actions/ScanActions'
import { ButtonsModal } from '../../components/modals/ButtonsModal'
import { RadioListModal } from '../../components/modals/RadioListModal'
import {
  WalletListModal,
  type WalletListResult
} from '../../components/modals/WalletListModal'
import type { SendScene2Params } from '../../components/scenes/SendScene2'
import {
  Airship,
  showError,
  showToast,
  showToastSpinner
} from '../../components/services/AirshipInstance'
import { requestPermissionOnSettings } from '../../components/services/PermissionsManager'
import { CONFIG } from '../../config'
import type { FiatPluginEnterAmountParams } from '../../plugins/gui/scenes/FiatPluginEnterAmountScene'
import type { FiatProviderLink } from '../../types/DeepLinkTypes'
import type { HomeAddress, SepaInfo } from '../../types/FormTypes'
import type { GuiPlugin } from '../../types/GuiPluginTypes'
import type { Dispatch } from '../../types/reduxTypes'
import type {
  BuySellTabSceneProps,
  NavigationBase
} from '../../types/routerTypes'
import {
  getHistoricalCryptoRate,
  getHistoricalFiatRate
} from '../../util/exchangeRates'
import { redactUrl } from '../../util/redactUrl'
import { getNavigationAbsolutePath } from '../../util/routerUtils'
import type {
  BuyConversionValues,
  OnLogEvent,
  SellConversionValues,
  TrackingEventName
} from '../../util/tracking'
import { datelog } from '../../util/utils'
import type {
  FiatDirection,
  FiatPaymentType,
  FiatPluginListModalParams,
  FiatPluginPermissions,
  FiatPluginRegionCode,
  FiatPluginStartParams,
  FiatPluginUi,
  FiatPluginUtils,
  FiatPluginWalletPickerResult,
  LinkHandler,
  SaveTxActionParams,
  SaveTxMetadataParams
} from './fiatPluginTypes'

export const SendErrorNoTransaction = 'SendErrorNoTransaction'
export const SendErrorBackPressed = 'SendErrorBackPressed'

const deeplinkListeners: {
  listener: {
    direction: FiatDirection
    providerId: string
    deeplinkHandler: LinkHandler
  } | null
} = { listener: null }

/** Forgets the open checkout, because it belongs to a login. */
export const clearFiatProviderDeeplink = (): void => {
  deeplinkListeners.listener = null
}

export const fiatProviderDeeplinkHandler = (link: FiatProviderLink): void => {
  if (deeplinkListeners.listener == null) {
    showError(
      `No buy/sell interface currently open to handle fiatProvider deeplink`
    )
    return
  }
  const { direction, providerId, deeplinkHandler } = deeplinkListeners.listener
  if (link.providerId !== providerId) {
    showError(
      `Deeplink providerId ${link.providerId} does not match expected providerId ${providerId}`
    )
    return
  }

  if (link.direction !== direction) {
    showError(
      `Deeplink direction ${link.direction} does not match expected direction ${direction}`
    )
    return
  }

  // Close the SafariView if it's open. Otherwise we can't see the Edge app interface
  if (Platform.OS === 'ios') {
    SafariView.dismiss()
  }
  const p = deeplinkHandler(link)
  p?.catch((error: unknown) => {
    showError(error)
  })
}

export const executePlugin = async (params: {
  account: EdgeAccount
  disklet: Disklet
  defaultIsoFiat: string
  deviceId: string
  direction: 'buy' | 'sell'
  disablePlugins?: NestedDisableMap
  forcedWalletResult?: WalletListResult
  guiPlugin: GuiPlugin
  longPress?: boolean
  navigation: NavigationBase
  paymentType?: FiatPaymentType
  pluginPromotions?: PluginPromotion[]
  providerId?: string
  regionCode: FiatPluginRegionCode
  onLogEvent: OnLogEvent
  dispatch: Dispatch
}): Promise<void> => {
  const {
    disablePlugins = {},
    account,
    defaultIsoFiat,
    deviceId,
    direction,
    disklet,
    forcedWalletResult,
    guiPlugin,
    longPress = false,
    navigation,
    paymentType,
    pluginPromotions,
    providerId,
    regionCode,
    onLogEvent,
    dispatch
  } = params
  const { defaultFiatAmount, forceFiatCurrencyCode, pluginId } = guiPlugin
  const isBuy = direction === 'buy'

  const tabSceneKey = isBuy ? 'buyTab' : 'sellTab'

  function maybeNavigateToCorrectTabScene(): void {
    const navPath = getNavigationAbsolutePath(navigation)
    if (!navPath.includes(`/edgeTabs/${tabSceneKey}`)) {
      // Navigate to the correct tab first
      navigation.navigate(tabSceneKey)

      // Then navigate to the correct list scene based on direction
      if (isBuy) {
        const buyNavigation =
          navigation as BuySellTabSceneProps<'pluginListBuy'>['navigation']
        buyNavigation.navigate('pluginListBuy', {})
      } else {
        const sellNavigation =
          navigation as BuySellTabSceneProps<'pluginListSell'>['navigation']
        sellNavigation.navigate('pluginListSell', {})
      }
    }
  }

  const showUi: FiatPluginUi = {
    addressWarnings,
    buttonModal: async params => {
      return await Airship.show(bridge => (
        <ButtonsModal bridge={bridge} {...params} />
      ))
    },
    confirmation: async params => {
      await new Promise<void>(resolve => {
        maybeNavigateToCorrectTabScene()
        navigation.navigate('guiPluginConfirmation', {
          title: params.title,
          message: params.message,
          onClose: () => {
            resolve()
          }
        })
      })
    },
    showToastSpinner,
    openWebView: async (params): Promise<void> => {
      maybeNavigateToCorrectTabScene()
      // Ensure onClose is provided per route type. For legacy callers, default to noop.
      navigation.navigate('guiPluginWebView', {
        ...params,
        onClose:
          params.onClose ??
          (() => {
            // TODO: Audit close handling for non-ramp plugin callers
          })
      })
    },

    openExternalWebView: async (params): Promise<void> => {
      const { deeplinkHandler, providerId, redirectExternal, url } = params
      if (CONFIG.DEBUG_VERBOSE_LOGGING) {
        datelog(`**** openExternalWebView ${redactUrl(url)}`)
      }
      if (deeplinkHandler != null) {
        if (providerId == null)
          throw new Error('providerId is required for deeplinkHandler')
        deeplinkListeners.listener = { direction, providerId, deeplinkHandler }
      }
      if (redirectExternal === true) {
        await Linking.openURL(url)
        return
      }
      if (Platform.OS === 'ios') await SafariView.show({ url })
      else await CustomTabs.openURL(params.url)
    },
    walletPicker: async (
      params
    ): Promise<FiatPluginWalletPickerResult | undefined> => {
      const { headerTitle, allowedAssets, showCreateWallet } = params

      const result =
        forcedWalletResult ??
        (await Airship.show<WalletListResult>(bridge => (
          <WalletListModal
            bridge={bridge}
            navigation={navigation}
            headerTitle={headerTitle}
            allowedAssets={allowedAssets}
            showCreateWallet={showCreateWallet}
          />
        )))

      if (result?.type === 'wallet') return result
    },
    showError: async (e: unknown): Promise<void> => {
      showError(e)
    },
    listModal: async (
      params: FiatPluginListModalParams
    ): Promise<string | undefined> => {
      const result = await Airship.show<string | undefined>(bridge => (
        <RadioListModal
          bridge={bridge}
          title={params.title}
          selected={params.selected}
          items={params.items}
        />
      ))
      return result
    },
    enterAmount(params: FiatPluginEnterAmountParams) {
      maybeNavigateToCorrectTabScene()
      navigation.navigate('guiPluginEnterAmount', params)
    },
    async emailForm(params) {
      return await new Promise((resolve, reject) => {
        maybeNavigateToCorrectTabScene()
        navigation.navigate('guiPluginContactForm', {
          message: params.message,
          onSubmit: async (
            email: string,
            firstName: string,
            lastName: string
          ) => {
            resolve({ email, firstName, lastName })
          },
          onClose: () => {
            resolve(undefined)
          }
        })
      })
    },
    addressForm: async params => {
      const { countryCode, headerTitle, headerIconUri, onSubmit } = params
      return await new Promise((resolve, reject) => {
        maybeNavigateToCorrectTabScene()
        navigation.navigate('guiPluginAddressForm', {
          countryCode,
          headerTitle,
          headerIconUri,
          onSubmit: async (homeAddress: HomeAddress) => {
            if (onSubmit != null) await onSubmit(homeAddress)
            resolve(homeAddress)
          },
          onClose: () => {
            resolve(undefined)
          }
        })
      })
    },
    requestPermission: async (
      permissions: FiatPluginPermissions,
      displayName: string,
      mandatory: boolean = true
    ) => {
      for (const permission of permissions) {
        const deniedPermission = await requestPermissionOnSettings(
          disklet,
          permission,
          displayName,
          mandatory
        )
        if (deniedPermission) {
          return false
        }
      }
      return true
    },
    async rewardsCardDashboard(params) {
      maybeNavigateToCorrectTabScene()
      navigation.navigate('rewardsCardDashboard', params)
    },
    async rewardsCardWelcome(params) {
      maybeNavigateToCorrectTabScene()
      navigation.navigate('rewardsCardWelcome', params)
    },
    sepaForm: async params => {
      const { headerTitle, headerIconUri, doneLabel, onDone } = params
      return await new Promise((resolve, reject) => {
        maybeNavigateToCorrectTabScene()
        navigation.navigate('guiPluginSepaForm', {
          headerTitle,
          headerIconUri,
          doneLabel,
          onDone: async (sepaInfo: SepaInfo) => {
            if (onDone != null) await onDone(sepaInfo)
            resolve(sepaInfo)
          },
          onClose: () => {
            resolve(undefined)
          }
        })
      })
    },
    sepaTransferInfo: async params => {
      await new Promise<void>((resolve, reject) => {
        const {
          headerTitle,
          headerIconUri,
          promptMessage,
          transferInfo,
          onDone
        } = params
        maybeNavigateToCorrectTabScene()
        navigation.navigate('guiPluginInfoDisplay', {
          headerTitle,
          promptMessage,
          transferInfo,
          headerIconUri,
          onDone: async () => {
            if (onDone != null) await onDone()
            resolve()
          }
        })
      })
    },
    saveTxMetadata: async ({
      txid,
      walletId,
      tokenId,
      metadata
    }: SaveTxMetadataParams) => {
      const wallet = account.currencyWallets[walletId]
      if (wallet == null) throw new Error(`Unknown walletId:${walletId}`)

      if (metadata != null) {
        await wallet.saveTxMetadata({ txid, tokenId, metadata })
      }
    },
    saveTxAction: async ({
      txid,
      walletId,
      tokenId,
      assetAction,
      savedAction
    }: SaveTxActionParams) => {
      const wallet = account.currencyWallets[walletId]
      if (wallet == null) throw new Error(`Unknown walletId:${walletId}`)
      await wallet.saveTxAction({ txid, tokenId, assetAction, savedAction })
    },
    send: async (params: SendScene2Params) => {
      // Always avoid the scam warning with plugins since we trust our plugins
      params.hiddenFeaturesMap = {
        ...params.hiddenFeaturesMap,
        scamWarning: true
      }
      return await new Promise<EdgeTransaction>((resolve, reject) => {
        maybeNavigateToCorrectTabScene()
        navigation.navigate('send2', {
          ...params,
          onDone: (error: Error | null, edgeTransaction?: EdgeTransaction) => {
            if (error != null) {
              reject(error)
            } else if (edgeTransaction != null) {
              resolve(edgeTransaction)
            } else {
              reject(new Error(SendErrorNoTransaction))
            }
          },
          onBack: () => {
            reject(new Error(SendErrorBackPressed))
          }
        })
      })
    },
    sendPaymentProto: async (params: {
      uri: string
      params: LaunchPaymentProtoParams
    }) => {
      // Always avoid the scam warning with plugins since we trust our plugins
      await launchPaymentProto(navigation, account, params.uri, {
        ...params.params,
        hideScamWarning: true
      })
    },
    setClipboard: async (value: string) => {
      Clipboard.setString(value)
    },
    showToast: async (message: string, autoHideMs?: number) => {
      showToast(message, autoHideMs)
    },
    trackConversion: async (
      event: TrackingEventName,
      opts: { conversionValues: BuyConversionValues | SellConversionValues }
    ) => {
      onLogEvent(event, opts)
      if (event === 'Buy_Success' || event === 'Sell_Success') {
        dispatch(updateFiatPurchaseCount()).catch(() => {})
      }
    },
    exitScene: async () => {
      navigation.pop()
    },
    waitForAnimationFrame: async () => {
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
  }

  const pluginUtils: FiatPluginUtils = {
    getHistoricalCryptoRate,
    getHistoricalFiatRate
  }

  if (guiPlugin.nativePlugin == null) {
    throw new Error('executePlugin: missing nativePlugin')
  }

  const filteredDisablePlugins: DisablePluginMap = {}
  for (const key of Object.keys(disablePlugins)) {
    if (disablePlugins[key] === true) filteredDisablePlugins[key] = true
  }
  const plugin = await guiPlugin.nativePlugin({
    account,
    deviceId,
    disablePlugins: filteredDisablePlugins,
    longPress,
    guiPlugin,
    pluginUtils,
    showUi,
    onLogEvent
  })
  if (plugin == null) {
    throw new Error(`pluginId ${pluginId} not found`)
  }

  // TODO: Pick one or the other - paymentType or paymentTypes.
  // We currently always use 'paymentType' and then mask it as 'paymentTypes'
  // here. The 'paymentTypes' defined in buy/sellList.json gets ignored, causing
  // confusion.
  const paymentTypes = paymentType != null ? [paymentType] : []
  const startPluginParams: FiatPluginStartParams = {
    direction,
    defaultIsoFiat,
    regionCode,
    paymentTypes,
    forceFiatCurrencyCode,
    defaultFiatAmount,
    pluginPromotions,
    providerId
  }
  await plugin.startPlugin(startPluginParams)
  deeplinkListeners.listener = null
}
