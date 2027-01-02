import type { EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'
import { View } from 'react-native'

import { useHandler } from '../../hooks/useHandler'
import { useWalletBalance } from '../../hooks/useWalletBalance'
import { useWalletName } from '../../hooks/useWalletName'
import { toLocaleDate } from '../../locales/intl'
import { lstrings } from '../../locales/strings'
import { useSelector } from '../../types/reactRedux'
import { triggerHaptic } from '../../util/haptic'
import {
  getStorageWalletName,
  type StorageWallet
} from '../../util/storageWallets'
import { EdgeCard } from '../cards/EdgeCard'
import { CrossFade } from '../common/CrossFade'
import { DEFAULT_ANIMATION_DURATION_MS } from '../common/EdgeAnim'
import { CryptoIcon } from '../icons/CryptoIcon'
import { CheckmarkCircleIcon, KeyOutlineIcon } from '../icons/ThemedIcons'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { CryptoText } from '../text/CryptoText'
import { FiatText } from '../text/FiatText'
import { IconDataRow } from './IconDataRow'

const ICON_SIZE_REM = 2

interface Props {
  wallet: EdgeCurrencyWallet
  selected: boolean
  onPress: (walletId: string) => void
}

/**
 * A wallet row for multi-select lists. The asset icon gives way to a green
 * checkmark while the row is selected. Shows balances but no exchange rate,
 * since the rate is noise when the question is "which wallets?".
 */
const WalletShareSelectRowComponent: React.FC<Props> = props => {
  const { wallet, selected, onPress } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const walletName = useWalletName(wallet)
  const hideBalance = useSelector(
    state => !state.ui.settings.isAccountBalanceVisible
  )
  const balance = useWalletBalance(wallet, null)
  const { currencyCode, pluginId } = wallet.currencyInfo

  return (
    <SelectRowLayout
      icon={
        <CryptoIcon
          pluginId={pluginId}
          tokenId={null}
          sizeRem={ICON_SIZE_REM}
        />
      }
      id={wallet.id}
      leftText={currencyCode}
      leftSubtext={walletName}
      rightText={
        <CryptoText
          wallet={wallet}
          tokenId={null}
          nativeAmount={balance}
          withSymbol
          hideBalance={hideBalance}
        />
      }
      rightSubText={
        <FiatText
          nativeCryptoAmount={balance}
          tokenId={null}
          currencyConfig={wallet.currencyConfig}
          hideBalance={hideBalance}
          autoPrecision={false}
          style={styles.fiatText}
        />
      }
      selected={selected}
      testID={`walletShareSelectRow_${walletName}_${currencyCode}`}
      onPress={onPress}
    />
  )
}

interface StorageProps {
  wallet: StorageWallet
  selected: boolean
  onPress: (key: string) => void
}

/**
 * The same row for a storage wallet, which has a date instead of a balance.
 */
const StorageShareSelectRowComponent: React.FC<StorageProps> = props => {
  const { wallet, selected, onPress } = props
  const { created, isNew, key } = wallet
  const theme = useTheme()
  const name = getStorageWalletName(wallet)

  return (
    <SelectRowLayout
      icon={
        <KeyOutlineIcon color={theme.icon} size={theme.rem(ICON_SIZE_REM)} />
      }
      id={key}
      leftText={name}
      leftSubtext={
        isNew
          ? lstrings.storage_share_new_date
          : created == null
          ? undefined
          : toLocaleDate(created)
      }
      rightText={isNew ? lstrings.storage_share_new : undefined}
      selected={selected}
      testID={`storageShareSelectRow_${name}`}
      onPress={onPress}
    />
  )
}

interface LayoutProps
  extends Pick<
    React.ComponentProps<typeof IconDataRow>,
    'leftText' | 'leftSubtext' | 'rightText' | 'rightSubText'
  > {
  /** Gives way to the check while the row is selected. */
  icon: React.ReactElement
  id: string
  selected: boolean
  testID: string
  onPress: (id: string) => void
}

const SelectRowLayout: React.FC<LayoutProps> = props => {
  const { icon, id, selected, testID, onPress, ...rest } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const handlePress = useHandler(() => {
    triggerHaptic('impactLight')
    onPress(id)
  })

  return (
    <EdgeCard onPress={handlePress} testID={testID}>
      <IconDataRow
        {...rest}
        icon={
          <View style={styles.iconContainer}>
            <CrossFade
              activeKey={selected ? 'check' : 'asset'}
              duration={DEFAULT_ANIMATION_DURATION_MS}
            >
              <React.Fragment key="asset">{icon}</React.Fragment>
              <CheckmarkCircleIcon
                key="check"
                size={theme.rem(ICON_SIZE_REM)}
                color={theme.positiveText}
              />
            </CrossFade>
          </View>
        }
        marginRem={0.25}
      />
    </EdgeCard>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  iconContainer: {
    width: theme.rem(ICON_SIZE_REM),
    height: theme.rem(ICON_SIZE_REM)
  },
  fiatText: {
    fontSize: theme.rem(0.75),
    color: theme.secondaryText
  }
}))

export const WalletShareSelectRow = React.memo(WalletShareSelectRowComponent)
export const StorageShareSelectRow = React.memo(StorageShareSelectRowComponent)
