import { useRoute } from '@react-navigation/native'
import { gt, mul } from 'biggystring'
import type {
  EdgeCurrencyWallet,
  EdgeTokenId,
  EdgeTokenMap,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'
import { Platform, RefreshControl, View } from 'react-native'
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
import { FadeOnChange, type FadeProps } from '../common/FadeOnChange'
import {
  type InsetStyle,
  SceneWrapper,
  type UndoInsetStyle
} from '../common/SceneWrapper'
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

/** The scene lists only the most recent transactions. */
const MAX_TRANSACTIONS = 5

/** What the scene shows, which a fade changes in one step. */
interface SceneContent {
  atEnd: boolean
  isSearching: boolean
  /** The search that `transactions` answers */
  searchString: string
  tokenId: EdgeTokenId
  transactions: EdgeTransaction[]
  wallet: EdgeCurrencyWallet
}

/** The list empties first, and then streams in. */
const isContentReady = (content: SceneContent): boolean =>
  content.atEnd || content.transactions.length > 0

/**
 * A search, another wallet, and the first transactions go behind a fade.
 * Transactions that arrive later show at once.
 */
function shouldFadeContent(drawn: SceneContent, next: SceneContent): boolean {
  if (
    drawn.isSearching !== next.isSearching ||
    drawn.tokenId !== next.tokenId ||
    drawn.wallet.id !== next.wallet.id
  ) {
    return true
  }
  if (!isContentReady(next)) return false
  if (!isContentReady(drawn)) return true

  if (drawn.searchString === next.searchString) return false
  const oldRows = drawn.transactions.slice(0, MAX_TRANSACTIONS)
  const newRows = next.transactions.slice(0, MAX_TRANSACTIONS)
  return (
    oldRows.length !== newRows.length ||
    oldRows.some((tx, i) => tx.txid !== newRows[i].txid)
  )
}

const WalletDetailsComponent: React.FC<Props> = (props: Props) => {
  const { navigation, route, wallet } = props
  const theme = useTheme()
  const dispatch = useDispatch()

  const tokenId = checkToken(
    route.params.tokenId,
    wallet.currencyConfig.allTokens
  )
  const { pluginId } = wallet.currencyInfo
  // State:
  const [isSearching, setIsSearching] = React.useState(false)
  const [searchText, setSearchText] = React.useState('')
  const iconColor = useIconColor({ pluginId, tokenId })
  const [footerHeight, setFooterHeight] = React.useState<number | undefined>()

  // Selectors:
  const exchangeDenom = getExchangeDenom(wallet.currencyConfig, tokenId)
  const defaultIsoFiat = useSelector(state => state.ui.settings.defaultIsoFiat)
  const exchangeRate = useSelector(state =>
    getExchangeRate(state.exchangeRates, pluginId, tokenId, defaultIsoFiat)
  )
  const spamFilterOn = useSelector(state => state.ui.settings.spamFilterOn)

  // Watchers:
  const enabledTokenIds = useWatch(wallet, 'enabledTokenIds')
  const unactivatedTokenIds = useWatch(wallet, 'unactivatedTokenIds')

  const spamThreshold = React.useMemo<string | undefined>(() => {
    if (spamFilterOn) {
      return calculateSpamThreshold(exchangeRate, exchangeDenom)
    }
  }, [exchangeDenom, exchangeRate, spamFilterOn])

  // Transaction list state machine:
  const { atEnd, searchString, transactions } = useTransactionList(
    wallet,
    tokenId,
    {
      searchString: isSearching ? searchText : undefined,
      spamThreshold
    }
  )

  const content = React.useMemo<SceneContent>(
    () => ({ atEnd, isSearching, searchString, tokenId, transactions, wallet }),
    [atEnd, isSearching, searchString, tokenId, transactions, wallet]
  )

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
        <FadeOnChange
          value={content}
          isReady={isContentReady}
          shouldFade={shouldFadeContent}
        >
          {(content, fadeProps) => (
            <WalletDetailsContent
              content={content}
              fadeProps={fadeProps}
              insetStyle={insetStyle}
              navigation={navigation}
              undoInsetStyle={undoInsetStyle}
              onPressSeeAll={handlePressSeeAll}
            />
          )}
        </FadeOnChange>
      )}
    </SceneWrapper>
  )
}

interface ContentProps {
  content: SceneContent
  fadeProps: FadeProps
  insetStyle: InsetStyle
  navigation: Props['navigation']
  undoInsetStyle: UndoInsetStyle
  onPressSeeAll: () => void
}

/**
 * Everything that scrolls. While this fades out, it still shows the previous
 * wallet or search, so it takes both from `content` alone.
 */
const WalletDetailsContentComponent: React.FC<ContentProps> = props => {
  const {
    content,
    fadeProps,
    insetStyle,
    navigation,
    undoInsetStyle,
    onPressSeeAll
  } = props
  const { atEnd, isSearching, transactions, wallet } = content
  // The token can go while this still draws it, or between the scene's renders:
  const tokenId = checkToken(content.tokenId, wallet.currencyConfig.allTokens)
  const theme = useTheme()
  const styles = getStyles(theme)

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
  const [scrollEnabled, setScrollEnabled] = React.useState(true)

  // Selectors:
  const exchangeDenom = getExchangeDenom(wallet.currencyConfig, tokenId)
  const defaultIsoFiat = useSelector(state => state.ui.settings.defaultIsoFiat)
  const defaultFiat = defaultIsoFiat.replace('iso:', '')
  const exchangeRate = useSelector(state =>
    getExchangeRate(state.exchangeRates, pluginId, tokenId, defaultIsoFiat)
  )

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

  const { isTransactionListUnsupported = false } =
    SPECIAL_CURRENCY_INFO[pluginId] ?? {}

  // Assemble the data for the section list:
  const listItems = React.useMemo(() => {
    if (isTransactionListUnsupported) return []

    return transactions.slice(0, MAX_TRANSACTIONS)
  }, [isTransactionListUnsupported, transactions])

  const handleScroll = useSceneScrollHandler()

  const handleContentSizeChange = useHandler(() => {
    // This happens as the content fades back in, so there is nothing to watch:
    if (!isSearching) return
    if (listItems.length > 0) {
      scrollViewRef.current?.scrollToEnd({ animated: false })
    } else {
      // The end would put the "no results" message behind the header:
      scrollViewRef.current?.scrollTo({ y: 0, animated: false })
    }
  })

  // A search leaves the list at its end, and the closing keyboard can move it
  // again, so start over at the top. This also happens while it is invisible:
  const wasSearching = React.useRef(isSearching)
  React.useLayoutEffect(() => {
    if (wasSearching.current && !isSearching) {
      scrollViewRef.current?.scrollTo({ y: 0, animated: false })
    }
    wasSearching.current = isSearching
  }, [isSearching])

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

  /**
   * HACK: This `RefreshControl` doesn't actually do anything visually or
   * functionally noticeable besides making Android scroll gestures actually
   * work for the parent `Animated.FlatList`
   */
  const refreshControl = React.useMemo(() => {
    return Platform.OS === 'ios' ? undefined : (
      <RefreshControl
        refreshing={false}
        enabled={false}
        style={{ opacity: 0 }}
        // useHandler isn't needed, since we're already in useMemo:
        onRefresh={() => {}}
      />
    )
  }, [])

  return (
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
      // combination of props we use on this ScrollView:
      refreshControl={refreshControl}
      // Fixes middle-floating scrollbar issue
      scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
      pointerEvents={fadeProps.pointerEvents}
      style={[undoInsetStyle, fadeProps.style]}
      onContentSizeChange={handleContentSizeChange}
      onScroll={handleScroll}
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
        onRightPress={onPressSeeAll}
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
  )
}

// A typed letter or a step of the fade only draws this again if it changes:
const WalletDetailsContent = React.memo(WalletDetailsContentComponent)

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
