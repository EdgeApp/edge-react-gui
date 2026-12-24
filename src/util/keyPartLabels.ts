import { lstrings } from '../locales/strings'

/**
 * The title to show above one part of a wallet's keys.
 *
 * Plugins name the parts, and a plugin can be newer than this list, so an
 * unknown name is shown as it is.
 */
export function getKeyPartLabel(name: string): string {
  switch (name) {
    // Private keys:
    case 'mnemonic':
      return lstrings.key_part_mnemonic
    case 'privateKey':
      return lstrings.key_part_private_key
    case 'ownerKey':
      return lstrings.key_part_owner_key
    case 'activeKey':
      return lstrings.key_part_active_key
    case 'legacySeed':
      return lstrings.key_part_legacy_seed
    case 'passphrase':
      return lstrings.key_part_passphrase

    // What another wallet needs to use the keys:
    case 'birthdayHeight':
      return lstrings.key_part_birthday_height
    case 'derivationPath':
      return lstrings.key_part_derivation_path
    case 'format':
      return lstrings.key_part_format
    case 'coinType':
      return lstrings.key_part_coin_type
    case 'keyScheme':
      return lstrings.key_part_key_scheme
    case 'walletContract':
      return lstrings.key_part_wallet_contract

    // Public keys:
    case 'address':
      return lstrings.key_part_address
    case 'publicKey':
      return lstrings.key_part_public_key
    case 'ownerPublicKey':
      return lstrings.key_part_owner_public_key
    case 'activePublicKey':
      return lstrings.key_part_active_public_key
    case 'bip84Xpub':
      return lstrings.key_part_bip84_xpub
    case 'bip49Xpub':
      return lstrings.key_part_bip49_xpub
    case 'bip44Xpub':
      return lstrings.key_part_bip44_xpub
    case 'bip32Xpub':
      return lstrings.key_part_bip32_xpub
    case 'accountXpub':
      return lstrings.key_part_account_xpub
    case 'rootPublicKey':
      return lstrings.key_part_root_public_key

    // View keys:
    case 'privateViewKey':
      return lstrings.key_part_private_view_key
    case 'publicViewKey':
      return lstrings.key_part_public_view_key
    case 'publicSpendKey':
      return lstrings.key_part_public_spend_key
    case 'viewingKey':
      return lstrings.key_part_viewing_key

    // The core's fallback for a plugin that does not provide parts:
    case 'unstructured':
      return lstrings.key_part_unstructured

    default:
      return name
  }
}
