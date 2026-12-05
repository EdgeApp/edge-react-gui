import type { EdgeCurrencyWallet, EdgeToken, EdgeTokenId } from 'edge-core-js'
import * as React from 'react'
import type { SharedValue } from 'react-native-reanimated'

import { checkAndShowLightBackupModal } from '../../actions/BackupModalActions'
import { selectWalletToken } from '../../actions/WalletActions'
import { Fontello } from '../../assets/vector/index'
import { useHandler } from '../../hooks/useHandler'
import { useWalletName } from '../../hooks/useWalletName'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type {
  NavigationBase,
  WalletsTabSceneProps
} from '../../types/routerTypes'
import { EdgeTouchableOpacity } from '../common/EdgeTouchableOpacity'
import { SwipeableRowIcon } from '../icons/SwipeableRowIcon'
import { WalletListMenuModal } from '../modals/WalletListMenuModal'
import { Airship, showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { UnscaledText } from '../text/UnscaledText'
import { type SwipableRowRef, SwipeableRow } from '../themed/SwipeableRow'
import {
  getDisplayCurrencyCode,
  resolveRowToken,
  WalletListCurrencyRow,
  walletRowTestId
} from '../themed/WalletListCurrencyRow'

interface Props {
  navigation: WalletsTabSceneProps<'walletList'>['navigation']
  token?: EdgeToken
  tokenId: EdgeTokenId
  wallet: EdgeCurrencyWallet
}

const THREE_DOTS = '...'
/**
 * A row on the wallet list scene,
 * which can be swiped to reveal or activate various options.
 */
const WalletListSwipeableCurrencyRowComponent: React.FC<Props> = props => {
  const { navigation, token, tokenId, wallet } = props

  const rowRef = React.useRef<SwipableRowRef>(null)
  const dispatch = useDispatch()
  const theme = useTheme()
  const styles = getStyles(theme)

  const account = useSelector(state => state.core.account)

  // The row's testID is built once, here, and handed to the row. The swipe
  // actions' testIDs extend it, so a UI test can open one row's actions:
  const rowTestId = walletRowTestId(
    useWalletName(wallet),
    getDisplayCurrencyCode(
      wallet.currencyInfo,
      resolveRowToken(wallet, tokenId, token)
    )
  )

  // callbacks -----------------------------------------------------------

  // Helper methods:
  const closeRow = (): NodeJS.Timeout =>
    setTimeout(() => {
      if (rowRef.current != null) rowRef.current.close()
    }, 150)

  const handleMenu = useHandler(() => {
    closeRow()
    Airship.show(bridge => (
      <WalletListMenuModal
        bridge={bridge}
        tokenId={tokenId}
        navigation={navigation}
        walletId={wallet.id}
      />
    )).catch((err: unknown) => {
      showError(err)
    })
  })

  const handleRequest = useHandler(() => {
    closeRow()
    if (!checkAndShowLightBackupModal(account, navigation as NavigationBase)) {
      dispatch(
        selectWalletToken({
          navigation: navigation as NavigationBase,
          walletId: wallet.id,
          tokenId,
          alwaysActivate: true
        })
      )
        .then(activated => {
          if (activated) {
            navigation.navigate('request', { tokenId, walletId: wallet.id })
          }
        })
        .catch((err: unknown) => {
          showError(err)
        })
    }
  })

  const handleSelect = useHandler(() => {
    closeRow()
    dispatch(
      selectWalletToken({
        navigation: navigation as NavigationBase,
        walletId: wallet.id,
        tokenId,
        alwaysActivate: true
      })
    )
      .then(async activated => {
        if (activated) {
          navigation.navigate('walletDetails', {
            tokenId,
            walletId: wallet.id
          })
        }
      })
      .catch((err: unknown) => {
        showError(err)
      })
  })

  const handleSend = useHandler(() => {
    closeRow()
    dispatch(
      selectWalletToken({
        navigation: navigation as NavigationBase,
        walletId: wallet.id,
        tokenId,
        alwaysActivate: true
      })
    )
      .then(activated => {
        if (activated) {
          navigation.navigate('send2', {
            walletId: wallet.id,
            tokenId,
            openCamera: true,
            hiddenFeaturesMap: {
              scamWarning: false
            }
          })
        }
      })
      .catch((err: unknown) => {
        showError(err)
      })
  })

  // rendering -----------------------------------------------------------

  const iconWidth = theme.rem(2.5)

  const renderRequestUnderlay = (
    isActive: SharedValue<boolean>
  ): React.ReactElement => (
    <>
      <EdgeTouchableOpacity
        style={styles.menuButton}
        testID={`${rowTestId}.request.menu`}
        onPress={handleMenu}
      >
        <UnscaledText style={styles.menuIcon}>{THREE_DOTS}</UnscaledText>
      </EdgeTouchableOpacity>
      <EdgeTouchableOpacity
        style={styles.requestUnderlay}
        testID={`${rowTestId}.request`}
        onPress={handleRequest}
      >
        <SwipeableRowIcon isActive={isActive} minWidth={iconWidth}>
          <Fontello name="request" color={theme.icon} size={theme.rem(1)} />
        </SwipeableRowIcon>
      </EdgeTouchableOpacity>
    </>
  )

  const renderSendUnderlay = (
    isActive: SharedValue<boolean>
  ): React.ReactElement => (
    <>
      <EdgeTouchableOpacity
        style={styles.sendUnderlay}
        testID={`${rowTestId}.send`}
        onPress={handleSend}
      >
        <SwipeableRowIcon isActive={isActive} minWidth={iconWidth}>
          <Fontello name="send" color={theme.icon} size={theme.rem(1)} />
        </SwipeableRowIcon>
      </EdgeTouchableOpacity>
      <EdgeTouchableOpacity
        style={styles.menuButton}
        testID={`${rowTestId}.send.menu`}
        onPress={handleMenu}
      >
        <UnscaledText style={styles.menuIcon}>{THREE_DOTS}</UnscaledText>
      </EdgeTouchableOpacity>
    </>
  )

  const slopOpts = React.useMemo(
    () => ({
      right: -theme.rem(1.5)
    }),
    [theme]
  )

  return (
    <SwipeableRow
      ref={rowRef}
      leftDetent={theme.rem(5)}
      leftThreshold={theme.rem(7.5)}
      renderLeft={renderRequestUnderlay}
      renderRight={renderSendUnderlay}
      rightDetent={theme.rem(5)}
      rightThreshold={theme.rem(7.5)}
      onLeftSwipe={handleRequest}
      onRightSwipe={handleSend}
      slopOpts={slopOpts}
    >
      <WalletListCurrencyRow
        testID={rowTestId}
        token={token}
        tokenId={tokenId}
        wallet={wallet}
        onLongPress={handleMenu}
        onPress={handleSelect}
      />
    </SwipeableRow>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  menuButton: {
    backgroundColor: theme.sliderTabMore,
    width: theme.rem(2.5),
    alignItems: 'center',
    justifyContent: 'center'
  },
  menuIcon: {
    fontFamily: theme.fontFaceDefault,
    fontSize: theme.rem(1.25),
    color: theme.icon
  },
  requestUnderlay: {
    backgroundColor: theme.sliderTabRequest,
    flexDirection: 'row',
    flexGrow: 1
  },
  sendUnderlay: {
    backgroundColor: theme.sliderTabSend,
    flexDirection: 'row',
    flexGrow: 1,
    justifyContent: 'flex-end'
  }
}))

export const WalletListSwipeableCurrencyRow = React.memo(
  WalletListSwipeableCurrencyRowComponent
)
