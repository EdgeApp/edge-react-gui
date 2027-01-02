import type { EdgeCurrencyWallet, EdgeWalletShareMode } from 'edge-core-js'
import * as React from 'react'
import { View } from 'react-native'

import { useWalletName } from '../../hooks/useWalletName'
import { lstrings } from '../../locales/strings'
import {
  getStorageTypeNames,
  getStorageWalletName,
  type StorageWallet
} from '../../util/storageWallets'
import { CryptoIcon } from '../icons/CryptoIcon'
import { KeyOutlineIcon } from '../icons/ThemedIcons'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from '../themed/EdgeText'
import { WalletShareTokenRows } from './WalletShareTokenRows'

const ICON_SIZE_REM = 2

/** One currency wallet in a share, and what the recipient may do with it. */
export interface CurrencyShareEntry {
  wallet: EdgeCurrencyWallet
  mode: EdgeWalletShareMode
}

/** One wallet in a share. Storage wallets always go with full access. */
export type WalletShareEntry =
  | CurrencyShareEntry
  | { storageWallet: StorageWallet }

export const getShareEntryKey = (entry: WalletShareEntry): string =>
  'wallet' in entry ? entry.wallet.id : entry.storageWallet.key

interface Props {
  entry: WalletShareEntry
  /** Suppress the divider under the last row. */
  isLast?: boolean
}

/**
 * A flat, non-interactive wallet row with its share mode on the right, and
 * the wallet's tokens indented beneath it. "Spend" is called out in the
 * warning color because it lets the recipient move the funds; "View only"
 * stays quiet.
 */
const WalletShareSummaryRowComponent: React.FC<Props> = props => {
  const { entry, isLast = false } = props

  return 'wallet' in entry ? (
    <CurrencyRow wallet={entry.wallet} mode={entry.mode} isLast={isLast} />
  ) : (
    <StorageRow wallet={entry.storageWallet} isLast={isLast} />
  )
}

const CurrencyRow: React.FC<
  CurrencyShareEntry & { isLast: boolean }
> = props => {
  const { wallet, mode, isLast } = props
  const walletName = useWalletName(wallet)
  const { currencyCode, pluginId } = wallet.currencyInfo

  return (
    <SummaryRowLayout
      icon={
        <CryptoIcon
          pluginId={pluginId}
          tokenId={null}
          sizeRem={ICON_SIZE_REM}
        />
      }
      title={currencyCode}
      subtitle={walletName}
      access={
        mode === 'spend'
          ? lstrings.wallet_share_mode_spend
          : lstrings.wallet_share_mode_view_only
      }
      canSpend={mode === 'spend'}
      isLast={isLast}
    >
      <WalletShareTokenRows wallet={wallet} />
    </SummaryRowLayout>
  )
}

const StorageRow: React.FC<{
  wallet: StorageWallet
  isLast: boolean
}> = props => {
  const { wallet, isLast } = props
  const theme = useTheme()

  return (
    <SummaryRowLayout
      icon={
        <KeyOutlineIcon color={theme.icon} size={theme.rem(ICON_SIZE_REM)} />
      }
      title={getStorageWalletName(wallet)}
      subtitle={getStorageTypeNames(wallet.walletType).title}
      access={lstrings.storage_share_full_access}
      canSpend
      isLast={isLast}
    />
  )
}

interface LayoutProps {
  icon: React.ReactNode
  title: string
  subtitle: string
  access: string
  /** Calls out the access in the warning color. */
  canSpend: boolean
  isLast: boolean
  /** Goes beneath the row. */
  children?: React.ReactNode
}

const SummaryRowLayout: React.FC<LayoutProps> = props => {
  const { access, canSpend, children, icon, isLast, subtitle, title } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  return (
    <View style={isLast ? styles.containerLast : styles.container}>
      <View style={styles.row}>
        {icon}
        <View style={styles.textColumn}>
          <EdgeText style={styles.currencyCode}>{title}</EdgeText>
          <EdgeText style={styles.walletName}>{subtitle}</EdgeText>
        </View>
        <EdgeText style={canSpend ? styles.modeSpend : styles.modeView}>
          {access}
        </EdgeText>
      </View>
      {children}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => {
  const container = {
    paddingVertical: theme.rem(0.75),
    marginHorizontal: theme.rem(0.5),
    borderBottomWidth: theme.thinLineWidth,
    borderBottomColor: theme.lineDivider
  }
  return {
    container,
    containerLast: { ...container, borderBottomWidth: 0 },
    row: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const
    },
    textColumn: {
      flexGrow: 1,
      flexShrink: 1,
      marginLeft: theme.rem(0.5),
      marginRight: theme.rem(0.5)
    },
    currencyCode: {
      fontFamily: theme.fontFaceMedium
    },
    walletName: {
      fontSize: theme.rem(0.75),
      color: theme.secondaryText
    },
    modeView: {
      fontSize: theme.rem(0.75),
      color: theme.secondaryText
    },
    modeSpend: {
      fontSize: theme.rem(0.75),
      fontFamily: theme.fontFaceMedium,
      color: theme.warningText
    }
  }
})

export const WalletShareSummaryRow = React.memo(WalletShareSummaryRowComponent)
