import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type { EdgeTokenId } from 'edge-core-js'
import * as React from 'react'
import { ActivityIndicator, StyleSheet } from 'react-native'

import * as WalletListMenuActions from '../../actions/WalletListMenuActions'
import { WalletListMenuModal } from '../../components/modals/WalletListMenuModal'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

const WALLET_ID = 'wallet-1'
const TOKEN_ID = 'token-1'
const EXPLORER = 'https://explorer.example/address/%s'
const EXPLORER_ENTRY = 'walletListMenu.viewInExplorer'
const ALWAYS_SHOWN_ENTRY = 'walletListMenu.resync'

function makeAccount(pluginId: string, addressExplorer: string): any {
  const currencyInfo = {
    addressExplorer,
    currencyCode: 'TEST',
    displayName: 'Test',
    pluginId,
    walletType: `wallet:${pluginId}`
  }
  const allTokens = { [TOKEN_ID]: { currencyCode: 'TOK', denominations: [] } }
  return {
    currencyConfig: {
      [pluginId]: {
        allTokens,
        builtinTokens: {},
        currencyInfo,
        watch: () => () => {}
      }
    },
    currencyWallets: {
      [WALLET_ID]: {
        currencyConfig: { allTokens },
        currencyInfo,
        canSign: true,
        id: WALLET_ID,
        name: 'My Wallet',
        watch: () => () => {}
      }
    },
    listSplittableWalletTypes: async () => [],
    username: 'user',
    watch: () => () => {}
  }
}

/** Renders the menu and reports whether it offers the explorer entry. */
async function isOffered(
  pluginId: string,
  addressExplorer: string,
  tokenId: EdgeTokenId = null
): Promise<boolean> {
  const rendered = render(
    <FakeProviders
      initialState={{
        core: { account: makeAccount(pluginId, addressExplorer) }
      }}
    >
      <WalletListMenuModal
        bridge={fakeAirshipBridge}
        navigation={fakeNavigation as any}
        tokenId={tokenId}
        walletId={WALLET_ID}
      />
    </FakeProviders>
  )
  // The menu builds its options in an async effect:
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100)
  })
  expect(rendered.queryByTestId(ALWAYS_SHOWN_ENTRY)).not.toBeNull()
  const offered = rendered.queryByTestId(EXPLORER_ENTRY) != null
  rendered.unmount()
  return offered
}

describe('WalletListMenuModal View in Explorer entry', () => {
  it('shows for account-based wallets and their tokens', async () => {
    expect(await isOffered('ethereum', EXPLORER)).toBe(true)
    expect(await isOffered('hedera', EXPLORER)).toBe(true)
    expect(await isOffered('ethereum', EXPLORER, TOKEN_ID)).toBe(true)
  })

  it('hides for UTXO wallets, whose receive address rotates', async () => {
    for (const pluginId of ['bitcoin', 'bitcoincash', 'litecoin', 'dogecoin']) {
      expect(await isOffered(pluginId, EXPLORER)).toBe(false)
    }
  })

  it('hides for privacy wallets, even with an explorer template', async () => {
    for (const pluginId of ['monero', 'piratechain', 'zano', 'zcash']) {
      expect(await isOffered(pluginId, EXPLORER)).toBe(false)
    }
    expect(await isOffered('zano', EXPLORER, TOKEN_ID)).toBe(false)
  })

  it('hides without an explorer template', async () => {
    expect(await isOffered('ethereum', '')).toBe(false)
    expect(await isOffered('ethereum', '', TOKEN_ID)).toBe(false)
  })

  it('shows for keys-only account-based plugins', async () => {
    expect(await isOffered('eos', EXPLORER)).toBe(true)
  })

  it('hides for keys-only UTXO plugins', async () => {
    expect(await isOffered('bitcoinsv', EXPLORER)).toBe(false)
  })
})

describe('WalletListMenuModal options', () => {
  type Rendered = ReturnType<typeof render>

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const renderMenu = (account: any): Rendered =>
    render(
      <FakeProviders initialState={{ core: { account } }}>
        <WalletListMenuModal
          bridge={fakeAirshipBridge}
          navigation={fakeNavigation as any}
          tokenId={null}
          walletId={WALLET_ID}
        />
      </FakeProviders>
    )

  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms)
    })
  }

  /** The options, from top to bottom. */
  const getValues = (rendered: Rendered): string[] => {
    const out: string[] = []
    for (const { props } of rendered.UNSAFE_root.findAll(
      node => typeof node.type === 'string'
    )) {
      const testID = String(props.testID)
      if (!testID.startsWith('walletListMenu.')) continue
      out.push(testID.replace('walletListMenu.', ''))
    }
    return out
  }

  const getOpacity = (rendered: Rendered, value: string): number => {
    let node = rendered.getByTestId(`walletListMenu.${value}`).parent
    while (node != null && node.props.jestAnimatedStyle == null) {
      node = node.parent
    }
    const { jestAnimatedStyle, style } = node?.props ?? {}
    return StyleSheet.flatten([style, jestAnimatedStyle?.value]).opacity
  }

  /** A wallet which can split into Bitcoin Cash, once `resolve` runs. */
  const makeSplitAccount = (): { account: any; resolve: () => void } => {
    let resolve = (): void => {}
    const account = makeAccount('bitcoin', EXPLORER)
    account.currencyConfig.bitcoincash = {
      currencyInfo: { walletType: 'wallet:bitcoincash' }
    }
    account.listSplittableWalletTypes = async () =>
      await new Promise<string[]>(_resolve => {
        resolve = () => {
          _resolve(['wallet:bitcoincash', 'wallet:unknown'])
        }
      })
    return {
      account,
      resolve: () => {
        resolve()
      }
    }
  }

  it('hides what a view-only wallet has no key for', async () => {
    const account = makeAccount('bitcoin', EXPLORER)
    const full = renderMenu(account)
    expect(getValues(full)).toContain('getSeed')
    expect(getValues(full)).toContain('signMessage')
    full.unmount()

    account.currencyWallets[WALLET_ID].canSign = false
    const viewOnly = renderMenu(account)
    expect(getValues(viewOnly)).not.toContain('getSeed')
    expect(getValues(viewOnly)).not.toContain('signMessage')
    expect(getValues(viewOnly)).toContain('viewXPub')
    viewOnly.unmount()
  })

  it('has its options on the first render, and adds a late split', async () => {
    const { account, resolve } = makeSplitAccount()
    const rendered = renderMenu(account)
    const values = getValues(rendered)
    expect(values[0]).toBe('walletSettings')
    expect(values[values.length - 1]).toBe('delete')
    expect(values).not.toContain('split')

    // The split types take their time:
    await wait(100)
    expect(getValues(rendered)).toEqual(values)
    resolve()
    await wait(100)
    expect(getValues(rendered)).toEqual([
      ...values.slice(0, -1),
      'split',
      'delete'
    ])

    const action = jest
      .spyOn(WalletListMenuActions, 'walletListMenuAction')
      .mockReturnValue(async () => {})
    await act(async () => {
      fireEvent.press(rendered.getByTestId('walletListMenu.split'))
    })
    expect(action).toHaveBeenCalledWith(
      fakeNavigation,
      WALLET_ID,
      'split',
      null,
      ['bitcoincash']
    )
    rendered.unmount()
  })

  it('dims the other options while one runs, until it fails', async () => {
    let fail: (error: Error) => void = () => {}
    const action = jest
      .spyOn(WalletListMenuActions, 'walletListMenuAction')
      .mockReturnValue(async () => {
        await new Promise<void>((resolve, reject) => {
          fail = reject
        })
      })
    const rendered = renderMenu(makeAccount('bitcoin', EXPLORER))
    expect(getOpacity(rendered, 'getSeed')).toBe(1)

    await act(async () => {
      fireEvent.press(rendered.getByTestId('walletListMenu.resync'))
    })
    await wait(150)
    expect(getOpacity(rendered, 'getSeed')).toBeGreaterThan(0.5)
    expect(getOpacity(rendered, 'getSeed')).toBeLessThan(1)
    await wait(400)
    expect(getOpacity(rendered, 'getSeed')).toBe(0.5)
    expect(getOpacity(rendered, 'resync')).toBe(1)
    expect(rendered.UNSAFE_queryAllByType(ActivityIndicator).length).toBe(1)

    // The other options do nothing in the meantime:
    await act(async () => {
      fireEvent.press(rendered.getByTestId('walletListMenu.getSeed'))
    })
    expect(action).toHaveBeenCalledTimes(1)

    await act(async () => {
      fail(new Error('No network'))
    })
    await wait(800)
    expect(getOpacity(rendered, 'getSeed')).toBe(1)
    expect(rendered.UNSAFE_queryAllByType(ActivityIndicator).length).toBe(0)
    rendered.unmount()
  })
})
