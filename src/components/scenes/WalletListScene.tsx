import * as React from 'react'
import { View } from 'react-native'

import { updateWalletsSort } from '../../actions/WalletListActions'
import { useBackButtonToast } from '../../hooks/useBackButtonToast'
import { useHandler } from '../../hooks/useHandler'
import { useWatch } from '../../hooks/useWatch'
import { lstrings } from '../../locales/strings'
import {
  type FooterRender,
  useSceneFooterState
} from '../../state/SceneFooterState'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type {
  NavigationBase,
  WalletsTabSceneProps
} from '../../types/routerTypes'
import { EdgeButton } from '../buttons/EdgeButton'
import { SceneButtons } from '../buttons/SceneButtons'
import { CrossFade } from '../common/CrossFade'
import { SceneWrapper } from '../common/SceneWrapper'
import {
  WalletListModal,
  type WalletListResult
} from '../modals/WalletListModal'
import {
  type SortOption,
  WalletListSortModal
} from '../modals/WalletListSortModal'
import { AccountSyncBar } from '../progress-indicators/AccountSyncBar'
import { Airship, showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { SceneFooterWrapper } from '../themed/SceneFooterWrapper'
import { SearchFooter } from '../themed/SearchFooter'
import { WalletListHeader } from '../themed/WalletListHeader'
import { WalletListSortable } from '../themed/WalletListSortable'
import { WalletListSwipeable } from '../themed/WalletListSwipeable'

interface Props extends WalletsTabSceneProps<'walletList'> {}

export const WalletListScene: React.FC<Props> = props => {
  const { navigation } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const dispatch = useDispatch()

  const [sorting, setSorting] = React.useState(false)
  const [isSearching, setIsSearching] = React.useState(false)
  const [searchText, setSearchText] = React.useState('')
  const [footerHeight, setFooterHeight] = React.useState<number | undefined>()

  const sortOption = useSelector(state => state.ui.settings.walletsSort)

  const account = useSelector(state => state.core.account)
  const currencyWallets = useWatch(account, 'currencyWallets')
  const allKeys = useWatch(account, 'allKeys') ?? []
  const hasRestoreWallets =
    allKeys.filter(key => key.archived || key.deleted).length > 0

  const setKeepOpen = useSceneFooterState(state => state.setKeepOpen)

  useBackButtonToast()

  //
  // Handlers
  //

  const handleSort = useHandler(() => {
    Airship.show<SortOption>(bridge => (
      <WalletListSortModal sortOption={sortOption} bridge={bridge} />
    ))
      .then(sort => {
        if (sort == null) return
        if (sort !== sortOption) dispatch(updateWalletsSort(sort))
        if (sort === 'manual') {
          setKeepOpen(true)
          setSorting(true)
        }
      })
      .catch((error: unknown) => {
        showError(error)
      })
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

  const handlePressDone = useHandler(() => {
    setSorting(false)
  })

  const handlePressRestoreWallets = useHandler(() => {
    navigation.navigate('walletRestore')
  })

  const handlePressAddWallets = useHandler(() => {
    navigation.navigate('createWalletSelectCrypto', {})
  })

  const tokenSupportingWalletIds = React.useMemo(() => {
    const walletIds: string[] = []
    for (const wallet of Object.values(currencyWallets)) {
      if (Object.keys(wallet.currencyConfig.builtinTokens).length > 0) {
        walletIds.push(wallet.id)
      }
    }
    return walletIds
  }, [currencyWallets])

  const handlePressAddEditToken = useHandler(async () => {
    const walletListResult = await Airship.show<WalletListResult>(bridge => (
      <WalletListModal
        bridge={bridge}
        navigation={props.navigation as NavigationBase}
        headerTitle={lstrings.choose_custom_token_wallet}
        allowedWalletIds={tokenSupportingWalletIds}
      />
    ))
    if (walletListResult?.type === 'wallet') {
      const { walletId } = walletListResult
      navigation.navigate('editToken', {
        walletId
      })
    }
  })

  const handleFooterLayoutHeight = useHandler((height: number) => {
    setFooterHeight(height)
  })

  //
  // Renders
  //

  const renderHeader = React.useMemo(() => {
    return (
      <WalletListHeader
        navigation={navigation as NavigationBase}
        sorting={sorting}
        searching={isSearching}
        openSortModal={handleSort}
      />
    )
  }, [handleSort, navigation, isSearching, sorting])

  const renderListFooter = React.useMemo(() => {
    if (isSearching && tokenSupportingWalletIds.length > 0) {
      return (
        <SceneButtons
          primary={{
            label: lstrings.wallet_list_add_wallet,
            onPress: handlePressAddWallets,
            testID: 'walletList.addWalletButton'
          }}
          secondary={{
            label: lstrings.add_custom_token,
            onPress: handlePressAddEditToken,
            testID: 'walletList.addCustomTokenButton'
          }}
        />
      )
    }
    if (!isSearching && hasRestoreWallets) {
      return (
        <SceneButtons
          primary={{
            label: lstrings.wallet_list_add_wallet,
            onPress: handlePressAddWallets,
            testID: 'walletList.addWalletButton'
          }}
          secondary={{
            label: lstrings.restore_wallets_modal_title,
            onPress: handlePressRestoreWallets,
            testID: 'walletList.restoreWalletsButton'
          }}
        />
      )
    }
    return (
      <SceneButtons
        secondary={{
          label: lstrings.wallet_list_add_wallet,
          onPress: handlePressAddWallets,
          testID: 'walletList.addWalletButton'
        }}
      />
    )
  }, [
    isSearching,
    tokenSupportingWalletIds.length,
    hasRestoreWallets,
    handlePressAddWallets,
    handlePressAddEditToken,
    handlePressRestoreWallets
  ])

  const renderFooter: FooterRender = React.useCallback(
    sceneWrapperInfo => {
      const key = 'WalletListScene-SearchFooter'
      return sorting ? (
        <SceneFooterWrapper
          key={key}
          noBackgroundBlur
          sceneWrapperInfo={sceneWrapperInfo}
          onLayoutHeight={handleFooterLayoutHeight}
        >
          <View style={styles.sortFooterContainer}>
            <EdgeButton
              key="doneButton"
              mini
              type="primary"
              label={lstrings.string_done_cap}
              onPress={handlePressDone}
              testID="walletList.sortDoneButton"
            />
          </View>
        </SceneFooterWrapper>
      ) : (
        <SearchFooter
          testID="walletList.searchFooter"
          name={key}
          placeholder={lstrings.wallet_list_wallet_search}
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
      handlePressDone,
      handleStartSearching,
      isSearching,
      searchText,
      sorting,
      styles.sortFooterContainer
    ]
  )

  return (
    <SceneWrapper
      avoidKeyboard
      footerHeight={footerHeight}
      hasTabs
      hasNotifications
      renderFooter={renderFooter}
    >
      {({ insetStyle, undoInsetStyle }) => (
        <>
          <AccountSyncBar />
          <View style={[styles.listStack, undoInsetStyle]}>
            <CrossFade activeKey={sorting ? 'sortList' : 'fullList'}>
              <WalletListSwipeable
                key="fullList"
                header={renderHeader}
                footer={renderListFooter}
                navigation={navigation}
                insetStyle={insetStyle}
                searching={isSearching}
                searchText={searchText}
              />
              <WalletListSortable insetStyle={insetStyle} key="sortList" />
            </CrossFade>
          </View>
        </>
      )}
    </SceneWrapper>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  sortFooterContainer: {
    padding: theme.rem(0.5),
    flexDirection: 'column',
    alignItems: 'center'
  },
  // The two lists are stacked vertically on top of each other:
  listStack: {
    flexGrow: 1
  },
  listSpinner: {
    flexGrow: 1,
    alignSelf: 'center'
  }
}))
