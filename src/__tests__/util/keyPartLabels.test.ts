import { describe, expect, it } from '@jest/globals'

import { getKeyPartLabel } from '../../util/keyPartLabels'

const LABELS: Array<[name: string, label: string]> = [
  ['mnemonic', 'Seed Phrase'],
  ['privateKey', 'Private Key'],
  ['ownerKey', 'Owner Key'],
  ['activeKey', 'Active Key'],
  ['legacySeed', 'Legacy Seed'],
  ['passphrase', 'Passphrase'],
  ['birthdayHeight', 'Birthday Height'],
  ['derivationPath', 'Derivation Path'],
  ['format', 'Key Format'],
  ['coinType', 'Coin Type'],
  ['keyScheme', 'Key Scheme'],
  ['walletContract', 'Wallet Version'],
  ['address', 'Address'],
  ['publicKey', 'Public Key'],
  ['ownerPublicKey', 'Owner Public Key'],
  ['activePublicKey', 'Active Public Key'],
  ['bip84Xpub', 'SegWit'],
  ['bip49Xpub', 'Wrapped SegWit'],
  ['bip44Xpub', 'Legacy'],
  ['bip32Xpub', 'Legacy (BIP32)'],
  ['accountXpub', 'Account XPub'],
  ['rootPublicKey', 'Root Public Key'],
  ['privateViewKey', 'Private View Key'],
  ['publicViewKey', 'Public View Key'],
  ['publicSpendKey', 'Public Spend Key'],
  ['viewingKey', 'Viewing Key'],
  ['unstructured', 'Key']
]

describe('getKeyPartLabel', () => {
  it.each(LABELS)('labels %s as %s', (name, label) => {
    expect(getKeyPartLabel(name)).toBe(label)
  })

  it('shows a name it does not know as it is', () => {
    expect(getKeyPartLabel('someFutureKey')).toBe('someFutureKey')
  })
})
