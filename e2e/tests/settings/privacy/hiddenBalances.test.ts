import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import type { ElementSelector, HierarchyNode } from '../../../core/device'
import {
  CARD_HIDDEN,
  CARD_SHOWN,
  readEditorBalance,
  tellsAmount
} from '../../../rigs/hiddenBalances'
import { nodesWhere } from '../../../rigs/readHierarchy'
import { makeDeviceContext } from '../../../test/deviceContext'
import { type FakeDevice, makeFakeDevice } from '../../../test/fakeDevice'
import { cliAnswer } from '../../../test/fakePeer'
import { assertWith, runOnScenes } from '../../../test/fakeScenes'
import { settle } from '../../../test/settle'
import type * as Mocks from '../../../test/walletSpecMocks'
import spec from './hiddenBalances.e2e'

type Scene =
  | 'Home'
  | 'Assets'
  | 'picker'
  | 'sorting'
  | 'wallet'
  | 'Receive'
  | 'Send'
  | 'editor'

/** The phone the mocked rigs move about. */
const mockPhone = {
  scene: 'Home' as Scene,
  hidden: false,
  /** The screen that shows its balance all the same. */
  leak: undefined as Scene | undefined,
  /** A card whose title says hidden over its digits, or rows with a blank for the dots. */
  half: undefined as 'card' | 'rows' | undefined,
  /** The one wallet whose row on Assets shows its amount all the same. */
  leakRow: undefined as string | undefined,
  /** When the wallets and their rates have loaded, which the card waits for. */
  loadedAt: 0,
  /** How often the picker was looked at, while it slides in. */
  pickerLooks: 0,
  /** The picker's own close button does nothing. */
  deadClose: false,
  /** The amount editor has its label and its fee, and no balance. */
  noBalance: false,
  /** The list that is sorted by hand never draws its rows. */
  emptyList: false,
  /** How often that list was looked at: its rows come after its button. */
  sortLooks: 0,
  /** The app shows balances again when it starts. */
  forgets: false,
  /** A tap on the card changes nothing once balances are hidden. */
  stuck: false,
  isIphone: false,
  /** How many taps on a tab are lost, and after how many that are not. */
  lostTabs: 0,
  goodTabs: 0,
  /** What lies over the scene, the uppermost first. */
  over: [] as string[]
}
const mockAnswer = (modal: string): void => {
  if (mockPhone.over[0] === modal) mockPhone.over.shift()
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
jest.mock('../../../rigs/navigation', () => ({
  // The tabs are the real ones, which tap and look:
  ...jest.requireActual<object>('../../../rigs/navigation'),
  goBack: async () => {}
}))
jest.mock('../../../rigs/savedAccounts', () => ({
  relaunchPastSurvey: async () => {
    if (mockPhone.forgets) mockPhone.hidden = false
  }
}))
jest.mock('../../../rigs/links', () => ({
  openAppLink: async () => {
    mockPhone.scene = 'Send'
    mockPhone.over = ['warning', 'offer']
  },
  acceptScamWarning: async () => {
    mockAnswer('warning')
  },
  declineGetCrypto: async () => {
    mockAnswer('offer')
  }
}))
jest.mock('../../../rigs/walletMenu', () => ({
  ...jest.requireActual<object>('../../../rigs/walletMenu'),
  openWallet: async () => {
    mockPhone.scene = 'wallet'
  }
}))

const node = (
  text: string | undefined,
  y: number,
  id?: string,
  children?: HierarchyNode[]
): HierarchyNode => ({
  id,
  text,
  bounds: { x: 10, y, width: 100, height: 20 },
  children
})

/** A text beside another, which starts `x` from the left. */
const at = (text: string, y: number, x: number): HierarchyNode => ({
  text,
  bounds: { x, y, width: 100, height: 20 }
})

/**
 * How many looks at the picker find it still on its way up: the one at its row,
 * the checkpoint's, and the first of those that are to close it.
 */
const SLIDING_LOOKS = 3

/** What the screen in front shows. */
function draw(): HierarchyNode[] {
  const { scene, hidden, leak, half } = mockPhone
  const isHidden = hidden && leak !== scene
  const crypto = isHidden ? '●●●●' : '0'
  const fiat = isHidden ? '$ ●●●● ' : '$0.00'
  const row = (prefix: string, name: string, code: string): HierarchyNode => {
    const leaks = prefix === 'walletListRow' && name === mockPhone.leakRow
    const [amount, value] = leaks
      ? ['₿ 0', '$0.00']
      : half === 'rows' && isHidden
      ? ['', '']
      : [`₿ ${crypto}`, fiat]
    const texts = [code, amount, '$10,000.00', value, '-1.20%', name]
    const id = `${prefix}.${name}.${code}`
    return mockPhone.isIphone
      ? node(texts.join(', '), 300, id)
      : node(
          undefined,
          300,
          id,
          texts.map(text => node(text, 300))
        )
  }
  const card = [
    {
      id: 'balanceCardToggle',
      bounds: { x: 0, y: 100, width: 300, height: 100 }
    },
    node(isHidden ? CARD_HIDDEN : CARD_SHOWN, 110),
    ...(Date.now() < mockPhone.loadedAt
      ? ['Loading…']
      : isHidden && half !== 'card'
      ? ['$', '●', '●']
      : ['$', '0', '1', '2']
    ).map(text => node(text, 150))
  ]
  switch (scene) {
    case 'Home':
      return [...card, node('View Assets', 80)]
    case 'Assets':
      return [
        ...card,
        node(undefined, 250, 'addButton'),
        row('walletListRow', 'Hidden Bitcoin', 'BTC'),
        row('walletListRow', 'Hidden Ether', 'ETH')
      ]
    case 'picker': {
      mockPhone.pickerLooks += 1
      const top = mockPhone.pickerLooks <= SLIDING_LOOKS ? 90 : 60
      // What opened it stays open behind it, and its own close button comes first:
      return [
        node('Send', 400),
        node(undefined, 400, 'modal-close-button'),
        node('Select Wallet to Send From', top),
        node(undefined, top, 'modal-close-button'),
        row('walletPickerRow', 'Hidden Bitcoin', 'BTC')
      ]
    }
    case 'sorting': {
      mockPhone.sortLooks += 1
      const { sortLooks, emptyList } = mockPhone
      const names = ['Hidden Bitcoin', 'Hidden Ether']
      return [
        // The clock of the phone's own status bar:
        node('3:20', 0),
        node('Done', 700),
        // The list before it fades out, still there for the look that finds the
        // sort modal gone and for the next, and its own rows come a moment later:
        ...(sortLooks <= 2
          ? [
              row('walletListRow', names[0], 'BTC'),
              row('walletListRow', names[1], 'ETH')
            ]
          : sortLooks === 3 || emptyList
          ? []
          : names.flatMap(name => [
              node(name, 320),
              node(isHidden ? '' : '₿ 0', 300)
            ]))
      ]
    }
    case 'wallet':
      return [
        node(undefined, 50, 'gearIcon'),
        node(`${crypto} BTC`, 100),
        node(isHidden ? '$ ●●●● USD' : '$0.00 USD', 130)
      ]
    case 'Receive':
      return [
        node('Receive to Hidden Bitcoin', 160),
        // One or the other, never both:
        node(isHidden ? 'Show Balance' : 'You have 0 BTC', 130),
        // The field for the amount to ask for:
        node('0 BTC', 200)
      ]
    case 'Send':
      return []
    case 'editor':
      return mockPhone.isIphone
        ? [
            node(
              `Fee, 0 BTC (<$0), Rate, 1 BTC = $10,000, Balance, ${
                isHidden ? '●●●●' : '0 BTC ($0.00)'
              }, Done`,
              100
            )
          ]
        : [
            // Send is read behind the editor, with an amount and a name of its
            // own level with the label:
            at('0 BTC', 102, 200),
            // It can have such a label too, with an amount beside it:
            node('Balance', 60),
            at('0 BTC', 62, 120),
            node('Balance', 100),
            at('0 BTC', 102, 5),
            at('Hidden Bitcoin', 102, 130),
            ...(mockPhone.noBalance
              ? []
              : [at(isHidden ? '●●●●' : '0 BTC ($0.00)', 102, 120)]),
            at('0 BTC ($0.00)', 200, 120)
          ]
  }
}

function makePhone(): FakeDevice {
  const device = makeFakeDevice()
  device.hierarchy = async () => {
    await new Promise(resolve => setTimeout(resolve, 500))
    return { children: draw() }
  }
  const moves: Record<string, Scene> = {
    'To Another Wallet/Exchange': 'picker',
    'Manual sort': 'sorting',
    Done: 'Assets',
    Receive: 'Receive',
    Home: 'Home',
    Assets: 'Assets',
    'Enter Value': 'editor'
  }
  const tapOn = device.tapOn.bind(device)
  device.tapOn = async (...args) => {
    const { text, id, point } = args[0] as ElementSelector & { point?: string }
    if (id === 'balanceCardToggle' && !(mockPhone.stuck && mockPhone.hidden)) {
      mockPhone.hidden = !mockPhone.hidden
    }
    const isTab = text === '^Home$' || text === '^Assets$'
    if (isTab && mockPhone.goodTabs > 0) mockPhone.goodTabs -= 1
    else if (isTab && mockPhone.lostTabs > 0) {
      mockPhone.lostTabs -= 1
      return await tapOn({ point: '0, 0' })
    }
    const label = Object.keys(moves).find(
      key =>
        text === key ||
        (text != null && text.startsWith('^') && new RegExp(text).test(key))
    )
    if (label != null && mockPhone.over.length === 0) {
      mockPhone.scene = moves[label]
    }
    if (mockPhone.scene === 'picker') {
      // The other close button lies over a wallet, which opens Send:
      const y = Number(point?.split(',')[1] ?? (id == null ? 0 : 410))
      if (y === 70 && !mockPhone.deadClose) mockPhone.scene = 'Home'
      if (y === 410) Object.assign(mockPhone, { scene: 'Send', over: ['Send'] })
    }
    return await tapOn({ point: '0, 0' })
  }
  assertWith(device, ({ text, id }) =>
    nodesWhere({ children: draw() }, node =>
      id != null ? node.id === id : text != null && node.text === text
    ).at(0)
  )
  return device
}

const run = async (scenario: string): ReturnType<typeof runOnScenes> =>
  await runOnScenes(spec.scenarios[scenario], makePhone(), {
    platform: () => (mockPhone.isIphone ? 'ios' : 'android'),
    cli: async ([command]: string[]) => {
      const answer =
        command === 'create-currency-wallet'
          ? { walletId: 'wallet-1' }
          : command === 'get-addresses'
          ? { addresses: [{ publicAddress: 'address-1' }] }
          : { plugins: ['bitcoin', 'ethereum'] }
      return { ...cliAnswer(answer), json: answer }
    }
  })

describe('the hidden balances spec', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    Object.assign(mockPhone, {
      scene: 'Home',
      hidden: false,
      leak: undefined,
      half: undefined,
      leakRow: undefined,
      loadedAt: 0,
      pickerLooks: 0,
      deadClose: false,
      noBalance: false,
      emptyList: false,
      sortLooks: 0,
      forgets: false,
      stuck: false,
      isIphone: false,
      lostTabs: 0,
      goodTabs: 0,
      over: []
    })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it.each([false, true])(
    'passes when every screen hides them (iPhone: %s)',
    async isIphone => {
      mockPhone.isIphone = isIphone
      const { error, reached } = await run('everyScreen')
      expect(error).toBeUndefined()
      expect(reached).toEqual([
        'hidden-on-home',
        'hidden-in-picker',
        'hidden-on-assets',
        'hidden-while-sorting',
        'hidden-in-wallet',
        'hidden-on-receive',
        'hidden-after-restart',
        'shown-again'
      ])
    }
  )

  it.each<[Scene, string]>([
    ['Home', 'The balance card of Home says "Total Balance"'],
    ['picker', 'The wallet picker does not keep the balances hidden'],
    ['Assets', 'The balance card of Assets says "Total Balance"'],
    ['sorting', 'The list that is sorted by hand does not keep'],
    ['wallet', "The wallet's own scene does not keep"],
    ['Receive', 'Receive does not keep the balances hidden: it shows "You have']
  ])('fails when %s shows a balance', async (leak, message) => {
    mockPhone.leak = leak
    const { error } = await run('everyScreen')
    expect(String(error)).toContain(message)
  })

  it.each(['card', 'rows'] as const)(
    'fails when the %s has its title hidden and no dots',
    async half => {
      mockPhone.half = half
      expect(String((await run('everyScreen')).error)).toContain(
        half === 'card'
          ? 'The balance card of Home says "Unhide Balance" with no dots'
          : 'hidden: it has 0 hidden amounts, fewer than 1'
      )
    }
  )

  it("fails when one wallet's row on Assets shows its amount under a hidden card", async () => {
    mockPhone.leakRow = 'Hidden Ether'
    expect(String((await run('everyScreen')).error)).toContain(
      `The wallet list's row of Hidden Ether does not keep the balances hidden: it shows "₿ 0`
    )
  })

  it('waits for a card that is loading, and names one that never ends', async () => {
    mockPhone.loadedAt = Date.now() + 40000
    expect((await run('everyScreen')).error).toBeUndefined()
    Object.assign(mockPhone, { scene: 'Home', hidden: false, sortLooks: 0 })
    mockPhone.loadedAt = Infinity
    const { error, reached } = await run('everyScreen')
    expect(String(error)).toContain(
      'The balance card of Home says "Total Balance" over "Loading…"'
    )
    expect(reached).toEqual([])
  })

  it('fails when the wallet picker does not close', async () => {
    mockPhone.deadClose = true
    const { error, reached } = await run('everyScreen')
    expect(String(error)).toContain('still Select Wallet to Send From')
    expect(reached.slice(-1)).toEqual(['hidden-in-picker'])
  })

  it('fails when the list that is sorted by hand has no rows', async () => {
    mockPhone.emptyList = true
    expect(String((await run('everyScreen')).error)).toContain(
      'The list that is sorted by hand does not keep the balances hidden: it never came up'
    )
  })

  it('taps a tab again after a lost tap, and never takes the other for it', async () => {
    mockPhone.lostTabs = 2
    expect((await run('everyScreen')).error).toBeUndefined()
    // Assets and Home have been opened once each, and then Assets never is:
    Object.assign(mockPhone, { scene: 'Home', hidden: false, sortLooks: 0 })
    Object.assign(mockPhone, { goodTabs: 2, lostTabs: 3 })
    const { error, reached } = await run('everyScreen')
    expect(String(error)).toContain('The tab "Assets" did not open after 3')
    expect(reached.slice(-1)).toEqual(['hidden-after-restart'])
  })

  it('fails when a restart shows them, or a tap does not', async () => {
    mockPhone.forgets = true
    expect(String((await run('everyScreen')).error)).toContain(
      'Home after a restart says "Total Balance"'
    )
    Object.assign(mockPhone, {
      scene: 'Home',
      hidden: false,
      forgets: false,
      sortLooks: 0
    })
    mockPhone.stuck = true
    expect(String((await run('everyScreen')).error)).toContain(
      'The balance card of Assets says "Unhide Balance" over dots'
    )
  })

  it.each([false, true])(
    'fails on a balance in the amount editor, and passes on a hidden one (iPhone: %s)',
    async isIphone => {
      mockPhone.isIphone = isIphone
      expect((await run('amountEditor')).error).toBeUndefined()
      Object.assign(mockPhone, {
        scene: 'Home',
        hidden: false,
        leak: 'editor'
      })
      expect(String((await run('amountEditor')).error)).toContain(
        'shows the balance "0 BTC ($0.00)" while balances are hidden'
      )
    }
  )

  it('says so when the amount editor never comes up, or has only its fee', async () => {
    const read = async (): Promise<string> =>
      await settle(readEditorBalance(makeDeviceContext(makePhone())))
    await expect(read()).rejects.toThrow('did not come up with its "Balance"')
    Object.assign(mockPhone, { scene: 'editor', noBalance: true })
    await expect(read()).rejects.toThrow('did not come up with its "Balance"')
    expect(tellsAmount('●●●●')).toBe(false)
  })
})
