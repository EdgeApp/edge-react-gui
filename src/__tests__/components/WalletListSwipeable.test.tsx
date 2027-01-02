import { describe, expect, it } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'
import { FlatList, Text } from 'react-native'

import { WalletListSwipeable } from '../../components/themed/WalletListSwipeable'
import { initialState as initialSettings } from '../../reducers/scenes/SettingsReducer'
import type { WalletListItem } from '../../types/types'
import { countFades, passTime } from '../../util/fake/fakeFades'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'
import {
  makeTestCurrencyInfo,
  makeTestWallet,
  makeTestWalletListItem,
  testTetherToken
} from '../../util/fake/fakeSearchTestData'

const insetStyle = {
  paddingBottom: 0,
  paddingLeft: 0,
  paddingRight: 0,
  paddingTop: 0
}
const ethereum = makeTestCurrencyInfo()

const makeWallet = (id: string): any => ({
  ...makeTestWallet(ethereum, `Name ${id}`),
  id
})
const alpha = makeTestWalletListItem(makeWallet('alpha'))
const beta = makeTestWalletListItem(makeWallet('beta'))
const gamma = makeTestWalletListItem(makeWallet('gamma'))
const alphaToken = makeTestWalletListItem(
  alpha.type === 'asset' ? alpha.wallet : makeWallet('alpha'),
  testTetherToken
)

interface Content {
  list: WalletListItem[]
  searching?: boolean
  searchText?: string
  walletsSort?: 'name' | 'manual'
}

interface RenderedList {
  rendered: ReturnType<typeof render>
  /** What the list draws: its rows, its header and its footer. */
  drawn: () => { keys: string[]; header: string; footer: string }
  update: (content: Content) => void
}

/** Each update makes a new store, so the whole state changes in one step. */
function renderList(
  initial: Content,
  activeWalletIds: string[] = []
): RenderedList {
  const account: any = {
    activeWalletIds,
    currencyConfig: {},
    currencyWalletErrors: {},
    currencyWallets: {},
    watch: () => () => {}
  }
  const makeElement = (content: Content): React.ReactElement => {
    const {
      list,
      searching = false,
      searchText = '',
      walletsSort = 'name'
    } = content
    const state: FakeState = {
      core: { account },
      sortedWalletList: list as any,
      ui: { settings: { ...initialSettings, walletsSort } }
    }
    const label = searching ? 'searching' : 'idle'
    return (
      <FakeProviders initialState={state}>
        <WalletListSwipeable
          footer={<Text>{`footer ${label}`}</Text>}
          header={<Text>{`header ${label}`}</Text>}
          insetStyle={insetStyle}
          navigation={fakeNavigation as any}
          searching={searching}
          searchText={searchText}
        />
      </FakeProviders>
    )
  }

  const rendered = render(makeElement(initial))
  return {
    rendered,
    drawn: () => {
      const { data, ListFooterComponent, ListHeaderComponent } =
        rendered.UNSAFE_getByType(FlatList).props
      return {
        keys: data.map((item: WalletListItem) => item.key),
        footer: ListFooterComponent.props.children,
        header: ListHeaderComponent.props.children
      }
    },
    update: content => {
      rendered.rerender(makeElement(content))
    }
  }
}

describe('WalletListSwipeable', () => {
  it('changes once, behind one fade, when a search starts and ends', async () => {
    const list = [alpha, beta]
    const { rendered, drawn, update } = renderList({ list })
    const idle = {
      keys: ['alpha', 'beta'],
      footer: 'footer idle',
      header: 'header idle'
    }
    expect(drawn()).toEqual(idle)

    update({ list, searching: true })
    expect(drawn()).toEqual(idle)
    await passTime(60)
    expect(drawn()).toEqual(idle)
    // A letter typed in the meantime joins this fade:
    update({ list, searching: true, searchText: 'be' })
    expect(drawn()).toEqual(idle)
    await passTime(400)
    expect(drawn()).toEqual({
      keys: ['beta'],
      footer: 'footer searching',
      header: 'header searching'
    })

    update({ list })
    expect(await countFades(rendered, 500)).toBe(1)
    expect(drawn()).toEqual(idle)
    rendered.unmount()
  })

  it('counts one fade for a search with a letter in between', async () => {
    const list = [alpha, beta]
    const { rendered, drawn, update } = renderList({ list })
    update({ list, searching: true })
    let steps = 0
    const fades = await countFades(rendered, 560, () => {
      // Halfway through the fade-out:
      if (++steps === 3) update({ list, searching: true, searchText: 'be' })
    })
    expect(fades).toBe(1)
    expect(drawn().keys).toEqual(['beta'])
    rendered.unmount()
  })

  it('does not draw its rows again as a fade starts', async () => {
    const list = [alpha, beta]
    const { rendered, drawn, update } = renderList({ list, searching: true })
    await passTime(20)
    const { props } = rendered.UNSAFE_getByType(FlatList)
    update({ list, searching: true, searchText: 'be' })
    await passTime(60)
    expect(rendered.UNSAFE_getByType(FlatList).props).toBe(props)
    await passTime(400)
    expect(drawn().keys).toEqual(['beta'])
    rendered.unmount()
  })

  it('fades for a letter only if the rows change', async () => {
    const list = [alpha, beta, gamma]
    const { rendered, drawn, update } = renderList({ list, searching: true })
    update({ list, searching: true, searchText: 'n' })
    expect(await countFades(rendered, 400)).toBe(0)
    update({ list, searching: true, searchText: 'name ga' })
    expect(await countFades(rendered, 500)).toBe(1)
    expect(drawn().keys).toEqual(['gamma'])
    rendered.unmount()
  })

  it('fades for a new sort order, and for what leaves or joins', async () => {
    const full = [alpha, alphaToken, beta]
    const { rendered, drawn, update } = renderList({ list: full })

    const steps: Content[] = [
      // The setting changes first, and the rows follow:
      { list: full, walletsSort: 'manual' },
      // The user archives a wallet:
      { list: [alpha, alphaToken], walletsSort: 'manual' },
      // The user removes a token:
      { list: [alpha], walletsSort: 'manual' },
      // The user adds a wallet:
      { list: [alpha, gamma], walletsSort: 'manual' }
    ]
    for (const step of steps) {
      update(step)
      expect(await countFades(rendered, 500)).toBe(1)
      expect(drawn().keys).toEqual(step.list.map(item => item.key))
    }
    rendered.unmount()
  })

  it('shows what syncing changes at once', async () => {
    const loading: WalletListItem = {
      type: 'loading',
      key: 'beta',
      walletId: 'beta'
    }
    const { rendered, drawn, update } = renderList({ list: [] }, [
      'alpha',
      'beta'
    ])
    const steps: WalletListItem[][] = [
      // The list as it opens:
      [alpha, loading],
      // The wallet loads:
      [alpha, beta],
      // Rates sort it differently:
      [beta, alpha],
      // A token arrives:
      [beta, alpha, alphaToken]
    ]
    for (const list of steps) {
      update({ list })
      expect(drawn().keys).toEqual(list.map(item => item.key))
      expect(await countFades(rendered, 400)).toBe(0)
    }
    rendered.unmount()
  })

  it('fades for a wallet that joins an open list, and as it loads', async () => {
    const makeLoading = (walletId: string): WalletListItem => ({
      type: 'loading',
      key: walletId,
      walletId
    })
    const { rendered, drawn, update } = renderList({ list: [] })
    const steps: WalletListItem[][] = [
      // The first wallet of an empty account:
      [makeLoading('alpha')],
      [alpha],
      // One more:
      [alpha, makeLoading('beta')],
      [alpha, beta]
    ]
    for (const list of steps) {
      update({ list })
      expect(await countFades(rendered, 500)).toBe(1)
      expect(drawn().keys).toEqual(list.map(item => item.key))
    }
    rendered.unmount()
  })
})
