import { afterEach, describe, expect, it, jest } from '@jest/globals'
import {
  act,
  fireEvent,
  render,
  type RenderAPI,
  within
} from '@testing-library/react-native'
import type { EdgeTokenId } from 'edge-core-js'
import * as React from 'react'

import { WalletListMenuModal } from '../../components/modals/WalletListMenuModal'
import { Airship } from '../../components/services/AirshipInstance'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

const WALLET_ID = 'wallet-1'
const TOKEN_ID = 'token-1'
const EXPLORER = 'https://explorer.example/address/%s'
const EXPLORER_ENTRY = 'walletListMenu.viewInExplorer'
const ALWAYS_SHOWN_ENTRY = 'walletListMenu.resync'

const resyncBlockchain = jest.fn(async () => {})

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
        id: WALLET_ID,
        name: 'My Wallet',
        resyncBlockchain,
        watch: () => () => {}
      }
    },
    listSplittableWalletTypes: async () => [],
    username: 'user',
    watch: () => () => {}
  }
}

/** Renders the menu and waits for its options. */
async function renderMenu(
  pluginId: string,
  addressExplorer: string,
  tokenId: EdgeTokenId
): Promise<RenderAPI> {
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
  return rendered
}

/** Renders the menu and reports whether it offers the explorer entry. */
async function isOffered(
  pluginId: string,
  addressExplorer: string,
  tokenId: EdgeTokenId = null
): Promise<boolean> {
  const rendered = await renderMenu(pluginId, addressExplorer, tokenId)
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

describe('WalletListMenuModal Full Resync entry', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    resyncBlockchain.mockClear()
  })

  for (const [name, tokenId] of [
    ['wallet', null],
    ['token', TOKEN_ID]
  ] as const) {
    it(`asks for confirmation and then resyncs, for a ${name}`, async () => {
      let confirmLabel: string | undefined
      jest
        .spyOn(Airship, 'show')
        .mockImplementation(
          async (renderModal: (bridge: any) => React.ReactNode) => {
            const modal = renderModal(fakeAirshipBridge) as React.ReactElement<{
              buttons: { confirm: { label: string } }
            }>
            confirmLabel = modal.props.buttons.confirm.label
            return 'confirm'
          }
        )
      const rendered = await renderMenu('ethereum', EXPLORER, tokenId)
      const row = rendered.getByTestId(ALWAYS_SHOWN_ENTRY)
      expect(within(row).queryByText('Full Resync')).not.toBeNull()

      await act(async () => {
        fireEvent.press(row)
        await jest.advanceTimersByTimeAsync(100)
      })
      expect(confirmLabel).toBe('Full Resync')
      expect(resyncBlockchain).toHaveBeenCalledTimes(1)
      rendered.unmount()
    })
  }
})
