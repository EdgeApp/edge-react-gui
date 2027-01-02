import type { EdgeTokenId } from 'edge-core-js'
import * as React from 'react'
import { useMemo } from 'react'
import { FlatList, RefreshControl } from 'react-native'
import Animated from 'react-native-reanimated'

import { selectWalletToken } from '../../actions/WalletActions'
import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useHandler } from '../../hooks/useHandler'
import {
  filterWalletCreateItemListBySearchText,
  getCreateWalletList,
  type WalletCreateItem
} from '../../selectors/getCreateWalletList'
import { useSceneScrollHandler } from '../../state/SceneScrollState'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type {
  NavigationBase,
  WalletsTabSceneProps
} from '../../types/routerTypes'
import type { FlatListItem, WalletListItem } from '../../types/types'
import { FadeOnChange, type FadeProps } from '../common/FadeOnChange'
import type { InsetStyle } from '../common/SceneWrapper'
import type { SortOption } from '../modals/WalletListSortModal'
import { searchWalletList } from '../services/SortedWalletList'
import { useTheme } from '../services/ThemeContext'
import { WalletListCreateRow } from './WalletListCreateRow'
import { WalletListSwipeableCurrencyRow } from './WalletListSwipeableCurrencyRow'
import { WalletListSwipeableLoadingRow } from './WalletListSwipeableLoadingRow'

interface Props {
  footer?: React.ComponentType | React.ReactElement
  header?: React.ComponentType | React.ReactElement
  navigation: WalletsTabSceneProps<'walletList'>['navigation']

  searching: boolean
  searchText: string
  insetStyle: InsetStyle

  // Callbacks:
  onRefresh?: () => void
  onReset?: () => void
}

const AnimatedFlatList = Animated.createAnimatedComponent(FlatList)

/**
 * The main wallet list used in a scene.
 */
const WalletListSwipeableComponent: React.FC<Props> = props => {
  const {
    footer,
    header,
    navigation,
    searching,
    searchText,
    insetStyle,

    // Callbacks:
    onRefresh,
    onReset
  } = props

  // Subscriptions:
  const theme = useTheme()
  const dispatch = useDispatch()
  const sortedWalletList = useSelector(state => state.sortedWalletList)
  const mostRecentWallets = useSelector(
    state => state.ui.settings.mostRecentWallets
  )
  const sortOption = useSelector(state => state.ui.settings.walletsSort)
  const account = useSelector(state => state.core.account)

  // This list is shown when we're in a searching state
  const createWalletList = React.useMemo(
    () =>
      searching
        ? filterWalletCreateItemListBySearchText(
            getCreateWalletList(account, {
              filteredWalletList: sortedWalletList
            }),
            searchText
          )
        : [],
    [account, searching, searchText, sortedWalletList]
  )

  const handleCreateWallet = useHandler(
    async (walletId: string, tokenId: EdgeTokenId) => {
      const activationNotRequired = await dispatch(
        selectWalletToken({
          navigation: navigation as NavigationBase,
          walletId,
          tokenId
        })
      ).finally(() => {
        if (onReset != null) onReset()
      })
      if (activationNotRequired) {
        navigation.navigate('walletDetails', {
          walletId,
          tokenId
        })
      }
    }
  )

  // Filter based on the search text:
  const searchedWalletList = React.useMemo(() => {
    const list = searchWalletList(sortedWalletList, searchText)
    if (searchText === '' || mostRecentWallets.length === 0) return list

    // Make a list of recent wallets:
    const recentWallets: WalletListItem[] = []
    for (const { id, tokenId } of mostRecentWallets) {
      const item = list.find(
        item =>
          item.type === 'asset' &&
          item.wallet.id === id &&
          item.tokenId === tokenId
      )
      if (item != null) recentWallets.push(item)
    }

    // Put the recent wallets in the front:
    return [
      ...recentWallets,
      ...list.filter(item => !recentWallets.includes(item))
    ]
  }, [sortedWalletList, searchText, mostRecentWallets])

  // Render the refresh control:
  const refreshControl = React.useMemo(() => {
    if (onRefresh == null) return undefined
    return (
      <RefreshControl
        refreshing={false}
        onRefresh={onRefresh}
        tintColor={theme.searchListRefreshControlIndicator}
      />
    )
  }, [theme, onRefresh])

  // Renders a single row:
  const renderRow = useHandler((item: FlatListItem<any>) => {
    if (item.item.key.includes('create-') === true) {
      const createItem: WalletCreateItem = item.item
      return (
        <WalletListCreateRow
          createItem={createItem}
          trackingEventFailed="Create_Wallet_From_Search_Failed"
          trackingEventSuccess="Create_Wallet_From_Search_Success"
          onPress={handleCreateWallet}
        />
      )
    }

    const { token, tokenId, wallet, walletId } = item.item

    if (wallet != null) {
      return (
        <WalletListSwipeableCurrencyRow
          navigation={navigation}
          token={token}
          tokenId={tokenId}
          wallet={wallet}
        />
      )
    }
    if (walletId != null) {
      return (
        <WalletListSwipeableLoadingRow
          navigation={navigation}
          walletId={walletId}
        />
      )
    }
    return null
  })

  // True once the wallets have loaded, or if there were none to load. Until
  // then the list is still opening:
  const hasOpenedRef = React.useRef(false)
  if (
    !hasOpenedRef.current &&
    (sortedWalletList.length === 0
      ? account.activeWalletIds.length === 0
      : sortedWalletList.every(item => item.type !== 'loading'))
  ) {
    hasOpenedRef.current = true
  }
  const hasOpened = hasOpenedRef.current

  const content = React.useMemo<ListContent>(
    () => ({
      footer,
      hasOpened,
      header,
      rows: [...searchedWalletList, ...createWalletList],
      searching,
      searchText,
      sortedWalletList,
      sortOption
    }),
    [
      createWalletList,
      footer,
      hasOpened,
      header,
      searchedWalletList,
      searching,
      searchText,
      sortedWalletList,
      sortOption
    ]
  )

  const handleScroll = useSceneScrollHandler()

  const contentContainerStyle = useMemo(() => {
    return {
      paddingTop: insetStyle.paddingTop + theme.rem(0.5),
      paddingBottom: insetStyle.paddingBottom + theme.rem(0.5),
      paddingLeft: insetStyle.paddingLeft + theme.rem(0.5),
      paddingRight: insetStyle.paddingRight + theme.rem(0.5)
    }
  }, [
    insetStyle.paddingBottom,
    insetStyle.paddingLeft,
    insetStyle.paddingRight,
    insetStyle.paddingTop,
    theme
  ])

  return (
    <FadeOnChange value={content} shouldFade={shouldFadeContent}>
      {(content, fadeProps) => (
        <DrawnList
          content={content}
          contentContainerStyle={contentContainerStyle}
          fadeProps={fadeProps}
          refreshControl={refreshControl}
          renderItem={renderRow}
          onScroll={handleScroll}
        />
      )}
    </FadeOnChange>
  )
}

interface DrawnListProps
  extends Pick<
    React.ComponentProps<typeof AnimatedFlatList>,
    'contentContainerStyle' | 'onScroll' | 'refreshControl' | 'renderItem'
  > {
  content: ListContent
  fadeProps: FadeProps
}

// An animated list draws all its cells again each time it renders, so the
// start of a fade, which changes none of them, must not reach it:
const DrawnList = React.memo(function DrawnList(props: DrawnListProps) {
  const { content, fadeProps, ...rest } = props
  return (
    <AnimatedFlatList
      {...rest}
      {...fadeProps}
      data={content.rows}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      ListFooterComponent={content.footer}
      ListHeaderComponent={content.header}
      scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
    />
  )
})

/** Everything in the list that a fade has to change in one step. */
interface ListContent {
  footer: Props['footer']
  hasOpened: boolean
  header: Props['header']
  rows: Array<WalletListItem | WalletCreateItem>
  searching: boolean
  searchText: string
  sortedWalletList: WalletListItem[]
  sortOption: SortOption
}

/**
 * These go behind a fade: a search, a new sort order, a wallet that comes or
 * goes, a token that goes, and a wallet that loads after the list has opened.
 * It does not matter who made the change, so a wallet added on another device
 * fades the list as well.
 *
 * These never do, since syncing causes them all the time: rows that change
 * places, tokens that arrive, and wallets that load as the list opens.
 */
function shouldFadeContent(drawn: ListContent, next: ListContent): boolean {
  if (drawn.searching !== next.searching) return true
  if (drawn.sortOption !== next.sortOption) return true

  // A typed letter only counts if it changes the rows:
  if (
    drawn.searchText !== next.searchText &&
    (drawn.rows.length !== next.rows.length ||
      drawn.rows.some((row, i) => row.key !== next.rows[i].key))
  ) {
    return true
  }

  // Look for wallets and tokens that come or go:
  if (drawn.sortedWalletList === next.sortedWalletList) return false
  if (drawn.sortedWalletList.length === 0) {
    return drawn.hasOpened && next.sortedWalletList.length > 0
  }
  const oldIds = getListIds(drawn.sortedWalletList)
  const newIds = getListIds(next.sortedWalletList)
  return (
    [...oldIds.wallets].some(id => !newIds.wallets.has(id)) ||
    [...newIds.wallets].some(id => !oldIds.wallets.has(id)) ||
    [...oldIds.tokens].some(key => !newIds.tokens.has(key)) ||
    // A wallet that joined the open list takes another height once it loads:
    (drawn.hasOpened && [...oldIds.loading].some(id => !newIds.loading.has(id)))
  )
}

function getListIds(list: WalletListItem[]): {
  loading: Set<string>
  tokens: Set<string>
  wallets: Set<string>
} {
  const loading = new Set<string>()
  const tokens = new Set<string>()
  const wallets = new Set<string>()
  for (const item of list) {
    if (item.type === 'loading') {
      loading.add(item.walletId)
      wallets.add(item.walletId)
    } else {
      wallets.add(item.wallet.id)
      if (item.tokenId != null) tokens.add(item.key)
    }
  }
  return { loading, tokens, wallets }
}

export const WalletListSwipeable = React.memo(WalletListSwipeableComponent)
