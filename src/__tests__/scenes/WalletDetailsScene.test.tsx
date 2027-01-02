import { describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import type { EdgeTokenId, EdgeTransaction } from 'edge-core-js'
import * as React from 'react'
import { ScrollView } from 'react-native'

import { WalletDetails } from '../../components/scenes/WalletDetailsScene'
import { BuyCrypto } from '../../components/themed/BuyCrypto'
import { SearchFooter } from '../../components/themed/SearchFooter'
import { EmptyLoader } from '../../components/themed/TransactionListComponents'
import { TransactionView } from '../../components/themed/TransactionListRow'
import { TransactionListTop } from '../../components/themed/TransactionListTop'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { countFades, getFadeOpacity, passTime } from '../../util/fake/fakeFades'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeWalletsTabSceneProps } from '../../util/fake/fakeSceneProps'

// The tab bar draws the footer in the app, so draw it here instead:
jest.mock('../../components/common/SceneWrapper', () => {
  // The real one also keeps its styles between renders:
  const insetStyle = {
    paddingBottom: 0,
    paddingLeft: 0,
    paddingRight: 0,
    paddingTop: 0
  }
  const undoInsetStyle = { flex: 1 }
  return {
    SceneWrapper: ({ children, renderFooter }: any) => [
      children({ insetStyle, undoInsetStyle }),
      renderFooter({})
    ]
  }
})

// These draw what the scene hands them, which is all this file looks at:
jest.mock('../../components/charts/SwipeChart', () => ({
  SwipeChart: () => null
}))
jest.mock('../../components/themed/TransactionListTop', () => ({
  TransactionListTop: jest.fn(() => null)
}))
jest.mock('../../components/themed/TransactionListRow', () => ({
  TransactionView: () => null
}))
jest.mock('../../components/themed/BuyCrypto', () => ({
  BuyCrypto: () => null
}))
jest.mock('../../components/themed/SearchFooter', () => ({
  SearchFooter: () => null
}))

const makeTx = (txid: string, date: number): EdgeTransaction =>
  ({ date, tokenId: null, txid } as unknown as EdgeTransaction)

/** Holds its transactions back for `delayMs`, like a wallet on a disk. */
function makeWallet(id: string, txids: string[], delayMs: number): any {
  const listeners = new Map<string, Array<(value: any) => void>>()
  const wallet: any = {
    id,
    balanceMap: new Map([[null, '1']]),
    currencyConfig: makeFakeCurrencyConfig(btcCurrencyInfo),
    currencyInfo: btcCurrencyInfo,
    enabledTokenIds: [],
    name: id,
    unactivatedTokenIds: [],
    delayMs,
    txids,
    on: (name: string, callback: (value: any) => void) => {
      listeners.set(name, [...(listeners.get(name) ?? []), callback])
      return () => {
        listeners.set(
          name,
          (listeners.get(name) ?? []).filter(item => item !== callback)
        )
      }
    },
    watch: (name: string, callback: (value: any) => void) =>
      wallet.on(`watch ${name}`, callback),
    emit: async (name: string, value: any) => {
      await act(async () => {
        for (const callback of listeners.get(name) ?? []) callback(value)
      })
    },
    streamTransactions: async function* ({ searchString = '' }) {
      await new Promise(resolve => setTimeout(resolve, wallet.delayMs))
      const { txids } = wallet
      const matches: EdgeTransaction[] = []
      txids.forEach((txid: string, i: number) => {
        if (txid.includes(searchString)) matches.push(makeTx(txid, -i))
      })
      if (matches.length > 0) yield matches
    }
  }
  return wallet
}

interface RenderedScene {
  rendered: ReturnType<typeof render>
  /** What the content shows. */
  drawn: () => {
    searching: boolean
    status: 'empty' | 'list' | 'loading' | 'nothing'
    txids: string[]
    wallet: string
  }
  openWallet: (walletId: string) => void
  /** Changes the account's wallet list, which the content watches itself. */
  redrawContent: () => void
  /** Changes the search text, or ends the search. */
  search: (text: string | undefined) => void
}

function renderScene(
  wallets: any[],
  tokenId: EdgeTokenId = null
): RenderedScene {
  const currencyWallets = Object.fromEntries(
    wallets.map(wallet => [wallet.id, wallet])
  )
  const watchers = new Set<(value: unknown) => void>()
  const account: any = {
    currencyConfig: { bitcoin: wallets[0].currencyConfig },
    currencyWallets,
    watch: (name: string, callback: (value: unknown) => void) => {
      if (name === 'currencyWallets') watchers.add(callback)
      return () => watchers.delete(callback)
    }
  }
  const state: FakeState = { core: { account } }
  const makeElement = (walletId: string): React.ReactElement => (
    <FakeProviders initialState={state}>
      <WalletDetails
        {...fakeWalletsTabSceneProps('walletDetails', {
          tokenId,
          walletId
        })}
      />
    </FakeProviders>
  )
  const rendered = render(makeElement(wallets[0].id))
  return {
    rendered,
    drawn: () => {
      const { searching, wallet } =
        rendered.UNSAFE_getByType(TransactionListTop).props
      const txids = rendered
        .UNSAFE_queryAllByType(TransactionView)
        .map(({ props }) => props.transaction.txid)
      const status =
        txids.length > 0
          ? 'list'
          : rendered.UNSAFE_queryByType(EmptyLoader) != null
          ? 'loading'
          : rendered.UNSAFE_queryByType(BuyCrypto) != null
          ? 'empty'
          : 'nothing'
      return { searching, status, txids, wallet: wallet.id }
    },
    openWallet: walletId => {
      rendered.rerender(makeElement(walletId))
    },
    redrawContent: () => {
      act(() => {
        account.currencyWallets = { ...account.currencyWallets }
        for (const callback of watchers) callback(account.currencyWallets)
      })
    },
    search: text => {
      const { onCancel, onChangeText, onFocus } =
        rendered.UNSAFE_getByType(SearchFooter).props
      act(() => {
        if (text == null) onCancel()
        else if (text === '') onFocus()
        else onChangeText(text)
      })
    }
  }
}

describe('WalletDetailsScene', () => {
  const txids = ['aa', 'ab', 'bb', 'bc', 'cc', 'cd', 'dd']

  it('fades the first transactions in, and a search', async () => {
    const wallet = makeWallet('one', txids, 60)
    const { rendered, drawn, search } = renderScene([wallet])
    expect(drawn().status).toBe('loading')
    expect(await countFades(rendered, 600)).toBe(1)
    const idle = {
      searching: false,
      status: 'list',
      txids: ['aa', 'ab', 'bb', 'bc', 'cc'],
      wallet: 'one'
    }
    expect(drawn()).toEqual(idle)

    // Focusing the search field:
    search('')
    expect(drawn()).toEqual(idle)
    expect(await countFades(rendered, 600)).toBe(1)
    expect(drawn()).toEqual({ ...idle, searching: true })

    // A letter that changes the rows, which stay until the results are in:
    search('b')
    await passTime(40)
    expect(drawn()).toEqual({ ...idle, searching: true })
    expect(await countFades(rendered, 700)).toBe(1)
    expect(drawn().txids).toEqual(['ab', 'bb', 'bc'])

    // One without any results:
    search('bx')
    expect(await countFades(rendered, 700)).toBe(1)
    expect(drawn()).toEqual({
      searching: true,
      status: 'nothing',
      txids: [],
      wallet: 'one'
    })

    // Ending the search:
    search(undefined)
    expect(await countFades(rendered, 700)).toBe(1)
    expect(drawn()).toEqual(idle)
    rendered.unmount()
  })

  it('starts no fade for a letter that changes nothing', async () => {
    const wallet = makeWallet('one', ['b1', 'b2'], 60)
    const { rendered, drawn, search } = renderScene([wallet])
    await passTime(600)
    search('')
    await passTime(600)
    search('b')
    expect(await countFades(rendered, 700)).toBe(0)
    expect(drawn().txids).toEqual(['b1', 'b2'])
    rendered.unmount()
  })

  it('draws its content once for a typed letter', async () => {
    const wallet = makeWallet('one', txids, 60)
    const { rendered, drawn, search } = renderScene([wallet])
    await passTime(600)
    search('')
    await passTime(600)

    const drawTop = jest.mocked(TransactionListTop)
    drawTop.mockClear()
    search('b')
    await passTime(700)
    expect(drawn().txids).toEqual(['ab', 'bb', 'bc'])
    expect(drawTop).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('goes back to the top while the end of a search is invisible', async () => {
    const wallet = makeWallet('one', txids, 60)
    const { rendered, search } = renderScene([wallet])
    await passTime(600)
    const { scrollTo } = rendered.UNSAFE_getByType(ScrollView).instance
    const opacities: number[] = []
    jest.mocked(scrollTo).mockReset()
    jest.mocked(scrollTo).mockImplementation(() => {
      opacities.push(getFadeOpacity(rendered))
    })
    search('')
    await passTime(600)
    search('b')
    await passTime(700)
    expect(scrollTo).not.toHaveBeenCalled()

    search(undefined)
    await passTime(700)
    expect(jest.mocked(scrollTo).mock.calls).toEqual([
      [{ y: 0, animated: false }]
    ])
    expect(opacities).toEqual([0])
    jest.mocked(scrollTo).mockReset()
    rendered.unmount()
  })

  it('keeps the message of a search without results in view', async () => {
    const wallet = makeWallet('one', txids, 60)
    const { rendered, search } = renderScene([wallet])
    await passTime(600)
    const scrollView = rendered.UNSAFE_getByType(ScrollView)
    const { scrollTo, scrollToEnd } = scrollView.instance
    const resize = (): void => {
      act(() => {
        scrollView.props.onContentSizeChange(400, 900)
      })
    }
    search('')
    await passTime(600)
    search('b')
    await passTime(700)
    jest.mocked(scrollTo).mockClear()
    jest.mocked(scrollToEnd).mockClear()
    resize()
    expect(scrollTo).not.toHaveBeenCalled()
    expect(scrollToEnd).toHaveBeenCalledTimes(1)

    search('nothing like this')
    await passTime(700)
    jest.mocked(scrollTo).mockClear()
    jest.mocked(scrollToEnd).mockClear()
    resize()
    expect(scrollTo).toHaveBeenCalledWith({ y: 0, animated: false })
    expect(scrollToEnd).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('draws the old wallet until it is invisible', async () => {
    const one = makeWallet('one', ['aa'], 20)
    const two = makeWallet('two', ['bb'], 300)
    const { rendered, drawn, openWallet } = renderScene([one, two])
    await passTime(600)

    openWallet('two')
    await passTime(60)
    expect(drawn()).toEqual({
      searching: false,
      status: 'list',
      txids: ['aa'],
      wallet: 'one'
    })
    // It waits for the transactions, so there is only one fade:
    await passTime(140)
    expect(getFadeOpacity(rendered)).toBe(0)
    expect(await countFades(rendered, 700)).toBe(0)
    expect(getFadeOpacity(rendered)).toBe(1)
    expect(drawn()).toEqual({
      searching: false,
      status: 'list',
      txids: ['bb'],
      wallet: 'two'
    })
    rendered.unmount()
  })

  it('shows the loader when the transactions take too long', async () => {
    const one = makeWallet('one', ['aa'], 20)
    const two = makeWallet('two', ['bb'], 1500)
    const { rendered, drawn, openWallet } = renderScene([one, two])
    await passTime(600)

    openWallet('two')
    expect(await countFades(rendered, 1000)).toBe(1)
    expect(getFadeOpacity(rendered)).toBe(1)
    expect(drawn()).toMatchObject({ status: 'loading', wallet: 'two' })

    // The late rows replace it behind another fade:
    expect(await countFades(rendered, 1200)).toBe(1)
    expect(drawn().txids).toEqual(['bb'])
    rendered.unmount()
  })

  it('fades out a token that the user deletes', async () => {
    const wallet = makeWallet('one', ['aa'], 20)
    wallet.enabledTokenIds = ['token']
    wallet.balanceMap.set('token', '1')
    wallet.currencyConfig = {
      ...wallet.currencyConfig,
      allTokens: {
        token: {
          currencyCode: 'TKN',
          denominations: [{ multiplier: '100', name: 'TKN' }],
          displayName: 'Token',
          networkLocation: undefined
        }
      }
    }
    const { rendered, drawn, openWallet, redrawContent } = renderScene(
      [wallet],
      'token'
    )
    await passTime(600)
    const { tokenId } = rendered.UNSAFE_getByType(TransactionListTop).props
    expect(tokenId).toBe('token')

    // The content is still fading out when its token is gone:
    wallet.currencyConfig = { ...wallet.currencyConfig, allTokens: {} }
    openWallet('one')
    redrawContent()
    expect(await countFades(rendered, 800)).toBe(1)
    expect(
      rendered.UNSAFE_getByType(TransactionListTop).props.tokenId
    ).toBeNull()
    expect(drawn().wallet).toBe('one')
    rendered.unmount()
  })

  it('shows balances and later transactions at once', async () => {
    const wallet = makeWallet('one', ['aa'], 20)
    const { rendered, drawn } = renderScene([wallet])
    await passTime(600)

    wallet.balanceMap = new Map([[null, '2']])
    await wallet.emit('watch balanceMap', wallet.balanceMap)
    expect(await countFades(rendered, 400)).toBe(0)

    wallet.txids = ['new', 'aa']
    await wallet.emit('newTransactions', [makeTx('new', 1)])
    expect(await countFades(rendered, 400)).toBe(0)
    expect(drawn().txids).toEqual(['new', 'aa'])
    rendered.unmount()
  })
})
