import { describe, expect, it } from '@jest/globals'

import {
  arrangeCreateWalletList,
  type WalletCreateItem
} from '../../selectors/getCreateWalletList'

const makeItem = (
  pluginId: string,
  tokenId: string | null = null
): WalletCreateItem => ({
  type: 'create',
  key: tokenId == null ? `create-${pluginId}` : `create-${pluginId}-${tokenId}`,
  currencyCode: pluginId.toUpperCase(),
  displayName: pluginId,
  pluginId,
  tokenId
})

const keysOf = (list: WalletCreateItem[]): string[] =>
  list.map(item => item.key)

describe('arrangeCreateWalletList', () => {
  const bitcoin = makeItem('bitcoin')
  const ethereum = makeItem('ethereum')
  const usdc = makeItem('ethereum', 'usdc')
  const litecoin = makeItem('litecoin')
  const solana = makeItem('solana')

  const createList = [bitcoin, ethereum, usdc, litecoin, solana]

  it('leaves the input list untouched', () => {
    const input = [...createList]
    arrangeCreateWalletList(input, [
      { pluginId: 'solana', tokenId: null },
      { pluginId: 'ethereum', tokenId: null }
    ])
    expect(input).toEqual(createList)
  })

  it('moves defaults to the top in the order given', () => {
    const out = arrangeCreateWalletList(createList, [
      { pluginId: 'solana', tokenId: null },
      { pluginId: 'ethereum', tokenId: null }
    ])
    expect(keysOf(out)).toEqual(
      keysOf([solana, ethereum, bitcoin, usdc, litecoin])
    )
  })

  it('skips a default missing from the list', () => {
    const out = arrangeCreateWalletList(createList, [
      { pluginId: 'monero', tokenId: null },
      { pluginId: 'litecoin', tokenId: null }
    ])
    expect(keysOf(out)).toEqual(
      keysOf([litecoin, bitcoin, ethereum, usdc, solana])
    )
  })

  it('moves a token default', () => {
    const out = arrangeCreateWalletList(createList, [
      { pluginId: 'ethereum', tokenId: 'usdc' }
    ])
    expect(keysOf(out)).toEqual(
      keysOf([usdc, bitcoin, ethereum, litecoin, solana])
    )
  })

  it('lists priority assets right after the defaults', () => {
    const out = arrangeCreateWalletList(
      createList,
      [{ pluginId: 'litecoin', tokenId: null }],
      [
        { pluginId: 'solana', tokenId: null },
        { pluginId: 'ethereum', tokenId: null }
      ]
    )
    expect(keysOf(out)).toEqual(
      keysOf([litecoin, solana, ethereum, bitcoin, usdc])
    )
  })

  it('keeps a priority asset that is also a default with the defaults', () => {
    const out = arrangeCreateWalletList(
      createList,
      [{ pluginId: 'solana', tokenId: null }],
      [
        { pluginId: 'monero', tokenId: null },
        { pluginId: 'solana', tokenId: null },
        { pluginId: 'litecoin', tokenId: null }
      ]
    )
    expect(keysOf(out)).toEqual(
      keysOf([solana, litecoin, bitcoin, ethereum, usdc])
    )
  })

  it('places a duplicated default once', () => {
    const out = arrangeCreateWalletList(createList, [
      { pluginId: 'bitcoin', tokenId: null },
      { pluginId: 'bitcoin', tokenId: null }
    ])
    expect(keysOf(out)).toEqual(keysOf(createList))
  })
})
