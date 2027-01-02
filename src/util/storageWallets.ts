import type { EdgeWalletInfoFull } from 'edge-core-js'
import { sprintf } from 'sprintf-js'

import { lstrings } from '../locales/strings'

/**
 * A wallet of a type that no currency plugin handles, such as `secrets-vault`.
 * The account keeps its keys, and the app only knows its name.
 */
export interface StorageWallet {
  /** The wallet's id, or a stand-in while the wallet is still to be created. */
  key: string
  /** Empty if the wallet has no name. */
  name: string
  walletType: string
  created?: Date
  /** True if the wallet is created when the user shares it. */
  isNew: boolean
}

/** How to call a type of storage wallet. */
interface StorageTypeNames {
  /** At the start of a line. */
  title: string
  /** For one, in the middle of a sentence. */
  one: string
  /** For several, in the middle of a sentence. */
  many: string
}

export function getStorageTypeNames(walletType: string): StorageTypeNames {
  switch (walletType) {
    case 'secrets-vault':
      return {
        title: lstrings.storage_type_secrets_vault_title,
        one: lstrings.storage_type_secrets_vault_one,
        many: lstrings.storage_type_secrets_vault_many
      }
    default: {
      const quoted = sprintf(lstrings.storage_type_unknown_1s, walletType)
      return { title: quoted, one: quoted, many: quoted }
    }
  }
}

export function getStorageWalletName(wallet: StorageWallet): string {
  const { name, walletType } = wallet
  return name === '' ? getStorageTypeNames(walletType).title : name
}

/**
 * True for anything except a currency wallet or the account's own data.
 */
export function isStorageWalletType(walletType: string): boolean {
  return (
    walletType !== '' && !/^(wallet|account|account-repo):/.test(walletType)
  )
}

export function makeStorageWallet(info: EdgeWalletInfoFull): StorageWallet {
  const { created, id, name = '', type } = info
  return { key: id, name: name.trim(), walletType: type, created, isNew: false }
}
