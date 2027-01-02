import * as React from 'react'
import { type ListRenderItem, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { FlatList } from 'react-native-gesture-handler'

import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { ModalButtons } from '../buttons/ModalButtons'
import { AlertCardUi4 } from '../cards/AlertCard'
import {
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

  const grantsSpend = entries.some(entry => entry.mode === 'spend')

  // The slider still works while the closed sheet slides away, and must not
  // share then:
  const isClosed = React.useRef(false)
  const close = useHandler((result: true | undefined) => {
    isClosed.current = true
    bridge.resolve(result)
  })

  const [isSharing, setIsSharing] = React.useState(false)
  const handleCancel = useHandler(() => {
    // Closing would look like a cancel, but the keys are on their way:
    if (!isSharing) close(undefined)
  })
  // A logout takes every sheet away, even this one while it shares:
  React.useEffect(
    () =>
      bridge.on('clear', () => {
        close(undefined)
      }),
    [bridge, close]
  )

  const handleSlidingComplete = useHandler(async (reset: () => void) => {
    if (isClosed.current) return
    setIsSharing(true)
    try {
      await onConfirm()
      close(true)
    } catch (error: unknown) {
      // The logout made it fail, but the login screen is no place to say so:
      if (isClosed.current) return
      setIsSharing(false)
      showError(error)
      reset()
    }
  })

  const renderRow: ListRenderItem<WalletShareEntry> = useHandler(
    ({ item, index }) => (
      <WalletShareSummaryRow
        wallet={item.wallet}
        mode={item.mode}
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
        keyExtractor={keyExtractor}
        renderItem={renderRow}
        scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
        style={styles.list}
      />
      <View style={styles.footer}>
        <AlertCardUi4
          type="warning"
          title={lstrings.wallet_share_confirm_warning_title}
          body={
            grantsSpend
              ? lstrings.wallet_share_confirm_warning_body
              : lstrings.wallet_share_confirm_warning_body_view_only
          }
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

const keyExtractor = (entry: WalletShareEntry): string => entry.wallet.id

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
