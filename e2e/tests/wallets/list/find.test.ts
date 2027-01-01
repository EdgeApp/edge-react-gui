import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import type { ElementSelector, HierarchyNode } from '../../../core/device'
import { waitForOrder } from '../../../rigs/walletMenu'
import { dragFirstBelowSecond } from '../../../rigs/walletSort'
import { makeDeviceContext } from '../../../test/deviceContext'
import {
  commandFailure,
  type FakeDevice,
  makeFakeDevice
} from '../../../test/fakeDevice'
import { cliAnswer } from '../../../test/fakePeer'
import { assertWith, runOnScenes } from '../../../test/fakeScenes'
import { settle } from '../../../test/settle'
import type * as Mocks from '../../../test/walletSpecMocks'
import spec from './find.e2e'

interface Wallet {
  name: string
  code: string
  asset: string
}

/** The account and the phone, which the mocked rigs move about too. */
const mockState = {
  made: [] as Wallet[],
  recent: [] as string[],
  sort: 'manual',
  search: '',
  scene: 'list' as
    | 'list'
    | 'sort'
    | 'hand'
    | 'menu'
    | 'resync'
    | 'export'
    | 'receive',
  menuOf: '',
  side: '' as '' | 'request',
  isIphone: false,
  resynced: false,
  /** How often the resync question was looked at: it slides in after the first. */
  resyncLooks: 0,
  /** How many looks at the list sorted by hand still have the one before, too. */
  fading: 0,
  /** How many rows the phone shows at most. */
  shown: 9,
  fault: undefined as string | undefined
}

jest.mock('../../../rigs/launch', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').launch()
)
jest.mock('../../../rigs/login', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').login()
)
jest.mock('../../../rigs/modals', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').modals()
)
jest.mock('../../../rigs/cards', () => ({ dismissCard: async () => {} }))
jest.mock('../../../rigs/navigation', () => ({
  ...jest
    .requireActual<typeof Mocks>('../../../test/walletSpecMocks')
    .navigation(),
  goBack: async () => {
    mockState.scene = 'list'
  }
}))
jest.mock('../../../rigs/relogin', () => ({
  logoutAndBack: async () => {
    if (mockState.fault === 'loses the drag at a login') {
      mockState.made.reverse()
    }
  }
}))

const SEARCH = 'WalletListScene-SearchFooter'
const ASSETS: Record<string, [string, string]> = {
  bitcoin: ['BTC', 'Bitcoin'],
  ethereum: ['ETH', 'Ethereum'],
  bitcoincash: ['BCH', 'Bitcoin Cash'],
  dogecoin: ['DOGE', 'Dogecoin']
}
const rowId = ({ name, code }: Wallet): string =>
  `walletListRow.${name}.${code}`

/** The rows the app would show, with the fault of the test. */
function listed(): Wallet[] {
  const { made, recent, sort, search, fault } = mockState
  const by = (key: keyof Wallet): Wallet[] =>
    [...made].sort((a, b) => a[key].localeCompare(b[key]))
  const sorted =
    sort === 'manual' || fault === `ignores ${sort}`
      ? made
      : by(sort as keyof Wallet)
  if (search === '') return sorted
  const words = search.split(' ')
  const found = sorted.filter(wallet =>
    words[fault === 'matches any word' ? 'some' : 'every'](word =>
      Object.values(wallet).join(' ').toLowerCase().includes(word)
    )
  )
  const first =
    fault === 'forgets the recent wallet'
      ? []
      : found.filter(({ name }) => recent.includes(name))
  return [...first, ...found.filter(wallet => !first.includes(wallet))]
}

function makePhone(): FakeDevice {
  const device = makeFakeDevice()
  const box = (y: number, x = 88): HierarchyNode['bounds'] => ({
    x,
    y,
    width: 200,
    height: 60
  })
  const text = (label: string, y: number): HierarchyNode => ({
    text: label,
    bounds: box(y)
  })
  const id = (name: string, y: number, label?: string): HierarchyNode => ({
    id: name,
    text: label,
    bounds: box(y)
  })
  const nodes = (): HierarchyNode[] => {
    const { scene, search, menuOf, side, isIphone, fault } = mockState
    switch (scene) {
      case 'list':
        return [
          id('addButton', 100),
          id('sortButton', 130),
          ...listed()
            .slice(0, mockState.shown)
            .flatMap((wallet, i) => [
              id(rowId(wallet), 200 + i * 100),
              ...(side === 'request' && wallet.name === 'Apple Pie'
                ? [
                    id(`${rowId(wallet)}.request`, 200 + i * 100),
                    id(`${rowId(wallet)}.request.menu`, 200 + i * 100)
                  ]
                : [])
            ]),
          id(SEARCH, 800),
          id(`${SEARCH}.textInput`, 800, search),
          id(`${SEARCH}.clearIcon`, 800),
          id(`${SEARCH}.${isIphone ? 'cancel' : 'done'}Button`, 800)
        ]
      case 'sort':
        return [
          text('Sort Wallets', 300),
          text('Manual sort', 360),
          text('Sort by name', 420),
          text('Sort by currency code', 480),
          text('Sort by currency name', 540)
        ]
      case 'hand': {
        mockState.fading -= 1
        return [
          // The list before, in the order it had, comes first in the tree:
          ...(mockState.fading >= 0
            ? [...mockState.made]
                .reverse()
                .flatMap((wallet, i) => [
                  id(rowId(wallet), 200 + i * 100),
                  text(wallet.name, 200 + i * 100)
                ])
            : []),
          ...mockState.made.map(({ name }, i) => text(name, 200 + i * 80)),
          text('Done', 800)
        ]
      }
      case 'menu': {
        const explorer =
          menuOf === 'Apple Pie'
            ? fault !== 'hides the explorer from Ethereum'
            : fault === 'offers the explorer for Bitcoin'
        return [
          id('walletListMenu.walletSettings', 300),
          id('walletListMenu.resync', 360, 'Resync'),
          id(
            'walletListMenu.exportWalletTransactions',
            420,
            'Export Transactions'
          ),
          ...(explorer ? [id('walletListMenu.viewInExplorer', 480)] : [])
        ]
      }
      case 'resync': {
        mockState.resyncLooks += 1
        const low = mockState.resyncLooks === 1 ? 150 : 0
        // The menu stays open behind the question, with a "Resync" of its own:
        return [
          id('walletListMenu.walletSettings', 120),
          id('walletListMenu.resync', 190, 'Resync'),
          text('Resync Wallet', 300 + low),
          text('Resync', 400 + low),
          text('Cancel', 470 + low)
        ]
      }
      case 'receive':
        return [text('You have 0 ETH', 100)]
      case 'export':
        return fault === 'exports nothing'
          ? [id('addButton', 100), text('Export Transactions', 300)]
          : [text('Export Transactions', 100), text('Date Range', 200)]
    }
  }
  /** As Mason finds a text: the element that has just it before one that holds it. */
  const find = ({ text, id }: ElementSelector): HierarchyNode | undefined => {
    const all = nodes()
    if (id != null) return all.find(node => node.id === id)
    if (text == null) return undefined
    return (
      all.find(node => node.text === text) ??
      all.find(({ text: shown = '' }) =>
        /^\^.*\$$/.test(text)
          ? new RegExp(text).test(shown)
          : shown.includes(text)
      )
    )
  }
  const press = (what: string): void => {
    const { scene } = mockState
    if (scene === 'resync' && what !== 'Resync') {
      // A tap beside the question, on the menu behind it, cancels it:
      mockState.scene = 'list'
    } else if (scene === 'sort') {
      const sorts: Record<string, string> = {
        'Manual sort': 'manual',
        'Sort by name': 'name',
        'Sort by currency code': 'code',
        'Sort by currency name': 'asset'
      }
      if (what in sorts) {
        mockState.sort = sorts[what]
        mockState.scene = what === 'Manual sort' ? 'hand' : 'list'
        if (what === 'Manual sort') mockState.fading = 3
      }
    } else if (what === 'sortButton') mockState.scene = 'sort'
    else if (what === 'Done') mockState.scene = 'list'
    else if (what === `${SEARCH}.clearIcon`) mockState.search = ''
    else if (what === 'walletListMenu.resync') mockState.scene = 'resync'
    else if (what === 'walletListMenu.exportWalletTransactions') {
      mockState.scene = 'export'
    } else if (what === 'Resync') {
      mockState.resynced = true
      mockState.scene = 'list'
    } else if (what.endsWith('.request')) {
      if (mockState.fault !== 'opens no Receive') mockState.scene = 'receive'
    } else if (what.startsWith('walletListRow.')) {
      mockState.recent = [what.split('.')[1]]
      mockState.scene = 'export'
    }
  }

  const tapOn = device.tapOn.bind(device)
  const ok = async (): ReturnType<typeof tapOn> =>
    await tapOn({ point: '0, 0' })
  device.tapOn = async (...args) => {
    const params = args[0] as ElementSelector & { point?: string }
    let node: HierarchyNode | undefined
    if (params.point != null) {
      const y = Number(params.point.split(',')[1])
      // The clear button lies over the field it is in:
      node = nodes().filter(
        ({ bounds }) => bounds != null && bounds.y <= y && y <= bounds.y + 60
      )[mockState.scene === 'list' && y > 790 ? 2 : 0]
    } else node = find(params)
    if (node == null) throw commandFailure('not there')
    press(node.id ?? node.text ?? '')
    return await ok()
  }
  // A wallet's own scene, after its row was tapped, has nothing else to find:
  assertWith(device, selector =>
    selector.text?.includes('Receive') === true ? selector : find(selector)
  )
  device.longPressOn = async (...args) => {
    const { id = '' } = args[0] as ElementSelector
    mockState.menuOf = id.split('.')[1]
    mockState.scene = 'menu'
    return await ok()
  }
  device.inputText = async (...args) => {
    mockState.search = (args[0] as { text: string }).text
    return await ok()
  }
  device.swipe = async (...args) => {
    const { startX = 0, endX = 0 } = args[0] as {
      startX?: number
      endX?: number
    }
    mockState.side = endX > startX ? 'request' : ''
    return await ok()
  }
  device.dragAndDrop = async (...args) => {
    const { from, to } = args[0] as {
      from: { point: string }
      to: { point: string }
    }
    device.log.push({ command: 'dragAndDrop', params: args[0] })
    const rowAt = ({ point }: { point: string }): number =>
      Math.floor((Number(point.split(',')[1]) - 200) / 80)
    if (mockState.fault !== 'ignores the drag') {
      const { made } = mockState
      made.splice(rowAt(to), 0, made.splice(rowAt(from), 1)[0])
    }
    return await ok()
  }
  device.screenSize = async () => ({ width: 400, height: 900 })
  device.hierarchy = async () => {
    await new Promise(resolve => setTimeout(resolve, 500))
    return { children: nodes() }
  }
  return device
}

const run = async (): ReturnType<typeof runOnScenes> =>
  await runOnScenes(spec.scenarios.searchSortOptions, makePhone(), {
    platform: () => (mockState.isIphone ? 'ios' : 'android'),
    cli: async ([command, type = '', name = '']: string[]) => {
      let answer: object = { plugins: Object.keys(ASSETS) }
      if (command === 'create-currency-wallet') {
        const [code, asset] = ASSETS[type.split(':')[1]]
        mockState.made.push({ name: name.split('=')[1], code, asset })
        answer = { walletId: `wallet-${mockState.made.length}` }
      }
      return { ...cliAnswer(answer), json: answer }
    }
  })

describe('the wallet list spec', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    Object.assign(mockState, {
      made: [],
      recent: [],
      sort: 'manual',
      search: '',
      scene: 'list',
      menuOf: '',
      side: '',
      isIphone: false,
      resynced: false,
      resyncLooks: 0,
      fading: 0,
      shown: 9,
      fault: undefined
    })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it.each([false, true])(
    'passes on a list that works (iPhone: %s)',
    async isIphone => {
      mockState.isIphone = isIphone
      const { error, reached } = await run()
      expect(error).toBeUndefined()
      expect(reached).toEqual([
        'as-made',
        'searched',
        'sorted-by-name',
        'sorted-by-currencyCode',
        'sorted-by-currencyName',
        'sorted-by-hand',
        'no-explorer-for-bitcoin',
        'explorer-for-ethereum',
        'export-scene',
        'request-side',
        'receive-scene',
        'order-kept'
      ])
      expect(mockState.resynced).toBe(true)
    }
  )

  it.each([
    ['matches any word', 'searched for "apple doge", has'],
    ['forgets the recent wallet', 'searched for "apple", has'],
    ['ignores name', 'not walletListRow.Apple Pie.ETH, walletListRow.Apple Ta'],
    ['ignores code', 'not walletListRow.Mango Two.BCH, walletListRow.Zebra'],
    ['ignores asset', 'not walletListRow.Zebra Fund.BTC, walletListRow.Mango'],
    ['ignores the drag', 'After Zebra Fund was dragged below Apple Pie'],
    ['offers the explorer for Bitcoin', 'still walletListMenu.viewInExplorer'],
    ['hides the explorer from Ethereum', 'no walletListMenu.viewInExplorer'],
    ['exports nothing', 'no Date Range'],
    ['opens no Receive', 'no You have 0'],
    ['loses the drag at a login', 'The wallet list has the rows']
  ])('fails when the app %s', async (fault, message) => {
    mockState.fault = fault
    expect(String((await run()).error)).toContain(message)
  })

  it('holds the handle left of the names, and lets go past the next row', async () => {
    const wallet = (name: string): Wallet => ({ name, code: '', asset: '' })
    mockState.made = [wallet('One'), wallet('Two'), wallet('Three')]
    mockState.scene = 'hand'
    const device = makePhone()
    const ctx = makeDeviceContext(device)
    await settle(dragFirstBelowSecond(ctx, ['One', 'Two', 'Three']))
    expect(
      device.log.find(({ command }) => command === 'dragAndDrop')?.params
    ).toEqual({
      from: { point: '26, 230' },
      to: { point: '26, 330' },
      holdDuration: 500,
      duration: 1500
    })

    mockState.scene = 'hand'
    await expect(
      settle(dragFirstBelowSecond(ctx, ['Nobody', 'Two']))
    ).rejects.toThrow('did not come up with Nobody, Two: it has Two')
    // The list before never goes away, and has the wallets in the order asked for:
    mockState.fading = Infinity
    const mixed = settle(dragFirstBelowSecond(ctx, ['Three', 'One', 'Two']))
    await expect(mixed).rejects.toThrow('and the rows of the list before it')
  })

  it.each<[string, string[], number, boolean, boolean]>([
    // Columns: what shows, the order, the rows shown, on Android, on an iPhone
    ['all four rows, in order', ['A', 'B', 'C', 'D'], 4, true, true],
    ['three of the four rows, in order', ['A', 'B', 'C', 'D'], 3, true, false],
    ['two rows', ['A', 'B', 'C', 'D'], 2, false, false],
    ['no row', ['A', 'B', 'C', 'D'], 0, false, false],
    ['three rows, one out of its place', ['A', 'C', 'B', 'D'], 3, false, false]
  ])('judges an order by %s', async (_, names, shown, android, ios) => {
    const wallet = (name: string): Wallet => ({ name, code: 'X', asset: '' })
    mockState.made = names.map(wallet)
    mockState.shown = shown
    for (const [platform, passes] of [
      ['android', android],
      ['ios', ios]
    ] as const) {
      const judged = settle(
        waitForOrder(
          makeDeviceContext(makePhone(), platform),
          ['A', 'B', 'C', 'D'].map(wallet)
        )
      )
      if (passes) await expect(judged).resolves.toBeUndefined()
      else await expect(judged).rejects.toThrow('The wallet list has the rows')
    }
  })
})
