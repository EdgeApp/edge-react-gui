import { describe, expect, it } from '@jest/globals'
import type { EdgeWalletInfoFull } from 'edge-core-js'

import { getRestorableWallets } from '../../util/restorableWallets'
import {
  getStorageTypeNames,
  getStorageWalletName,
  isStorageWalletType,
  makeStorageWallet
} from '../../util/storageWallets'

const makeInfo = (
  type: string,
  extra: Partial<EdgeWalletInfoFull> = {}
): EdgeWalletInfoFull => ({
  appIds: [],
  archived: false,
  created: undefined,
  deleted: false,
  hidden: false,
  id: `id of ${type}`,
  keys: {},
  sortIndex: 0,
  type,
  viewOnly: false,
  ...extra
})

describe('getRestorableWallets', () => {
  it('finds archived and deleted currency wallets only', () => {
    const archived = makeInfo('wallet:bitcoin', { archived: true })
    const deleted = makeInfo('wallet:ethereum', { deleted: true })
    expect(
      getRestorableWallets([
        makeInfo('wallet:dogecoin'),
        archived,
        makeInfo('secrets-vault', { archived: true }),
        makeInfo('account-repo:co.edgesecure.wallet', { deleted: true }),
        deleted
      ])
    ).toEqual([archived, deleted])
  })
})

describe('storage wallets', () => {
  it('are neither currencies nor account data', () => {
    for (const type of ['secrets-vault', 'my type', 'walletish', 'accounts']) {
      expect(isStorageWalletType(type)).toBe(true)
    }
    for (const type of [
      '',
      'wallet:bitcoin',
      'wallet:unknown',
      'account:edge',
      'account-repo:edge'
    ]) {
      expect(isStorageWalletType(type)).toBe(false)
    }
  })

  it('fall back to the name of their type', () => {
    const vault = makeStorageWallet(makeInfo('secrets-vault', { name: ' ' }))
    expect(getStorageWalletName(vault)).toBe('Secrets vault')
    const other = makeStorageWallet(makeInfo('100%s-type'))
    expect(getStorageWalletName(other)).toBe('"100%s-type"')
    expect(getStorageWalletName({ ...other, name: 'Mine' })).toBe('Mine')
  })

  it('have words for a known type, and quotes for others', () => {
    expect(getStorageTypeNames('secrets-vault')).toEqual({
      title: 'Secrets vault',
      one: 'secrets vault',
      many: 'secrets vaults'
    })
    expect(getStorageTypeNames('my-type').many).toBe('"my-type"')
  })
})
