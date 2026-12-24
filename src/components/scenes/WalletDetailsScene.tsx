import { useRoute } from '@react-navigation/native'
import { gt, mul } from 'biggystring'
import type {
  EdgeCurrencyWallet,
  EdgeTokenId,
  EdgeTokenMap,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'
import {
  Platform,
  RefreshControl,
  type RefreshControlProps,
  View
} from 'react-native'
import { getBuildNumber, getVersion } from 'react-native-device-info'
import Reanimated, { useAnimatedReaction } from 'react-native-reanimated'
import type { AnimatedScrollView } from 'react-native-reanimated/lib/typescript/component/ScrollView'
import { runOnJS } from 'react-native-worklets'
import { sprintf } from 'sprintf-js'

import { activateWalletTokens } from '../../actions/WalletActions'
import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { SPECIAL_CURRENCY_INFO } from '../../constants/WalletAndCurrencyConstants'
import { useAsyncEffect } from '../../hooks/useAsyncEffect'
import { useHandler } from '../../hooks/useHandler'
import { useIconColor } from '../../hooks/useIconColor'
import { useIsAccountFunded } from '../../hooks/useIsAccountFunded'
import { usePullToRefresh } from '../../hooks/usePullToRefresh'
import { useTransactionList } from '../../hooks/useTransactionList'
import { useWatch } from '../../hooks/useWatch'
import { formatNumber } from '../../locales/intl'
import { lstrings } from '../../locales/strings'
import { getExchangeDenom } from '../../selectors/DenominationSelectors'
import { getExchangeRate } from '../../selectors/WalletSelectors'
import type { FooterRender } from '../../state/SceneFooterState'
import {
  useSceneScrollContext,
  useSceneScrollHandler
} from '../../state/SceneScrollState'
import { config } from '../../theme/appConfig'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type {
  NavigationBase,
  RouteProp,
  WalletsTabSceneProps
} from '../../types/routerTypes'
import type { GradientColors } from '../../types/Theme'
import { getDisplayInfoCards } from '../../util/infoUtils'
import { coinrankListData, infoServerData } from '../../util/network'
import { getOsVersion } from '../../util/rnUtils'
import { calculateSpamThreshold } from '../../util/spamThreshold'
import { convertNativeToDenomination, darkenHexColor } from '../../util/utils'
import { EdgeCard } from '../cards/EdgeCard'
import { InfoCardCarousel } from '../cards/InfoCardCarousel'
import { SwipeChart } from '../charts/SwipeChart'
import { DividerLineUi4 } from '../common/DividerLineUi4'
import type { AccentColors } from '../common/DotsBackground'
import { fadeInDown10 } from '../common/EdgeAnim'
import { SceneWrapper } from '../common/SceneWrapper'
import { SectionHeader as SectionHeaderUi4 } from '../common/SectionHeader'
import { withWallet } from '../hoc/withWallet'
import { HeaderTitle } from '../navigation/HeaderTitle'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { BuyCrypto } from '../themed/BuyCrypto'
import { EdgeText, Paragraph } from '../themed/EdgeText'
import { ExplorerCard } from '../themed/ExplorerCard'
import { SearchFooter } from '../themed/SearchFooter'
import { EmptyLoader } from '../themed/TransactionListComponents'
import { TransactionView } from '../themed/TransactionListRow'
import { TransactionListTop } from '../themed/TransactionListTop'

export interface WalletDetailsParams {
  walletId: string
  tokenId: EdgeTokenId
}

interface Props extends WalletsTabSceneProps<'walletDetails'> {
  wallet: EdgeCurrencyWallet
}

const WalletDetailsComponent: React.FC<Props> = (props: Props) => {
  const { navigation, route, wallet } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const dispatch = useDispatch()

  const tokenId = checkToken(
    route.params.tokenId,
    wallet.currencyConfig.allTokens
  )
  const { pluginId } = wallet.currencyInfo
  const { currencyCode, displayName } =
    tokenId == null
      ? wallet.currencyInfo
      : wallet.currencyConfig.allTokens[tokenId]

  const educationCards = React.useMemo(() => {
    const key = `${pluginId}${tokenId == null ? '' : `_${tokenId}`}`
    return infoServerData.rollup?.assetInfoCards?.[key] ?? []
  }, [pluginId, tokenId])

  // Compute if any education cards would actually render after normal filtering
  const accountReferral = useSelector(state => state.account.accountReferral)
  const hiddenAccountMessages = useSelector(
    state => state.account.accountReferral.hiddenAccountMessages
  )
  const countryCode = useSelector(state => state.ui.countryCode)
  const accountFunded = useIsAccountFunded()

  const hideEducationSection = React.useMemo(() => {
    if (educationCards.length === 0) return true

    // Match InfoCardCarousel filtering inputs
    const currentDate = new Date()
    const buildNumber = getBuildNumber()
    const osType = Platform.OS.toLowerCase()
    const osVersion = getOsVersion()
    const version = getVersion()

    const referralPromotions = accountReferral.promotions ?? []
    const promoIds = [
      ...referralPromotions.map(promotion => promotion.installerId),
      ...(accountReferral.activePromotions ?? [])
    ]

    const filteredCards = getDisplayInfoCards({
      cards: educationCards,
      countryCode,
      accountFunded,
      promoIds,
      buildNumber,
      osType,
      osVersion,
      version,
      currentDate
    })

    const activeCards = filteredCards.filter(
      card => !hiddenAccountMessages[card.messageId]
    )

    return activeCards.length === 0
  }, [
    accountFunded,
    accountReferral,
    countryCode,
    educationCards,
    hiddenAccountMessages
  ])

  // State:
  const scrollViewRef = React.useRef<AnimatedScrollView>(null)
  // Set when the spinner closes, until it shows again or a touch finds the page
  // back at its top:
  const isSpinnerClosingRef = React.useRef(false)
  const scrollY = useSceneScrollContext(state => state.scrollY)
  const [isSearching, setIsSearching] = React.useState(false)
  const [searchText, setSearchText] = React.useState('')
  const iconColor = useIconColor({ pluginId, tokenId })
  const [footerHeight, setFooterHeight] = React.useState<number | undefined>()
  const [scrollEnabled, setScrollEnabled] = React.useState(true)

  // Selectors:
  const exchangeDenom = getExchangeDenom(wallet.currencyConfig, tokenId)
  const defaultIsoFiat = useSelector(state => state.ui.settings.defaultIsoFiat)
  const defaultFiat = defaultIsoFiat.replace('iso:', '')
  const exchangeRate = useSelector(state =>
    getExchangeRate(state.exchangeRates, pluginId, tokenId, defaultIsoFiat)
  )
  const spamFilterOn = useSelector(state => state.ui.settings.spamFilterOn)

  // Watchers:
  const enabledTokenIds = useWatch(wallet, 'enabledTokenIds')
  const unactivatedTokenIds = useWatch(wallet, 'unactivatedTokenIds')

  // ---------------------------------------------------------------------------
  // Derived values
  // ---------------------------------------------------------------------------

  // Fiat Balance Formatting
  // Note that we use the user's preferred fiat here,
  // which may differ from the coingeckoFiat used on the chart itself.
  const exchangeAmount = convertNativeToDenomination(exchangeDenom.multiplier)(
    exchangeDenom.multiplier
  )
  const fiatRate = mul(exchangeAmount, exchangeRate ?? 0)
  const fiatRateFormat = `${formatNumber(
    fiatRate != null && gt(fiatRate, '0.000001') ? fiatRate : '0',
    {
      toFixed: gt(fiatRate, '1000') ? 0 : 2
    }
  )} ${defaultFiat}/${currencyCode}`

  const spamThreshold = React.useMemo<string | undefined>(() => {
    if (spamFilterOn) {
      return calculateSpamThreshold(exchangeRate, exchangeDenom)
    }
  }, [exchangeDenom, exchangeRate, spamFilterOn])

  // Transaction list state machine:
  const { transactions, atEnd } = useTransactionList(wallet, tokenId, {
    searchString: isSearching ? searchText : undefined,
    spamThreshold
  })

  const { isTransactionListUnsupported = false } =
    SPECIAL_CURRENCY_INFO[pluginId] ?? {}

  // Assemble the data for the section list:
  const listItems = React.useMemo(() => {
    if (isTransactionListUnsupported) return []

    // Take only the 5 most recent transactions
    const recentTransactions = transactions.slice(0, 5)
    return recentTransactions.length > 0 ? recentTransactions : []
  }, [isTransactionListUnsupported, transactions])

  // ---------------------------------------------------------------------------
  // Side-Effects
  // ---------------------------------------------------------------------------

  // Navigate back if the token is disabled from Archive Wallet action
  React.useEffect(() => {
    if (tokenId != null && !enabledTokenIds.includes(tokenId)) {
      navigation.goBack()
    }
  }, [enabledTokenIds, navigation, tokenId])

  // Automatically navigate to the token activation confirmation scene if
  // the token appears in the unactivatedTokenIds list once the wallet loads
  // this state.
  useAsyncEffect(
    async () => {
      if (unactivatedTokenIds.length > 0) {
        if (
          unactivatedTokenIds.some(
            unactivatedTokenId => unactivatedTokenId === tokenId
          )
        ) {
          await dispatch(
            activateWalletTokens(navigation as NavigationBase, wallet, [
              tokenId
            ])
          )
        }
      }
    },
    [unactivatedTokenIds],
    'TransactionListScene unactivatedTokenIds check'
  )

  //
  // Handlers
  //

  const handleScroll = useSceneScrollHandler()

  // On iOS, a tap while the spinner closes stops the page before it is back at
  // its top, and nothing moves it on until the next scroll:
  const handleTouchEnd = useHandler(() => {
    if (!isSpinnerClosingRef.current) return
    if (scrollY.value < 0) {
      scrollViewRef.current?.scrollTo({ y: 0, animated: true })
    } else {
      isSpinnerClosingRef.current = false
    }
  })

  const handleContentSizeChange = useHandler(() => {
    if (isSearching) scrollViewRef.current?.scrollToEnd()
  })

  const handleStartSearching = useHandler(() => {
    setIsSearching(true)
  })

  const handleDoneSearching = useHandler(() => {
    setSearchText('')
    setIsSearching(false)
  })

  const handleChangeText = useHandler((value: string) => {
    setSearchText(value)
  })

  const handleFooterLayoutHeight = useHandler((height: number) => {
    setFooterHeight(height)
  })

  const assetId = coinrankListData.coins[currencyCode]

  // Bind scene scrollEnabled to shared disableScroll value
  const disableScroll = useSceneScrollContext(state => state.disableScroll)
  useAnimatedReaction(
    () => disableScroll.value,
    (v: boolean) => {
      'worklet'
      runOnJS(setScrollEnabled)(!v)
    }
  )

  const handlePressCoinRanking = useHandler(() => {
    navigation.navigate('coinRankingDetails', { assetId })
  })

  const handlePressSeeAll = useHandler(() => {
    navigation.navigate('transactionList', {
      ...route.params,
      searchText: isSearching ? searchText : undefined
    })
  })

  //
  // Renderers
  //

  const renderFooter: FooterRender = React.useCallback(
    sceneWrapperInfo => {
      return (
        <SearchFooter
          name="TransactionListScene-SearchFooter"
          placeholder={lstrings.transaction_list_search}
          isSearching={isSearching}
          searchText={searchText}
          noBackground
          sceneWrapperInfo={sceneWrapperInfo}
          onFocus={handleStartSearching}
          onCancel={handleDoneSearching}
          onChangeText={handleChangeText}
          onLayoutHeight={handleFooterLayoutHeight}
        />
      )
    },
    [
      handleChangeText,
      handleDoneSearching,
      handleFooterLayoutHeight,
      handleStartSearching,
      isSearching,
      searchText
    ]
  )

  const accentColors: AccentColors = {
    // Transparent fallback for while iconColor is loading
    iconAccentColor: iconColor ?? '#00000000'
  }

  // Destructured rather than mutated so the gradient keeps its tuple type:
  // `LinearGradient` needs a compile-time guarantee of two or more stops.
  const [firstColor, ...restColors] = theme.assetBackgroundGradientColors
  const backgroundColors: GradientColors = [
    iconColor != null && theme.isDark
      ? darkenHexColor(iconColor, theme.assetBackgroundColorScale)
      : firstColor,
    ...restColors
  ]

  return (
    <SceneWrapper
      accentColors={accentColors}
      overrideDots={theme.backgroundDots.assetOverrideDots}
      avoidKeyboard
      footerHeight={footerHeight}
      hasTabs
      hasNotifications
      backgroundGradientColors={backgroundColors}
      backgroundGradientEnd={theme.assetBackgroundGradientEnd}
      backgroundGradientStart={theme.assetBackgroundGradientStart}
      renderFooter={renderFooter}
    >
      {({ insetStyle, undoInsetStyle }) => (
        <Reanimated.ScrollView
          ref={scrollViewRef}
          contentContainerStyle={{
            paddingTop: insetStyle.paddingTop + theme.rem(0.5),
            paddingBottom: insetStyle.paddingBottom + theme.rem(0.5),
            paddingLeft: insetStyle.paddingLeft + theme.rem(0.5),
            paddingRight: insetStyle.paddingRight + theme.rem(0.5)
          }}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          // Android scroll gestures break without refreshControl given the
          // combination of props we use on this ScrollView, so it must always
          // be mounted:
          refreshControl={
            <WalletRefreshControl
              isSpinnerClosingRef={isSpinnerClosingRef}
              // The scroll view runs under the header:
              progressViewOffset={insetStyle.paddingTop}
              scrollEnabled={scrollEnabled}
              wallet={wallet}
            />
          }
          // Fixes middle-floating scrollbar issue
          scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
          style={undoInsetStyle}
          onContentSizeChange={handleContentSizeChange}
          onScroll={handleScroll}
          onTouchEnd={handleTouchEnd}
          scrollEnabled={scrollEnabled}
        >
          <TransactionListTop
            isEmpty={listItems.length < 1}
            navigation={navigation}
            searching={isSearching}
            tokenId={tokenId}
            wallet={wallet}
          />
          <DividerLineUi4 extendRight />
          <InfoCardCarousel
            enterAnim={fadeInDown10}
            cards={
              infoServerData.rollup?.assetStatusCards2?.[
                `${pluginId}${tokenId == null ? '' : `_${tokenId}`}`
              ]
            }
            navigation={navigation as NavigationBase}
          />
          {assetId != null && (
            <SectionHeaderUi4
              leftTitle={displayName}
              rightNode={lstrings.coin_rank_see_more}
              onRightPress={handlePressCoinRanking}
            />
          )}
          {assetId != null && (
            <EdgeCard>
              <Paragraph>
                <EdgeText>{fiatRateFormat}</EdgeText>
              </Paragraph>
              <SwipeChart assetId={assetId} />
            </EdgeCard>
          )}
          <SectionHeaderUi4
            leftTitle={lstrings.transaction_list_recent_transactions}
            rightNode={listItems.length === 0 ? null : lstrings.see_all}
            onRightPress={handlePressSeeAll}
          />
          <View style={styles.txListContainer}>
            {listItems.length > 0 ? (
              <EdgeCard sections>
                {listItems.map((tx: EdgeTransaction) => (
                  <TransactionView
                    key={tx.txid}
                    navigation={navigation as NavigationBase}
                    transaction={tx}
                    wallet={wallet}
                  />
                ))}
              </EdgeCard>
            ) : listItems.length === 0 && !atEnd ? (
              <EmptyLoader />
            ) : isTransactionListUnsupported ? (
              <ExplorerCard wallet={wallet} tokenId={tokenId} />
            ) : isSearching ? (
              <EdgeText style={styles.noResultsText}>
                {lstrings.transaction_list_search_no_result}
              </EdgeText>
            ) : (
              <BuyCrypto
                navigation={navigation as NavigationBase}
                wallet={wallet}
                tokenId={tokenId}
              />
            )}
          </View>
          {hideEducationSection ? null : (
            <>
              <DividerLineUi4 extendRight />
              <SectionHeaderUi4
                leftTitle={
                  config.appName === 'Edge'
                    ? lstrings.edge_ucation
                    : lstrings.education
                }
              />
              <InfoCardCarousel
                enterAnim={fadeInDown10}
                cards={educationCards}
                navigation={navigation as NavigationBase}
              />
            </>
          )}
        </Reanimated.ScrollView>
      )}
    </SceneWrapper>
  )
}

export const WalletDetailsTitle: React.FC<{ customTitle?: string }> = ({
  customTitle
}) => {
  const route = useRoute<RouteProp<'walletDetails'>>()
  const account = useSelector(state => state.core.account)
  const wallet = account.currencyWallets[route.params.walletId]
  const computedTitle = sprintf(
    lstrings.create_wallet_account_metadata_name,
    wallet?.currencyInfo.chainDisplayName
  )
  const title = customTitle ?? computedTitle
  return <HeaderTitle title={title} />
}

interface WalletRefreshControlProps
  extends Omit<RefreshControlProps, 'enabled' | 'onRefresh' | 'refreshing'> {
  isSpinnerClosingRef: React.RefObject<boolean>
  scrollEnabled: boolean
  wallet: EdgeCurrencyWallet
}

/**
 * Holds the refresh state itself, so that a pull does not render the scene. On
 * Android the scroll view adds a style and itself as the child, so the other
 * props must reach the RefreshControl.
 */
const WalletRefreshControl: React.FC<WalletRefreshControlProps> = props => {
  const { isSpinnerClosingRef, scrollEnabled, wallet, ...rest } = props
  const theme = useTheme()
  const { refreshing, handleRefresh } = usePullToRefresh(wallet)

  // Not in the effect below, since the touch that pulled can end before the
  // next render:
  const handlePull = useHandler(() => {
    isSpinnerClosingRef.current = false
    handleRefresh()
  })

  // A layout effect, so that no touch ends between the render and this. The
  // spinner can also return without a pull, when the user goes back to a wallet
  // that is still refreshing:
  React.useLayoutEffect(() => {
    if (!refreshing) return
    isSpinnerClosingRef.current = false
    return () => {
      isSpinnerClosingRef.current = true
    }
  }, [isSpinnerClosingRef, refreshing])

  return (
    <RefreshControl
      {...rest}
      colors={[theme.iconTappable]}
      // Android's refresh layout takes touches itself, so it needs the scroll
      // lock too. Disabling it mid-refresh would make the spinner vanish:
      enabled={scrollEnabled || refreshing}
      progressBackgroundColor={theme.modalBackgroundNoBlur}
      refreshing={refreshing}
      tintColor={theme.iconTappable}
      onRefresh={handlePull}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  txListContainer: {
    // A bit less than 5 transaction rows:
    minHeight: theme.rem(20)
  },
  noResultsText: {
    alignSelf: 'center',
    fontFamily: theme.fontFaceMedium,
    fontSize: theme.rem(1.25),
    paddingVertical: theme.rem(2)
  }
}))

/**
 * If the token gets deleted, the scene will crash.
 * Fall back to the main currency code if this happens.
 */
function checkToken(
  tokenId: EdgeTokenId,
  allTokens: EdgeTokenMap
): EdgeTokenId {
  if (tokenId == null) return null
  if (allTokens[tokenId] == null) return null
  return tokenId
}

export const WalletDetails = withWallet(WalletDetailsComponent)
