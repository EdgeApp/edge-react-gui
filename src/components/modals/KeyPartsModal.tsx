import Clipboard from '@react-native-clipboard/clipboard'
import type { EdgeDisplayKeyPart } from 'edge-core-js'
import * as React from 'react'
import { Linking } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'

import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { getKeyPartLabel } from '../../util/keyPartLabels'
import { copySensitiveText } from '../../util/sensitiveClipboard'
import type { ButtonInfo } from '../buttons/ButtonsView'
import { ModalButtons } from '../buttons/ModalButtons'
import { EdgeCard } from '../cards/EdgeCard'
import { EdgeRow } from '../rows/EdgeRow'
import { showToast } from '../services/AirshipInstance'
import { Alert } from '../themed/Alert'
import { EdgeText, Paragraph } from '../themed/EdgeText'
import { EdgeModal } from './EdgeModal'

interface Props {
  bridge: AirshipBridge<void>
  title: string
  parts: EdgeDisplayKeyPart[]

  /** Shown above the keys. */
  warning?: string

  /** Adds a Copy All button, which copies this secret text. */
  copyAllText?: string

  /** Adds a block explorer button, which closes the modal. */
  explorerUrl?: string

  /** Adds an OK button, which closes the modal. */
  showOk?: boolean

  /** Called after a part reaches the clipboard. */
  onCopyPart?: (part: EdgeDisplayKeyPart) => void
}

/**
 * Shows a wallet's keys as labeled rows, where each row copies only its own
 * value. Copying leaves the modal open.
 */
export const KeyPartsModal: React.FC<Props> = props => {
  const {
    bridge,
    title,
    parts,
    warning,
    copyAllText,
    explorerUrl,
    showOk = false,
    onCopyPart
  } = props

  const handleClose = useHandler(() => {
    bridge.resolve()
  })

  const handleCopyAll = useHandler(async () => {
    if (copyAllText == null) return
    await copySensitiveText(copyAllText)
    showToast(lstrings.fragment_copied_clears)
  })

  const handleExplorer = useHandler(async () => {
    if (explorerUrl == null) return
    bridge.resolve()
    await Linking.openURL(explorerUrl)
  })

  const buttons: ButtonInfo[] = []
  if (copyAllText != null) {
    buttons.push({ label: lstrings.key_parts_copy_all, onPress: handleCopyAll })
  }
  if (explorerUrl != null) {
    buttons.push({
      label: lstrings.transaction_details_show_advanced_block_explorer,
      onPress: handleExplorer
    })
  }
  if (showOk) {
    buttons.push({ label: lstrings.string_ok_cap, onPress: handleClose })
  }
  const [primary, secondary, tertiary] = buttons

  return (
    <EdgeModal bridge={bridge} title={title} onCancel={handleClose} scroll>
      {warning == null ? null : (
        <Alert
          type="warning"
          title={lstrings.string_warning}
          marginRem={0.5}
          message={warning}
          numberOfLines={0}
        />
      )}
      {parts.length === 0 ? (
        <Paragraph>{lstrings.key_parts_empty}</Paragraph>
      ) : (
        <EdgeCard sections>
          {parts.map(part => (
            <KeyPartRow key={part.name} part={part} onCopyPart={onCopyPart} />
          ))}
        </EdgeCard>
      )}
      {primary == null ? null : (
        <ModalButtons
          primary={primary}
          secondary={secondary}
          tertiary={tertiary}
        />
      )}
    </EdgeModal>
  )
}

interface KeyPartRowProps {
  part: EdgeDisplayKeyPart
  onCopyPart?: (part: EdgeDisplayKeyPart) => void
}

const KeyPartRow: React.FC<KeyPartRowProps> = props => {
  const { part, onCopyPart } = props
  const { name, secret, value } = part

  const handleCopy = useHandler(async () => {
    if (secret) {
      await copySensitiveText(value)
      showToast(lstrings.fragment_copied_clears)
    } else {
      Clipboard.setString(value)
      showToast(lstrings.fragment_copied)
    }
    onCopyPart?.(part)
  })

  // `EdgeRow` copies its `body` without an expiry, so pass the value as a
  // child, which makes the row call `onPress` instead:
  return (
    <EdgeRow
      rightButtonType="copy"
      testID={`keyPart.${name}`}
      title={getKeyPartLabel(name)}
      onPress={handleCopy}
    >
      <EdgeText disableFontScaling numberOfLines={0}>
        {value}
      </EdgeText>
    </EdgeRow>
  )
}
