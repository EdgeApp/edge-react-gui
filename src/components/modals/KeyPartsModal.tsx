import Clipboard from '@react-native-clipboard/clipboard'
import type { EdgeDisplayKeyPart } from 'edge-core-js'
import * as React from 'react'
import type { AirshipBridge } from 'react-native-airship'

import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { getKeyPartLabel } from '../../util/keyPartLabels'
import { copySensitiveText } from '../../util/sensitiveClipboard'
import { ModalButtons } from '../buttons/ModalButtons'
import { EdgeCard } from '../cards/EdgeCard'
import { EdgeRow } from '../rows/EdgeRow'
import { showToast } from '../services/AirshipInstance'
import { EdgeText, Paragraph } from '../themed/EdgeText'
import { EdgeModal } from './EdgeModal'

interface Props {
  bridge: AirshipBridge<void>
  title: string
  parts: EdgeDisplayKeyPart[]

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
  const { bridge, title, parts, showOk = false, onCopyPart } = props

  const handleClose = useHandler(() => {
    bridge.resolve()
  })

  return (
    <EdgeModal bridge={bridge} title={title} onCancel={handleClose} scroll>
      {parts.length === 0 ? (
        <Paragraph>{lstrings.key_parts_empty}</Paragraph>
      ) : (
        <EdgeCard sections>
          {parts.map(part => (
            <KeyPartRow key={part.name} part={part} onCopyPart={onCopyPart} />
          ))}
        </EdgeCard>
      )}
      {showOk ? (
        <ModalButtons
          primary={{ label: lstrings.string_ok_cap, onPress: handleClose }}
        />
      ) : null}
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
