import type { EdgeCurrencyWallet } from 'edge-core-js'
import * as React from 'react'
import { type ListRenderItem, Switch, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { FlatList } from 'react-native-gesture-handler'
import { sprintf } from 'sprintf-js'

import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useHandler } from '../../hooks/useHandler'
import { useWalletName } from '../../hooks/useWalletName'
import { lstrings } from '../../locales/strings'
import { ModalButtons } from '../buttons/ModalButtons'
import { EdgeCard } from '../cards/EdgeCard'
import { CryptoIcon } from '../icons/CryptoIcon'
import type { WalletShareEntry } from '../rows/WalletShareSummaryRow'
import { WalletShareTokenRows } from '../rows/WalletShareTokenRows'
import { Airship, showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText, Paragraph } from '../themed/EdgeText'
import { ButtonsModal } from './ButtonsModal'
import { EdgeModal } from './EdgeModal'

interface Props {
  /** Resolves to one entry per wallet, in the given order, or undefined. */
  bridge: AirshipBridge<WalletShareEntry[] | undefined>
  wallets: EdgeCurrencyWallet[]
}

/**
 * Why a wallet's spend toggle is pinned, if it is.
 *
 * - `spendOnly`: the currency needs a private key just to sync (Monero and
 *   friends), so view-only sharing is impossible.
 * - `viewOnlySource`: this account holds the wallet view-only itself, so it
 *   has no spend keys to hand out.
 */
type Pin = 'spendOnly' | 'viewOnlySource' | undefined

function pinFor(wallet: EdgeCurrencyWallet): Pin {
  if (wallet.currencyInfo.unsafeSyncNetwork === true) return 'spendOnly'
  if (!wallet.canSign) return 'viewOnlySource'
  return undefined
}

/**
 * Per-wallet spend toggle. Spending starts off, except where the currency
 * cannot be shared without it, because it lets the recipient move the funds
 * and should be a deliberate flip.
 */
export const WalletShareModeModal: React.FC<Props> = props => {
  const { bridge, wallets } = props

  const [spendIds, setSpendIds] = React.useState<Set<string>>(() => {
    const ids = new Set<string>()
    for (const wallet of wallets) {
      if (pinFor(wallet) === 'spendOnly') ids.add(wallet.id)
    }
    return ids
  })

  // The switches still take taps while the closed sheet slides away, and must
  // not open another one then:
  const isClosed = React.useRef(false)

  const handleCancel = useHandler(() => {
    isClosed.current = true
    bridge.resolve(undefined)
  })
  const handleToggle = useHandler((walletId: string, value: boolean) => {
    setSpendIds(prev => {
      const next = new Set(prev)
      if (value) next.add(walletId)
      else next.delete(walletId)
      return next
    })
  })
  // A spend-only wallet's toggle stays on, but answering the tap explains the
  // constraint instead of leaving a control that does nothing:
  const handleSpendOnly = useHandler(() => {
    if (isClosed.current) return
    Airship.show<'ok' | undefined>(bridge => (
      <ButtonsModal
        bridge={bridge}
        title={lstrings.wallet_share_mode_spend_only_title}
        message={lstrings.wallet_share_mode_spend_only_message}
        buttons={{ ok: { label: lstrings.string_ok } }}
      />
    )).catch((error: unknown) => {
      showError(error)
    })
  })
  const handleNext = useHandler(() => {
    isClosed.current = true
    bridge.resolve(
      wallets.map(wallet => ({
        wallet,
        mode: spendIds.has(wallet.id) ? 'spend' : 'viewOnly'
      }))
    )
  })

  const renderRow: ListRenderItem<EdgeCurrencyWallet> = useHandler(
    ({ item }) => (
      <ModeRow
        wallet={item}
        spend={spendIds.has(item.id)}
        onSpendOnly={handleSpendOnly}
        onToggle={handleToggle}
      />
    )
  )

  return (
    <EdgeModal
      bridge={bridge}
      title={lstrings.wallet_share_mode_title}
      onCancel={handleCancel}
    >
      <Paragraph>{lstrings.wallet_share_mode_subtitle}</Paragraph>
      <FlatList
        data={wallets}
        extraData={spendIds}
        // Enough to fill the sheet at once, so it does not grow later:
        initialNumToRender={20}
        keyExtractor={keyExtractor}
        renderItem={renderRow}
        scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
      />
      <ModalButtons
        primary={{
          label: lstrings.string_next_capitalized,
          onPress: handleNext
        }}
      />
    </EdgeModal>
  )
}

const keyExtractor = (wallet: EdgeCurrencyWallet): string => wallet.id

interface ModeRowProps {
  wallet: EdgeCurrencyWallet
  spend: boolean
  /** Called instead of `onToggle` if the wallet needs spending. */
  onSpendOnly: () => void
  onToggle: (walletId: string, value: boolean) => void
}

const ModeRowComponent: React.FC<ModeRowProps> = props => {
  const { wallet, spend, onSpendOnly, onToggle } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const walletName = useWalletName(wallet)
  const { currencyCode, pluginId } = wallet.currencyInfo
  const pin = pinFor(wallet)

  const handleValueChange = useHandler((value: boolean) => {
    if (pin === 'spendOnly') onSpendOnly()
    else onToggle(wallet.id, value)
  })

  const footnote =
    pin === 'viewOnlySource'
      ? sprintf(lstrings.wallet_share_mode_view_only_source_1s, walletName)
      : null

  return (
    <EdgeCard>
      <View style={styles.row}>
        <CryptoIcon pluginId={pluginId} tokenId={null} sizeRem={2} />
        <View style={styles.textColumn}>
          <EdgeText style={styles.currencyCode}>{currencyCode}</EdgeText>
          <EdgeText style={styles.walletName}>{walletName}</EdgeText>
        </View>
        <Switch
          accessibilityLabel={walletName}
          disabled={pin === 'viewOnlySource'}
          ios_backgroundColor={theme.toggleButtonOff}
          trackColor={{
            false: theme.toggleButtonOff,
            true: theme.toggleButton
          }}
          style={styles.switch}
          testID={`walletShareModeSwitch_${walletName}_${currencyCode}`}
          value={spend}
          onValueChange={handleValueChange}
        />
      </View>
      <WalletShareTokenRows wallet={wallet} />
      {footnote == null ? null : (
        <EdgeText style={styles.footnote} numberOfLines={2}>
          {footnote}
        </EdgeText>
      )}
    </EdgeCard>
  )
}
const ModeRow = React.memo(ModeRowComponent)

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    margin: theme.rem(0.25)
  },
  textColumn: {
    flexGrow: 1,
    flexShrink: 1,
    marginHorizontal: theme.rem(0.5)
  },
  currencyCode: {
    fontFamily: theme.fontFaceMedium
  },
  walletName: {
    fontSize: theme.rem(0.75),
    color: theme.secondaryText
  },
  switch: {
    // On iOS, React Native puts a switch at the top of its row:
    alignSelf: 'center'
  },
  footnote: {
    fontSize: theme.rem(0.75),
    color: theme.warningText,
    marginHorizontal: theme.rem(0.25),
    marginBottom: theme.rem(0.25)
  }
}))
