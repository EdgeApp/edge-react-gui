import * as React from 'react'
import type { ListRenderItem } from 'react-native'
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
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { CLOSE_BUTTON_PADDING, SharePartyText } from '../text/SharePartyText'
import { ModalTitle } from '../themed/ModalParts'
import { EdgeModal } from './EdgeModal'

interface Props {
  bridge: AirshipBridge<void>
  entries: WalletShareEntry[]
  /** The currencies of wallets that arrived, but could not be opened. */
  unopenedNames?: string[]
  /** The other party, '' when they gave no name. */
  counterpartyName: string
  /** Which side of the exchange is looking at the list. */
  variant?: 'received' | 'shared'
}

/**
 * Tells either party what just moved and with what access, so both end the
 * exchange looking at the same summary. Balances are left out on purpose: a
 * freshly received wallet has not synced yet, and a row of zeros would read
 * as "empty" rather than "loading".
 */
export const WalletShareReceivedModal: React.FC<Props> = props => {
  const {
    bridge,
    entries,
    unopenedNames = [],
    counterpartyName,
    variant = 'received'
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const shared = variant === 'shared'

  const handleClose = useHandler(() => {
    bridge.resolve()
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
            template={
              shared
                ? lstrings.wallet_share_shared_title_1s
                : lstrings.wallet_share_received_title_1s
            }
            name={counterpartyName}
            fallbackTemplate={
              shared
                ? lstrings.wallet_share_shared_title
                : lstrings.wallet_share_received_title
            }
          />
        </ModalTitle>
      }
      onCancel={handleClose}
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
      {unopenedNames.length === 0 ? null : (
        <AlertCardUi4
          type="warning"
          title={lstrings.wallet_share_not_opened_title}
          body={unopenedNames.join(', ')}
        />
      )}
      <ModalButtons
        primary={{ label: lstrings.string_ok, onPress: handleClose }}
      />
    </EdgeModal>
  )
}

const keyExtractor = (entry: WalletShareEntry): string => entry.wallet.id

const getStyles = cacheStyles((theme: Theme) => ({
  list: {
    flexGrow: 0,
    flexShrink: 1
  }
}))
