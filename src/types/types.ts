import {
  asArray,
  asBoolean,
  asDate,
  asEither,
  asMaybe,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString,
  asUnknown,
  asValue
} from 'cleaners'
import type {
  EdgeCurrencyWallet,
  EdgeToken,
  EdgeTokenId
} from 'edge-core-js/types'

import type { LocaleStringKey } from '../locales/en_US'
import type { Theme } from './Theme'

/** @deprecated Only to be used for payloads that still allow undefined for
 *  tokenId such as notification server
 */
export const asLegacyTokenId = asOptional(asString, null)

export const asEdgeTokenId = asEither(asString, asNull)
export const asEdgeAsset = asObject({
  pluginId: asString,
  tokenId: asEdgeTokenId
})
export const asEdgeCurrencyCode = asObject({
  pluginId: asString,
  currencyCode: asString
})

export type BooleanMap = Record<string, boolean>
export type NumberMap = Record<string, number>
export type StringMap = Record<string, string>
export type MapObject<T> = Record<string, T>

/** Inspired by Rust's Result type. */
export type Result<T, E> = Ok<T> | NotOK<E>
export interface Ok<T> {
  ok: true
  value: T
}
export interface NotOK<E> {
  ok: false
  error: E
}

export interface GuiContact {
  // These are all we use.
  // See 'react-native-contacts' for other possible fields.
  givenName: string | null
  familyName: string | null
  hasThumbnail: boolean
  thumbnailPath: string
  company: string | null
  /** Android only */
  displayName: string | null
}

/**
 * An EdgeSwapQuote, but with amounts pretty-printed.
 */
export interface GuiSwapInfo {
  // Formatted amounts:
  fee: string
  fromDisplayAmount: string
  fromFiat: string
  fromTotalFiat: string
  toDisplayAmount: string
  toFiat: string
}

export interface ExchangeData {
  primaryDisplayAmount: string
  primaryDisplayName: string
  secondaryDisplayAmount: string
  secondaryCurrencyCode: string
}

export interface CustomNodeSetting {
  isEnabled: boolean
  nodesList: string[]
}

export interface GuiFiatType {
  label: string
  value: string
}

// @deprecated use ListRenderItemInfo from FlashList or FlatList components
export interface FlatListItem<T> {
  index: number
  item: T
}

const asPasswordReminder = asObject({
  needsPasswordCheck: asMaybe(asBoolean, false),
  lastLoginDate: asMaybe(asNumber, 0),
  lastPasswordUseDate: asMaybe(asNumber, 0),
  passwordUseCount: asMaybe(asNumber, 0),
  nonPasswordLoginsCount: asMaybe(asNumber, 0),
  nonPasswordDaysLimit: asMaybe(asNumber, 4),
  nonPasswordLoginsLimit: asMaybe(asNumber, 4)
})

const asTransaction = asObject({
  amount: asMaybe(asNumber, 0),
  isEnabled: asMaybe(asBoolean, false)
})

export const asSpendingLimits = asObject({
  transaction: asMaybe(asTransaction, () => asTransaction({}))
})

const asAccountNotifDismissInfo = asObject({
  ip2FaNotifShown: asMaybe(asBoolean, false)
})

const asTokenWarningsShown = asArray(asString)

/** The tab an exchange deep link or promo card opened. */
export type LinkPromoTab = 'buyTab' | 'sellTab' | 'swapTab'

/**
 * Promo attribution for one entry into a buy, sell or swap flow, from a deep
 * link or an in-app promo card.
 *
 * `tab` is the tab that entry opened. It is what ends the attribution: the
 * scene on that tab releases the promo when the tab blurs, so a flow the user
 * abandons stops crediting the campaign. Comparing it against the live slice
 * is also what keeps one tab's release from taking a promo a newer link has
 * already claimed for a different tab.
 */
export interface LinkPromo {
  promoId: string
  tab: LinkPromoTab
}

export interface NotifInfo {
  /**
   * Timestamp that this notification was detected locally. May accept
   * server-side date values in future iterations.
   */
  dateReceived: Date

  /** Whether the user has dismissed the bottom `NotificationView` banner */
  isBannerHidden: boolean

  /**
   * True if user "completed" the requested action. This may be as simple as
   * tapping and reading the notification, but may be more complex, such as
   * requiring 2FA toggled on.
   */
  isCompleted: boolean

  /**
   * True to pin this notification to the top of the `NotificationCenterScene`
   */
  isPriority: boolean

  /**
   * Optional object that holds additional parameters that may be used to
   * customize the notification UI.
   */
  params?: {
    walletId?: string
    /**
     * Optional object that holds information about a promo card notification.
     * Used when a promo card is dismissed from the home screen and added to the notification center.
     */
    promoCard?: {
      /** Unique ID for the promo card */
      messageId: string

      /** Title to display in the notification center */
      title: string

      /** Body text to display in the notification center */
      body: string

      /** URL to open when the notification is tapped */
      ctaUrl: string

      /**
       * The card's promo id, so a conversion started from the notification is
       * attributed to the same card as one started from the carousel.
       */
      promoId?: string
    }
  }
}

export const asNotifInfo = asObject<NotifInfo>({
  dateReceived: asMaybe(asDate, new Date(Date.now())),
  isBannerHidden: asOptional(asBoolean, false),
  isCompleted: asMaybe(asBoolean, false),
  isPriority: asMaybe(asBoolean, false),
  params: asMaybe(
    asObject({
      walletId: asMaybe(asString),
      promoCard: asMaybe(
        asObject({
          messageId: asString,
          title: asString,
          body: asString,
          ctaUrl: asString,
          promoId: asMaybe(asString)
        })
      )
    })
  )
})
const asNotifState = asObject(asNotifInfo)
export type NotifState = ReturnType<typeof asNotifState>

export const asReviewTriggerData = asObject({
  nextTriggerDate: asOptional(asDate),
  swapCount: asMaybe(asNumber, 0),
  depositAmountUsd: asMaybe(asNumber, 0),
  transactionCount: asMaybe(asNumber, 0),
  fiatPurchaseCount: asMaybe(asNumber, 0),
  accountUpgraded: asMaybe(asBoolean, false),
  daysSinceUpgrade: asMaybe(asArray(asString), [])
})

/**
 * The settings shape itself, which fails for a file that is not one.
 *
 * Exported for `readLocalAccountSettingsFromDisk`, the strict reader a
 * read-modify-write uses. `asLocalAccountSettings` below wraps this in
 * `asMaybe`, so it cannot fail: a `Settings.json` that is valid JSON and not
 * a settings object, such as `[]` (which `asObject` accepts), `"x"` or `42`,
 * comes back from it as the defaults, which a write-back would put over the
 * user's `spendingLimits`, `passwordReminder`, `notifState`,
 * `reviewTrigger`, `developerModeOn`, `isAccountBalanceVisible` and
 * `tokenWarningsShown`, which is the exact destruction that reader and its
 * `trusted` flag exist to prevent. The per-field `asMaybe` tolerance inside
 * stays: one unreadable *field* is still answered with that field's default.
 *
 * `.withRest`, so a key this version does not declare survives a
 * read-modify-write. Without it, one `local-settings --spam-filter-on` from
 * a CLI built at another version than the GUI would drop every field the
 * GUI has added since, and the CLI is published on its own, so the two do
 * not ship together. `asSyncedSettingsSubset` keeps unknown fields for the
 * same reason, and says so in its test.
 */
export const asLocalAccountSettingsInner = asObject({
  cameraScamWarningShown: asMaybe(asBoolean, false),
  contactsPermissionShown: asMaybe(asBoolean, false),
  developerModeOn: asMaybe(asBoolean, false),
  notifState: asMaybe(asNotifState, asNotifState({})),
  passwordReminder: asMaybe(asPasswordReminder, () => asPasswordReminder({})),
  isAccountBalanceVisible: asMaybe(asBoolean, true),
  spamFilterOn: asMaybe(asBoolean, true),
  spendingLimits: asMaybe(asSpendingLimits, () => asSpendingLimits({})),
  accountNotifDismissInfo: asMaybe(
    asAccountNotifDismissInfo,
    asAccountNotifDismissInfo({})
  ),
  isNymWarningShown: asMaybe(asBoolean, false),
  largeTxHistoryCardDismissed: asMaybe(asBoolean, false),
  tokenWarningsShown: asMaybe(asTokenWarningsShown, []),
  reviewTrigger: asMaybe(asReviewTriggerData),
  // The name shown to the other party when sharing wallets. Arbitrary, and
  // device-local: another device signed into this account picks its own.
  nickname: asMaybe(asString, '')
}).withRest

export const asDefaultScreen = asValue('home', 'assets')
export const asThemeMode = asValue('light', 'dark', 'system')

const asDeviceSettingsInner = asObject({
  defaultScreen: asMaybe(asDefaultScreen, 'home'),
  developerPluginUri: asMaybe(asString),
  disableAnimations: asMaybe(asBoolean, false),
  forceLightAccountCreate: asMaybe(asBoolean, false),
  slidersAsButtons: asMaybe(asBoolean, false),
  themeMode: asMaybe(asThemeMode, 'dark'),
  isSurveyDiscoverShown: asMaybe(asBoolean, false),
  keysCache: asMaybe(
    asObject({
      keys: asUnknown,
      // When the cache was last written. The warm path does not expire; a new
      // signed infoRollup refresh replaces the blob for the next launch. The
      // stamp only bounds how long an `attested` entry is kept over an answer
      // to a request without a token (see `cacheKeys` in `keysStore.ts`).
      fetchedAt: asMaybe(asNumber, 0),
      assuranceLevel: asMaybe(asString),
      // Whether the request this answer came from carried an attestation
      // token. Missing on caches written before the field existed.
      attested: asMaybe(asBoolean),
      // The e2e test stack whose servers gave these keys, or missing for the
      // other servers. See `cacheFitsStack` in `e2eStack.ts`.
      stack: asMaybe(asString)
    })
  )
})

export const asLocalAccountSettings = asMaybe(asLocalAccountSettingsInner, () =>
  asLocalAccountSettingsInner({})
)
export const asDeviceSettings = asMaybe(asDeviceSettingsInner, () =>
  asDeviceSettingsInner({})
)

export type DefaultScreen = ReturnType<typeof asDefaultScreen>
export type ThemeMode = ReturnType<typeof asThemeMode>
export type PasswordReminder = ReturnType<typeof asPasswordReminder>
export type LocalAccountSettings = ReturnType<typeof asLocalAccountSettings>
export type DeviceSettings = ReturnType<typeof asDeviceSettings>
export type SpendingLimits = ReturnType<typeof asSpendingLimits>
export type ReviewTriggerData = ReturnType<typeof asReviewTriggerData>

export type SpendAuthType = 'pin' | 'none'

export interface StateProvinceData {
  name: string
  'alpha-2': string
}

export interface CountryData {
  name: string
  'alpha-2': string
  'alpha-3': string
  filename?: string
  stateProvinces?: StateProvinceData[]
  nativeIsoFiats?: string[]
}

export const asMostRecentWallet = asObject({
  id: asString,
  tokenId: asEdgeTokenId
})

export type MostRecentWallet = ReturnType<typeof asMostRecentWallet>

export interface FioAddress {
  name: string
  bundledTxs: number
  walletId: string
}

export interface FioDomain {
  name: string
  expiration: string
  isPublic: boolean
  walletId: string
  isFree?: boolean
}

export interface FioPublicDomain {
  domain: string
  free: boolean
}

// https://developers.fioprotocol.io/pages/api/fio-api/#post-/get_sent_fio_requests
export type FioRequestStatus = 'rejected' | 'requested' | 'sent_to_blockchain'

export interface FioRequest {
  fio_request_id: number
  content: {
    payee_public_address: string
    amount: string
    token_code: string
    chain_code: string
    memo: string
  }
  payee_fio_address: string
  payer_fio_address: string
  payer_fio_public_key: string
  status: FioRequestStatus
  time_stamp: string
  fioWalletId?: string
}

export interface FioObtRecord {
  payer_fio_address: string
  payee_fio_address: string
  payer_fio_public_key: string
  payee_fio_public_key: string
  content: {
    obt_id: string | null
    memo: string | null
  }
  fio_request_id: number
  status: string
  time_stamp: string
}

export type FeeOption = 'custom' | 'high' | 'low' | 'standard'

export interface WcConnectionInfo {
  dAppName: string
  dAppUrl: string
  expiration: string
  walletName: string
  walletId: string
  uri: string
  /** Drawable dApp artwork, if any. `DAppIcon` falls back without it. */
  icon?: string
}
export interface WalletConnectChainId {
  namespace: 'algorand' | 'bip122' | 'cosmos' | 'eip155'
  reference: string
}
export interface wcGetConnection {
  chainId: number
  language?: string
  peerId: string
  peerMeta: {
    description: string
    icons: string[]
    name: string
    url: string
  }
  token?: string
  uri: string
  timeConnected: number
}
export interface AppConfig {
  appId?: string
  appName: string
  appNameShort: string
  appStore: string
  backupAccountSite: string
  configName: string
  darkTheme: Theme
  defaultWallets: EdgeAsset[]
  forceCloseUrl: string
  ip2faSite: string
  knowledgeBase: string
  lightTheme: Theme
  notificationServers: string[]
  phoneNumber: string
  playStore: string
  referralServers?: string[]
  supportsEdgeLogin: boolean
  supportEmail: string
  supportContactSite: string
  supportSite: string
  termsOfServiceSite: string
  website: string
  /**
   * Base URL used when sharing the app for referral attribution (the AppsFlyer
   * deep-link domain). Falls back to `website` when unset so white-label builds
   * share links on their own domain.
   */
  referralAppShareUrl?: string
  disableSwaps?: boolean
  disableSurveyModal?: boolean
  /**
   * Support article for pending transactions "Learn more" link.
   */
  pendingTxLearnMoreUrl?: string
  /**
   * Support article for the Zcash Orchard -> Ironwood migration card's
   * "Learn more" link.
   */
  zcashMigrationLearnMoreUrl?: string
  /**
   * Support article for the large-UTXO-wallet card's "Learn More" link,
   * covering stale balances and how to resync a wallet.
   */
  largeUtxoWalletLearnMoreUrl?: string
  /**
   * Home screen long-press quick action shortcuts.
   * Omit to disable the shortcuts for a build.
   */
  quickActions?: {
    uninstallWarningUrl: string
    contactSupportUrl: string
  }
  extraTab?: {
    webviewUrl: string
    tabType: 'edgeProvider' | 'webview'
    tabTitleKey: LocaleStringKey
    extraTabBarIconFont: string
    extraTabBarIconName: string
  }
  /**
   * The workspace region's Messenger host.
   * Defaults to https://api-iam.intercom.io.
   */
  intercomApiBase?: string
  intercomAppId?: string
  supportChatSite?: string
}

/**
 * A wallet or token to show in the wallet list.
 *
 * We maintain a sorted wallet list in redux,
 * since it's quite expensive to calculate.
 */
export interface WalletListAssetItem {
  type: 'asset'
  key: string
  token?: EdgeToken
  tokenId: EdgeTokenId
  wallet: EdgeCurrencyWallet
}

/**
 * A wallet that hasn't booted yet, to show as a placeholder.
 */
export interface WalletListLoadingItem {
  type: 'loading'
  key: string
  walletId: string
}

export type WalletListItem = WalletListAssetItem | WalletListLoadingItem

export interface EdgeAsset {
  pluginId: string
  tokenId: EdgeTokenId
}

export interface TempActionDisplayInfo {
  title: string
  message: string
  complete: boolean
  steps?: TempActionDisplayInfo[]
}
