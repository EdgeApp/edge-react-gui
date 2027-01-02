import * as React from 'react'
import { type ListRenderItem, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { FlatList } from 'react-native-gesture-handler'
import { sprintf } from 'sprintf-js'

import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { ModalButtons } from '../buttons/ModalButtons'
import { AlertCardUi4 } from '../cards/AlertCard'
import {
  getShareEntryKey,
  type WalletShareEntry,
  WalletShareSummaryRow
} from '../rows/WalletShareSummaryRow'
import { showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { CLOSE_BUTTON_PADDING, SharePartyText } from '../text/SharePartyText'
import { ModalTitle } from '../themed/ModalParts'
import { SafeSlider } from '../themed/SafeSlider'
import { EdgeModal } from './EdgeModal'

interface Props {
  /** Resolves true once `onConfirm` succeeds, or undefined on cancel. */
  bridge: AirshipBridge<true | undefined>
  /** Currency wallets with their modes, or storage wallets. */
  entries: WalletShareEntry[]
  /** Who the wallets are going to, '' when they gave no name. */
  counterpartyName: string
  /**
   * Performs the share. The slider spins until this settles; a rejection is
   * shown and the slider resets so the user can retry or cancel.
   */
  onConfirm: () => Promise<void>
}

/**
 * The last look before keys leave the device. Rows are flat and inert so
 * nothing here can be mistaken for a control other than the slider.
 */
export const WalletShareConfirmModal: React.FC<Props> = props => {
  const { bridge, entries, counterpartyName, onConfirm } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const [isSharing, setIsSharing] = React.useState(false)
  const handleCancel = useHandler(() => {
    // Closing would look like a cancel, but the keys are on their way:
    if (!isSharing) bridge.resolve(undefined)
  })
  // A logout takes every sheet away, even this one while it shares. The share
  // then fails, but the login screen is no place to say so:
  const isCleared = React.useRef(false)
  React.useEffect(
    () =>
      bridge.on('clear', () => {
        isCleared.current = true
        bridge.resolve(undefined)
      }),
    [bridge]
  )

  const handleSlidingComplete = useHandler(async (reset: () => void) => {
    setIsSharing(true)
    try {
      await onConfirm()
      bridge.resolve(true)
    } catch (error: unknown) {
      if (isCleared.current) return
      setIsSharing(false)
      showError(error)
      reset()
    }
  })

  const renderRow: ListRenderItem<WalletShareEntry> = useHandler(
    ({ item, index }) => (
      <WalletShareSummaryRow
        entry={item}
        isLast={index === entries.length - 1}
      />
    )
  )

  return (
    <EdgeModal
      bridge={bridge}
      title={
        <ModalTitle paddingRem={CLOSE_BUTTON_PADDING}>
          <SharePartyText
            template={lstrings.wallet_share_confirm_title_1s}
            name={counterpartyName}
            fallbackTemplate={lstrings.wallet_share_confirm_title}
          />
        </ModalTitle>
      }
      onCancel={handleCancel}
    >
      <FlatList
        data={entries}
        // Enough to fill the sheet at once, so it does not grow later:
        initialNumToRender={20}
        keyExtractor={getShareEntryKey}
        renderItem={renderRow}
        scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
        style={styles.list}
      />
      <View style={styles.footer}>
        <AlertCardUi4
          type="warning"
          title={lstrings.wallet_share_confirm_warning_title}
          body={getWarning(entries, counterpartyName)}
        />
        <SafeSlider
          disabled={false}
          confirmText={lstrings.wallet_share_confirm_slide}
          parentStyle={styles.slider}
          onSlidingComplete={handleSlidingComplete}
        />
        <ModalButtons
          tertiary={{
            label: lstrings.string_cancel_cap,
            disabled: isSharing,
            onPress: handleCancel
          }}
        />
      </View>
    </EdgeModal>
  )
}

function getWarning(
  entries: WalletShareEntry[],
  counterpartyName: string
): string {
  if (entries.some(entry => 'storageWallet' in entry)) {
    return counterpartyName === ''
      ? lstrings.storage_share_warning
      : sprintf(lstrings.storage_share_warning_1s, counterpartyName)
  }
  return entries.some(entry => 'mode' in entry && entry.mode === 'spend')
    ? lstrings.wallet_share_confirm_warning_body
    : lstrings.wallet_share_confirm_warning_body_view_only
}

const getStyles = cacheStyles((theme: Theme) => ({
  list: {
    flexGrow: 0,
    flexShrink: 1
  },
  footer: {
    flexShrink: 0
  },
  slider: {
    alignSelf: 'center',
    marginTop: theme.rem(0.5)
  }
}))
