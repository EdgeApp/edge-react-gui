import type {
  EdgeWalletShareRecord,
  EdgeWalletSharingState
} from 'edge-core-js'
import * as React from 'react'
import { View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { ScrollView } from 'react-native-gesture-handler'

import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useHandler } from '../../hooks/useHandler'
import { toLocaleDate } from '../../locales/intl'
import { lstrings } from '../../locales/strings'
import { ModalButtons } from '../buttons/ModalButtons'
import { EyeOutlineIcon, KeyOutlineIcon } from '../icons/ThemedIcons'
import { SectionView } from '../layout/SectionView'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { SharePartyText } from '../text/SharePartyText'
import { EdgeText } from '../themed/EdgeText'
import { EdgeModal } from './EdgeModal'

/** One share, tagged with which way it went. */
interface HistoryEntry extends EdgeWalletShareRecord {
  direction: 'sharedWith' | 'sharedFrom'
}

interface Props {
  bridge: AirshipBridge<void>
  sharingState: EdgeWalletSharingState
}

/**
 * A wallet's whole sharing history, oldest first.
 *
 * Both directions are interleaved by date, because what matters to someone
 * auditing a wallet is the order things happened, not which list they were in.
 */
export const WalletShareHistoryModal: React.FC<Props> = props => {
  const { bridge, sharingState } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const handleClose = useHandler(() => {
    bridge.resolve()
  })

  const entries: HistoryEntry[] = [
    ...sharingState.sharedWith.map(
      (record): HistoryEntry => ({ ...record, direction: 'sharedWith' })
    ),
    ...sharingState.sharedFrom.map(
      (record): HistoryEntry => ({ ...record, direction: 'sharedFrom' })
    )
  ].sort((a, b) => a.sharingDate.localeCompare(b.sharingDate))

  return (
    <EdgeModal
      bridge={bridge}
      title={lstrings.wallet_share_history_title}
      onCancel={handleClose}
      scroll={false}
    >
      <ScrollView
        style={styles.list}
        scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
      >
        <SectionView>
          {entries.map((entry, index) => (
            <HistoryRow
              key={`${entry.direction}-${entry.sharingDate}-${index}`}
              entry={entry}
            />
          ))}
        </SectionView>
      </ScrollView>
      <ModalButtons
        primary={{ label: lstrings.string_ok, onPress: handleClose }}
      />
    </EdgeModal>
  )
}

const HistoryRow: React.FC<{ entry: HistoryEntry }> = ({ entry }) => {
  const theme = useTheme()
  const styles = getStyles(theme)

  const Icon = entry.shareType === 'spend' ? KeyOutlineIcon : EyeOutlineIcon

  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <EdgeText style={styles.date}>
          {toLocaleDate(new Date(entry.sharingDate))}
        </EdgeText>
        <EdgeText style={styles.detail} numberOfLines={2}>
          <SharePartyText
            template={
              entry.direction === 'sharedWith'
                ? lstrings.wallet_share_history_shared_with_1s
                : lstrings.wallet_share_history_shared_by_1s
            }
            name={entry.name}
            allowFontScaling={false}
          />
        </EdgeText>
      </View>
      <View
        accessible
        accessibilityLabel={
          entry.shareType === 'spend'
            ? lstrings.wallet_share_mode_spend
            : lstrings.wallet_share_mode_view_only
        }
      >
        <Icon
          size={theme.rem(1.25)}
          color={
            entry.shareType === 'spend'
              ? theme.warningText
              : theme.secondaryText
          }
        />
      </View>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  list: {
    flexGrow: 0,
    flexShrink: 1
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    // The modal already pads half a rem, so half a rem here lands the text a
    // full rem in, level with the title. The same half rem above and below
    // meets the divider's own, leaving the standard rem of air around it:
    marginHorizontal: theme.rem(0.5),
    marginVertical: theme.rem(0.5)
  },
  rowText: {
    flexShrink: 1,
    marginRight: theme.rem(0.5)
  },
  date: {
    fontSize: theme.rem(0.75),
    color: theme.secondaryText
  },
  detail: {
    fontSize: theme.rem(0.875)
  }
}))
