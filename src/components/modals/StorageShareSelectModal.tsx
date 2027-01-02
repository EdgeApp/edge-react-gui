import * as React from 'react'
import type { AirshipBridge } from 'react-native-airship'
import { sprintf } from 'sprintf-js'

import { releaseFocus } from '../../actions/WalletShareNickname'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import {
  getStorageTypeNames,
  getStorageWalletName,
  type StorageWallet
} from '../../util/storageWallets'
import { ModalButtons } from '../buttons/ModalButtons'
import { ShareWalletList } from '../rows/ShareWalletList'
import { StorageShareSelectRow } from '../rows/WalletShareSelectRow'
import { Airship } from '../services/AirshipInstance'
import { CLOSE_BUTTON_PADDING, SharePartyText } from '../text/SharePartyText'
import { ModalTitle } from '../themed/ModalParts'
import { EdgeModal } from './EdgeModal'
import { TextInputModal } from './TextInputModal'

/** The longest name a user can type. */
const MAX_NAME_LENGTH = 64

interface Props {
  /** Resolves to the chosen wallets in list order, or undefined on cancel. */
  bridge: AirshipBridge<StorageWallet[] | undefined>
  walletType: string
  /** The account's wallets of this type. */
  wallets: StorageWallet[]
  /** Who the wallets are going to, '' when they gave no name. */
  counterpartyName: string
}

/**
 * Multi-select picker for storage wallets. The user can also add new ones,
 * which are only created once the user confirms the share.
 */
export const StorageShareSelectModal: React.FC<Props> = props => {
  const { bridge, walletType, wallets, counterpartyName } = props
  const typeNames = getStorageTypeNames(walletType)

  const [newWallets, setNewWallets] = React.useState<StorageWallet[]>([])
  const [selectedKeys, setSelectedKeys] = React.useState<ReadonlySet<string>>(
    () => new Set()
  )
  const rows = React.useMemo(
    () => [...wallets, ...newWallets],
    [newWallets, wallets]
  )
  const createdKeys = React.useMemo(
    () => new Set(newWallets.map(wallet => wallet.key)),
    [newWallets]
  )

  // The sheet still takes taps while it slides away, which must do nothing:
  const isClosed = React.useRef(false)
  const close = (chosen?: StorageWallet[]): void => {
    isClosed.current = true
    bridge.resolve(chosen)
  }

  const handleCancel = useHandler(() => {
    close()
  })
  const handleToggle = useHandler((key: string) => {
    setSelectedKeys(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  })
  const handleNext = useHandler(() => {
    close(rows.filter(wallet => selectedKeys.has(wallet.key)))
  })

  const handleCreate = useHandler(async () => {
    if (isClosed.current) return
    const usedNames = new Set(rows.map(getStorageWalletName))
    const entered = await Airship.show<string | undefined>(bridge => (
      <TextInputModal
        bridge={bridge}
        title={sprintf(lstrings.storage_share_create_1s, typeNames.one)}
        inputLabel={lstrings.storage_share_name_hint}
        initialValue={suggestName(walletType, usedNames)}
        submitLabel={lstrings.storage_share_create_button}
        autoCorrect={false}
        autoCapitalize="words"
        autoFocus
        returnKeyType="done"
        maxLength={MAX_NAME_LENGTH}
        onSubmit={async text => {
          const name = text.trim()
          if (name === '') return lstrings.storage_share_name_empty
          if (usedNames.has(name)) return lstrings.storage_share_name_used
          return true
        }}
      />
    ))
    await releaseFocus()
    if (entered == null) return

    const name = entered.trim()
    const key = `new:${name}`
    setNewWallets(prev => [...prev, { key, name, walletType, isNew: true }])
    setSelectedKeys(prev => new Set([...prev, key]))
  })

  const renderRow = useHandler((wallet: StorageWallet, selected: boolean) => (
    <StorageShareSelectRow
      wallet={wallet}
      selected={selected}
      onPress={handleToggle}
    />
  ))

  return (
    <EdgeModal
      bridge={bridge}
      title={
        <ModalTitle paddingRem={CLOSE_BUTTON_PADDING}>
          <SharePartyText
            template={lstrings.storage_share_select_title_2s}
            name={counterpartyName}
            fallbackTemplate={sprintf(
              lstrings.storage_share_select_title_1s,
              typeNames.many
            )}
            item={typeNames.many}
          />
        </ModalTitle>
      }
      onCancel={handleCancel}
    >
      <ShareWalletList
        rows={rows}
        createdKeys={createdKeys}
        selectedKeys={selectedKeys}
        renderRow={renderRow}
        createTitle={sprintf(lstrings.storage_share_create_1s, typeNames.one)}
        onCreate={handleCreate}
      />
      <ModalButtons
        primary={{
          label: lstrings.string_next_capitalized,
          disabled: selectedKeys.size === 0,
          onPress: handleNext
        }}
      />
    </EdgeModal>
  )
}

/** Suggests a name that is not in use, such as "Secrets vault 2". */
function suggestName(
  walletType: string,
  usedNames: ReadonlySet<string>
): string {
  // Leave room for a number:
  const base = Array.from(getStorageTypeNames(walletType).title)
    .slice(0, MAX_NAME_LENGTH - 4)
    .join('')
  let name = base
  for (let i = 2; usedNames.has(name); ++i) name = `${base} ${i}`
  return name
}
