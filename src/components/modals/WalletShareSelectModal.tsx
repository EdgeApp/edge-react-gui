import type { EdgeAccount, EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'
import { Keyboard, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { sprintf } from 'sprintf-js'

import {
  createWallet,
  getUniqueWalletName
} from '../../actions/CreateWalletActions'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import {
  getCreateWalletList,
  type MainWalletCreateItem,
  splitCreateWalletItems
} from '../../selectors/getCreateWalletList'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type { WalletListAssetItem, WalletListItem } from '../../types/types'
import { snooze } from '../../util/utils'
import { ModalButtons } from '../buttons/ModalButtons'
import { SearchIconAnimated } from '../icons/ThemedIcons'
import { ShareWalletList } from '../rows/ShareWalletList'
import { WalletShareSelectRow } from '../rows/WalletShareSelectRow'
import { showError } from '../services/AirshipInstance'
import { searchWalletList } from '../services/SortedWalletList'
import { CLOSE_BUTTON_PADDING, SharePartyText } from '../text/SharePartyText'
import { Paragraph } from '../themed/EdgeText'
import { ModalTitle } from '../themed/ModalParts'
import { SimpleTextInput } from '../themed/SimpleTextInput'
import { fadeOutTime, showFullScreenSpinner } from './AirshipFullScreenSpinner'
import { EdgeModal } from './EdgeModal'

interface Props {
  /** Resolves to the chosen wallets in list order, or undefined on cancel. */
  bridge: AirshipBridge<EdgeCurrencyWallet[] | undefined>
  account: EdgeAccount
  /** Who the wallets are going to, '' when they gave no name. */
  counterpartyName: string
  /** Offer only this type of wallet, and a way to create one. */
  walletType?: string
}

/**
 * Multi-select wallet picker. Sharing is per wallet, not per token, so token
 * rows are dropped and one row means one wallet.
 */
export const WalletShareSelectModal: React.FC<Props> = props => {
  const { bridge, account, counterpartyName, walletType } = props
  const dispatch = useDispatch()

  const defaultIsoFiat = useSelector(state => state.ui.settings.defaultIsoFiat)
  const sortedWalletList = useSelector(state => state.sortedWalletList)
  const [searchText, setSearchText] = React.useState('')
  const [selectedIds, setSelectedIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  )

  // What we offer stays the same while the sheet is open:
  const [{ createItem, currencyName, isEmpty }] = React.useState(() =>
    getTypeOptions(account, walletType)
  )

  // The wallets the user created here, which stay at the end of the list:
  const [createdItems, setCreatedItems] = React.useState<WalletListAssetItem[]>(
    []
  )
  const [isCreating, setIsCreating] = React.useState(false)
  const createdIds = React.useMemo(
    () => new Set(createdItems.map(item => item.key)),
    [createdItems]
  )

  // Keep the wallets and the order we opened with, so no rate or balance
  // update can move a row under the user's finger. A wallet that finishes
  // loading goes at the end. While we create one, the list stays as it is,
  // since the new wallet loads before it is time to show it:
  const [loadedItems, setLoadedItems] = React.useState(() =>
    addNewWallets([], sortedWalletList, createdIds, walletType)
  )
  const newLoadedItems = isCreating
    ? loadedItems
    : addNewWallets(loadedItems, sortedWalletList, createdIds, walletType)
  if (newLoadedItems !== loadedItems) setLoadedItems(newLoadedItems)

  const walletItems = React.useMemo(
    () => [...newLoadedItems, ...createdItems],
    [createdItems, newLoadedItems]
  )
  const shownItems = React.useMemo(
    () =>
      searchWalletList(walletItems, searchText).filter(
        (item): item is WalletListAssetItem => item.type === 'asset'
      ),
    [searchText, walletItems]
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
    bridge.resolve(
      walletItems
        .filter(item => selectedIds.has(item.key))
        .map(item => item.wallet)
    )
  })

  const handleCreate = useHandler(async () => {
    if (createItem == null || isCreating) return
    const { keyOptions, pluginId, walletType } = createItem

    // A search could hide the new row:
    Keyboard.dismiss()
    setSearchText('')
    setIsCreating(true)
    try {
      const wallet = await showFullScreenSpinner(
        lstrings.wallet_list_modal_creating_wallet,
        dispatch(
          createWallet(account, {
            fiatCurrencyCode: defaultIsoFiat,
            keyOptions,
            name: getUniqueWalletName(account, pluginId),
            walletType
          })
        )
      )
      // Nobody can see the row move in until the spinner is gone:
      await snooze(fadeOutTime)
      setCreatedItems(prev => [
        ...prev,
        { type: 'asset', key: wallet.id, tokenId: null, wallet }
      ])
      setSelectedIds(prev => new Set([...prev, wallet.id]))
    } catch (error: unknown) {
      showError(error)
    }
    setIsCreating(false)
  })

  const renderRow = useHandler(
    (item: WalletListAssetItem, selected: boolean) => (
      <WalletShareSelectRow
        wallet={item.wallet}
        selected={selected}
        onPress={handleToggle}
      />
    )
  )

  const title = (
    <ModalTitle paddingRem={CLOSE_BUTTON_PADDING}>
      <SharePartyText
        template={lstrings.wallet_share_select_title_1s}
        name={counterpartyName}
        fallbackTemplate={lstrings.wallet_share_select_title}
      />
    </ModalTitle>
  )

  if (isEmpty) {
    return (
      <EdgeModal bridge={bridge} title={title} onCancel={handleCancel}>
        <Paragraph>
          {sprintf(lstrings.wallet_share_select_empty_1s, currencyName)}
        </Paragraph>
        <ModalButtons
          primary={{ label: lstrings.string_ok, onPress: handleCancel }}
        />
      </EdgeModal>
    )
  }

  return (
    <EdgeModal
      bridge={bridge}
      title={
        <View style={headerStyle}>
          {title}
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
      <ShareWalletList
        rows={shownItems}
        createdKeys={createdIds}
        selectedKeys={selectedIds}
        searchText={searchText}
        renderRow={renderRow}
        createTitle={
          createItem == null
            ? undefined
            : sprintf(lstrings.wallet_share_select_create_1s, currencyName)
        }
        onCreate={handleCreate}
      />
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

interface TypeOptions {
  /** Missing if the app does not create this type of wallet in a sheet. */
  createItem?: MainWalletCreateItem
  currencyName: string
  /** True if there is nothing to share, and no way to create it. */
  isEmpty: boolean
}

function getTypeOptions(
  account: EdgeAccount,
  walletType: string | undefined
): TypeOptions {
  if (walletType == null) return { currencyName: '', isEmpty: false }

  const currencyInfo = Object.values(account.currencyConfig)
    .map(config => config.currencyInfo)
    .find(info => info.walletType === walletType)
  const [createItem] =
    currencyInfo == null
      ? []
      : splitCreateWalletItems(
          getCreateWalletList(account, {
            allowedAssets: [{ pluginId: currencyInfo.pluginId, tokenId: null }],
            disableLegacy: true,
            filterActivation: true
          })
        ).newWalletItems

  // This counts the wallets that are still loading:
  const activeIds = new Set(account.activeWalletIds)
  const hasWallets = account.allKeys.some(
    info => info.type === walletType && activeIds.has(info.id)
  )
  return {
    createItem,
    currencyName: currencyInfo?.displayName ?? walletType,
    isEmpty: createItem == null && !hasWallets
  }
}

/**
 * Adds the mainnet wallets the list does not have yet. Returns the same list
 * if there are none.
 */
function addNewWallets(
  items: WalletListAssetItem[],
  sortedWalletList: WalletListItem[],
  createdIds: ReadonlySet<string>,
  walletType: string | undefined
): WalletListAssetItem[] {
  const walletIds = new Set(items.map(item => item.key))
  const added = sortedWalletList.filter(
    (item): item is WalletListAssetItem =>
      item.type === 'asset' &&
      item.tokenId == null &&
      (walletType == null ||
        item.wallet.currencyInfo.walletType === walletType) &&
      !walletIds.has(item.key) &&
      !createdIds.has(item.key)
  )
  return added.length === 0 ? items : [...items, ...added]
}

const headerStyle = { flexGrow: 1, flexShrink: 1 } as const
