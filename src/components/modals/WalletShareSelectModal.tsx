import type { EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'
import { type ListRenderItem, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { FlatList } from 'react-native-gesture-handler'
import Animated from 'react-native-reanimated'
import { useSafeAreaFrame } from 'react-native-safe-area-context'

import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { useSelector } from '../../types/reactRedux'
import type { WalletListAssetItem, WalletListItem } from '../../types/types'
import { ModalButtons } from '../buttons/ModalButtons'
import { AnimatedHeight } from '../common/AnimatedHeight'
import { FadeOnChange, type FadeProps } from '../common/FadeOnChange'
import { SearchIconAnimated } from '../icons/ThemedIcons'
import { WalletShareSelectRow } from '../rows/WalletShareSelectRow'
import { searchWalletList } from '../services/SortedWalletList'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { CLOSE_BUTTON_PADDING, SharePartyText } from '../text/SharePartyText'
import { ModalTitle } from '../themed/ModalParts'
import { SimpleTextInput } from '../themed/SimpleTextInput'
import { EdgeModal } from './EdgeModal'

interface Props {
  /** Resolves to the chosen wallets in list order, or undefined on cancel. */
  bridge: AirshipBridge<EdgeCurrencyWallet[] | undefined>
  /** Who the wallets are going to, '' when they gave no name. */
  counterpartyName: string
}

/**
 * Multi-select wallet picker. Sharing is per wallet, not per token, so token
 * rows are dropped and one row means one wallet.
 */
export const WalletShareSelectModal: React.FC<Props> = props => {
  const { bridge, counterpartyName } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const sortedWalletList = useSelector(state => state.sortedWalletList)
  const [searchText, setSearchText] = React.useState('')
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(
    () => new Set()
  )

  // Keep the wallets and the order we opened with, so no rate or balance
  // update can move a row under the user's finger. A wallet that finishes
  // loading goes at the end:
  const [walletItems, setWalletItems] = React.useState(() =>
    updateWallets([], sortedWalletList)
  )
  const newWalletItems = updateWallets(walletItems, sortedWalletList)
  if (newWalletItems !== walletItems) setWalletItems(newWalletItems)

  const foundItems = React.useMemo<WalletListAssetItem[]>(
    () =>
      searchWalletList(newWalletItems, searchText).filter(
        (item): item is WalletListAssetItem => item.type === 'asset'
      ),
    [newWalletItems, searchText]
  )

  // A typed letter that finds the same rows keeps the same list, so that
  // nothing draws again:
  const [lastItems, setLastItems] = React.useState(foundItems)
  const shownItems = hasOtherRows(lastItems, foundItems)
    ? foundItems
    : lastItems
  if (shownItems !== lastItems) setLastItems(shownItems)

  // The list prefers the height of all its rows, even while a search shows
  // fewer of them, so results do not move the sheet. The list reports a larger
  // height after each batch of rows, and nobody can see it grow past the
  // screen, so the height stops there:
  const { height: screenHeight } = useSafeAreaFrame()
  const [listHeight, setListHeight] = React.useState<number | undefined>(
    newWalletItems.length === 0 ? 0 : undefined
  )
  const handleContentSizeChange = useHandler(
    (width: number, height: number) => {
      setListHeight(prev => Math.max(prev ?? 0, Math.min(height, screenHeight)))
    }
  )

  const handleCancel = useHandler(() => {
    bridge.resolve(undefined)
  })
  const handleSearchClear = useHandler(() => {
    setSearchText('')
  })
  const handleToggle = useHandler((walletId: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(walletId)) next.delete(walletId)
      else next.add(walletId)
      return next
    })
  })
  const handleNext = useHandler(() => {
    // Resolve in list order, ignoring the search filter, so the next step
    // sees every selection even if the user searched between taps:
    const wallets: EdgeCurrencyWallet[] = []
    for (const item of walletItems) {
      if (selectedIds.has(item.wallet.id)) wallets.push(item.wallet)
    }
    bridge.resolve(wallets)
  })

  const renderRow: ListRenderItem<WalletListAssetItem> = useHandler(
    ({ item }) => (
      <WalletShareSelectRow
        wallet={item.wallet}
        selected={selectedIds.has(item.wallet.id)}
        onPress={handleToggle}
      />
    )
  )

  return (
    <EdgeModal
      bridge={bridge}
      title={
        <View style={styles.header}>
          <ModalTitle paddingRem={CLOSE_BUTTON_PADDING}>
            <SharePartyText
              template={lstrings.wallet_share_select_title_1s}
              name={counterpartyName}
              fallbackTemplate={lstrings.wallet_share_select_title}
            />
          </ModalTitle>
          <SimpleTextInput
            aroundRem={0.5}
            returnKeyType="search"
            placeholder={lstrings.search_wallets}
            onChangeText={setSearchText}
            onClear={handleSearchClear}
            value={searchText}
            iconComponent={SearchIconAnimated}
          />
        </View>
      }
      onCancel={handleCancel}
    >
      <AnimatedHeight height={listHeight} style={styles.shrink}>
        <FadeOnChange value={shownItems} shouldFade={hasOtherRows}>
          {(shownItems, fadeProps) => (
            <DrawnList
              fadeProps={fadeProps}
              items={shownItems}
              renderItem={renderRow}
              selectedIds={selectedIds}
              onContentSizeChange={handleContentSizeChange}
            />
          )}
        </FadeOnChange>
      </AnimatedHeight>
      <ModalButtons
        primary={{
          label: lstrings.string_next_capitalized,
          disabled: selectedIds.size === 0,
          onPress: handleNext
        }}
      />
    </EdgeModal>
  )
}

interface DrawnListProps {
  fadeProps: FadeProps
  items: WalletListAssetItem[]
  renderItem: ListRenderItem<WalletListAssetItem>
  selectedIds: Set<string>
  onContentSizeChange: (width: number, height: number) => void
}

// Typed letters and the steps of a fade only draw the rows again if one of
// these changes:
const DrawnList = React.memo(function DrawnList(props: DrawnListProps) {
  const { fadeProps, items, renderItem, selectedIds, onContentSizeChange } =
    props
  const theme = useTheme()
  const styles = getStyles(theme)

  return (
    <Animated.View
      pointerEvents={fadeProps.pointerEvents}
      style={[styles.shrink, fadeProps.style]}
    >
      <FlatList
        data={items}
        extraData={selectedIds}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
        onContentSizeChange={onContentSizeChange}
      />
    </Animated.View>
  )
})

const keyExtractor = (item: WalletListAssetItem): string => item.key

const hasOtherRows = (
  a: WalletListAssetItem[],
  b: WalletListAssetItem[]
): boolean =>
  a.length !== b.length || a.some((item, i) => item.wallet !== b[i].wallet)

/**
 * Adds the mainnet wallets the list does not have yet, and follows the wallets
 * whose object the core replaced. Returns the same list if there are none.
 */
function updateWallets(
  items: WalletListAssetItem[],
  sortedWalletList: WalletListItem[]
): WalletListAssetItem[] {
  const newItems = new Map<string, WalletListAssetItem>()
  for (const item of sortedWalletList) {
    if (item.type !== 'asset' || item.tokenId != null) continue
    newItems.set(item.wallet.id, item)
  }
  const out = items.map(item => {
    const newItem = newItems.get(item.wallet.id)
    newItems.delete(item.wallet.id)
    return newItem == null || newItem.wallet === item.wallet ? item : newItem
  })
  out.push(...newItems.values())
  return hasOtherRows(items, out) ? out : items
}

const getStyles = cacheStyles((theme: Theme) => ({
  header: {
    flexGrow: 1,
    flexShrink: 1
  },
  shrink: {
    // The keyboard leaves the list less room than it prefers:
    flexShrink: 1
  }
}))
