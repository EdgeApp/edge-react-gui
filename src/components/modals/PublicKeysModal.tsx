import type { EdgeDisplayKeyPart } from 'edge-core-js'
import * as React from 'react'
import { Linking } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { sprintf } from 'sprintf-js'

import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { copyText } from '../../util/copyText'
import { ModalButtons } from '../buttons/ModalButtons'
import { EdgeCard } from '../cards/EdgeCard'
import { EdgeRow } from '../rows/EdgeRow'
import { Alert } from '../themed/Alert'
import { EdgeModal } from './EdgeModal'

interface Props {
  bridge: AirshipBridge<void>

  /** The keys to list, in display order. Needs at least one. */
  parts: EdgeDisplayKeyPart[]
  title: string

  /** Shown in a warning card above the keys. */
  warningMessage?: string

  /** Explorer URL with an `%s` for the first key. */
  xpubExplorer?: string
}

/** Labels for the part names that take no key prefix. */
const partLabels = new Map<string, string>([
  ['accountXpub', lstrings.public_key_label_account_xpub],
  ['activePublicKey', lstrings.public_key_label_active],
  ['address', lstrings.public_key_label_address],
  ['bip32Xpub', lstrings.fragment_wallets_xpub_legacy_bip32],
  ['ownerPublicKey', lstrings.public_key_label_owner],
  ['privateViewKey', lstrings.fragment_wallets_view_private_view_key],
  ['publicKey', lstrings.fragment_wallets_xpub_public_key],
  ['publicSpendKey', lstrings.public_key_label_public_spend],
  ['publicViewKey', lstrings.public_key_label_public_view],
  ['rootPublicKey', lstrings.public_key_label_root],
  ['viewingKey', lstrings.public_key_label_viewing]
])

/** Labels for the xpub formats, shown along with the key's own prefix. */
const xpubLabels = new Map<string, string>([
  ['bip44Xpub', lstrings.fragment_wallets_xpub_legacy],
  ['bip49Xpub', lstrings.fragment_wallets_xpub_wrapped_segwit],
  ['bip84Xpub', lstrings.fragment_wallets_xpub_segwit]
])

/**
 * Lists a wallet's public keys, each on its own copy row.
 * The main button copies all of them, one per line.
 */
export const PublicKeysModal: React.FC<Props> = props => {
  const { bridge, parts, title, warningMessage, xpubExplorer } = props

  const handleCancel = useHandler(() => {
    bridge.resolve()
  })

  const handleCopy = useHandler(async () => {
    await copyText(parts.map(part => part.value).join('\n'), {
      sensitive: parts.some((part): boolean => part.secret)
    })
    bridge.resolve()
  })

  const handleExplorer = useHandler(async () => {
    if (xpubExplorer == null) return
    await Linking.openURL(sprintf(xpubExplorer, parts[0].value))
    bridge.resolve()
  })

  return (
    <EdgeModal bridge={bridge} scroll title={title} onCancel={handleCancel}>
      {warningMessage == null ? null : (
        <Alert
          marginRem={0.5}
          message={warningMessage}
          numberOfLines={0}
          title={lstrings.string_warning}
          type="warning"
        />
      )}
      <EdgeCard sections>
        {parts.map(part => (
          <EdgeRow
            key={part.name}
            body={part.value}
            maximumHeight="large"
            rightButtonType="copy"
            sensitive={part.secret}
            testID={`publicKeyRow.${part.name}`}
            title={getPartLabel(part)}
          />
        ))}
      </EdgeCard>
      <ModalButtons
        primary={{
          label:
            parts.length > 1
              ? lstrings.fragment_wallets_copy_all_xpubs
              : lstrings.fragment_request_copy_title,
          onPress: handleCopy,
          testID: 'publicKeysCopyButton'
        }}
        secondary={
          xpubExplorer == null
            ? undefined
            : {
                label:
                  lstrings.transaction_details_show_advanced_block_explorer,
                onPress: handleExplorer
              }
        }
      />
    </EdgeModal>
  )
}

/**
 * Names a key for the user.
 * Returns `undefined` for free-form text, since the modal title names it.
 */
export function getPartLabel(part: EdgeDisplayKeyPart): string | undefined {
  const { name, value } = part
  if (name === 'unstructured') return undefined

  const xpubLabel = xpubLabels.get(name)
  if (xpubLabel != null) {
    // Coins choose their own prefixes. Most look like `xpub` or `zpub`,
    // but others, such as Feathercoin's `xq1v`, would only confuse:
    const prefix: string = value.slice(0, 4)
    return prefix.endsWith('ub') ? `${xpubLabel} (${prefix})` : xpubLabel
  }

  return partLabels.get(name) ?? name
}
