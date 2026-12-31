import type { EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'
import { type ListRenderItem, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { FlatList } from 'react-native-gesture-handler'
import Animated from 'react-native-reanimated'

import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { useSelector } from '../../types/reactRedux'
import type { WalletListAssetItem, WalletListItem } from '../../types/types'
import { ModalButtons } from '../buttons/ModalButtons'
import { AnimatedHeight } from '../common/AnimatedHeight'
import { FadeOnChange } from '../common/FadeOnChange'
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
    addNewWallets([], sortedWalletList)
  )
  const newWalletItems = addNewWallets(walletItems, sortedWalletList)
  if (newWalletItems !== walletItems) setWalletItems(newWalletItems)

  const shownItems = React.useMemo<WalletListAssetItem[]>(
    () =>
      searchWalletList(newWalletItems, searchText).filter(
        (item): item is WalletListAssetItem => item.type === 'asset'
      ),
    [newWalletItems, searchText]
  )

  // The list prefers the height of all its rows, even while a search shows
  // fewer of them, so results do not move the sheet:
  const [listHeight, setListHeight] = React.useState<number | undefined>(
    newWalletItems.length === 0 ? 0 : undefined
  )
  const handleContentSizeChange = useHandler(
    (width: number, height: number) => {
      setListHeight(prev => Math.max(prev ?? 0, height))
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
          {(shownItems, { pointerEvents, style }) => (
            <Animated.View
              pointerEvents={pointerEvents}
              style={[styles.shrink, style]}
            >
              <FlatList
                data={shownItems}
                extraData={selectedIds}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                keyExtractor={keyExtractor}
                renderItem={renderRow}
                onContentSizeChange={handleContentSizeChange}
              />
            </Animated.View>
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

const keyExtractor = (item: WalletListAssetItem): string => item.key

const hasOtherRows = (
  a: WalletListAssetItem[],
  b: WalletListAssetItem[]
): boolean =>
  a.length !== b.length || a.some((item, i) => item.key !== b[i].key)

/**
 * Adds the mainnet wallets the list does not have yet. Returns the same list
 * if there are none.
 */
function addNewWallets(
  items: WalletListAssetItem[],
  sortedWalletList: WalletListItem[]
): WalletListAssetItem[] {
  const walletIds = new Set(items.map(item => item.wallet.id))
  const added = sortedWalletList.filter(
    (item): item is WalletListAssetItem =>
      item.type === 'asset' &&
      item.tokenId == null &&
      !walletIds.has(item.wallet.id)
  )
  return added.length === 0 ? items : [...items, ...added]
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
