import * as React from 'react'
import { View } from 'react-native'
import Ionicon from 'react-native-vector-icons/Ionicons'

import { startWalletShare } from '../../actions/WalletShareActions'
import { Fontello } from '../../assets/vector/index'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type { NavigationBase } from '../../types/routerTypes'
import { BalanceCard } from '../cards/BalanceCard'
import { type Anim, EdgeAnim, fadeInUp40, fadeInUp60 } from '../common/EdgeAnim'
import { EdgeTouchableOpacity } from '../common/EdgeTouchableOpacity'
import { SectionHeader } from '../common/SectionHeader'
import { ShareIcon } from '../icons/ThemedIcons'
import { showError } from '../services/AirshipInstance'
import {
  cacheStyles,
  type Theme,
  type ThemeProps,
  useTheme,
  withTheme
} from '../services/ThemeContext'

interface OwnProps {
  navigation: NavigationBase
  /** Turns true once the scene has opened, which ends the enter animations. */
  hasOpened: React.RefObject<boolean>
  searching: boolean
  openSortModal: () => void
}

type Props = OwnProps & ThemeProps

export class WalletListHeaderComponent extends React.PureComponent<Props> {
  render(): React.ReactElement {
    const { hasOpened, navigation, searching, theme } = this.props
    const styles = getStyles(theme)

    const addSortButtons = (
      <View key="defaultButtons" style={styles.buttonsContainer}>
        <ShareButton />
        <EdgeTouchableOpacity
          accessible={false}
          style={styles.addButton}
          onPress={() => {
            navigation.push('createWalletSelectCrypto', {})
          }}
        >
          <Ionicon
            testID="addButton"
            accessibilityHint={lstrings.wallet_list_add_wallet}
            color={theme.iconTappable}
            name="add"
            size={theme.rem(1.5)}
          />
        </EdgeTouchableOpacity>
        <EdgeTouchableOpacity
          accessible={false}
          onPress={this.props.openSortModal}
        >
          <Fontello
            testID="sortButton"
            accessibilityHint={lstrings.sort_wallets_hint}
            color={theme.iconTappable}
            name="sort"
            size={theme.rem(1.5)}
          />
        </EdgeTouchableOpacity>
      </View>
    )

    return (
      <>
        {searching ? null : (
          <OpeningAnim enter={fadeInUp60} hasOpened={hasOpened}>
            <BalanceCard navigation={navigation} />
          </OpeningAnim>
        )}
        {searching ? null : (
          <OpeningAnim enter={fadeInUp40} hasOpened={hasOpened}>
            <SectionHeader
              leftTitle={lstrings.title_wallets}
              rightNode={addSortButtons}
            />
          </OpeningAnim>
        )}
      </>
    )
  }
}

/**
 * Plays an enter animation as the scene opens. The header also comes back
 * after a search or a manual sort, and then it fades in with its list.
 */
const OpeningAnim: React.FC<{
  children: React.ReactNode
  enter: Anim
  hasOpened: React.RefObject<boolean>
}> = props => {
  const { children, enter, hasOpened } = props
  const [disableAnimation] = React.useState(() => hasOpened.current)
  return (
    <EdgeAnim disableAnimation={disableAnimation} enter={enter}>
      {children}
    </EdgeAnim>
  )
}

/**
 * Opens the wallet-sharing chooser. Its own component so the class above
 * stays hook-free.
 */
const ShareButton: React.FC = (): React.ReactElement => {
  const theme = useTheme()
  const styles = getStyles(theme)
  const account = useSelector(state => state.core.account)
  const dispatch = useDispatch()

  const handlePress = useHandler(() => {
    startWalletShare(account, dispatch).catch((error: unknown) => {
      showError(error)
    })
  })

  return (
    <EdgeTouchableOpacity
      accessibilityHint={lstrings.wallet_share_button_hint}
      style={styles.shareButton}
      testID="shareButton"
      onPress={handlePress}
    >
      <ShareIcon color={theme.iconTappable} size={theme.rem(1.5)} />
    </EdgeTouchableOpacity>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  buttonsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center'
  },
  addButton: {
    marginRight: theme.rem(0.5)
  },
  shareButton: {
    marginRight: theme.rem(0.5)
  }
}))

export const WalletListHeader = withTheme(WalletListHeaderComponent)
