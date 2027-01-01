import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import type { ElementSelector, HierarchyNode } from '../../../core/device'
import { NO_RESULT } from '../../../rigs/txSearch'
import { makeDeviceContext } from '../../../test/deviceContext'
import {
  commandFailure,
  type FakeDevice,
  makeFakeDevice
} from '../../../test/fakeDevice'
import { FRESH_ACCOUNT } from '../../../test/fakePeer'
import { settle } from '../../../test/settle'
import type * as Mocks from '../../../test/walletSpecMocks'
import spec from './search.e2e'

interface MockTx {
  name: string
  category?: string
  notes?: string
}

/** The names of real counterparties, which no failure may quote. */
const REAL = ['Real Person', 'Real Shop']

/** The wallet's transactions, and the phone the mocked rigs move about. */
const mockState = {
  txs: [] as MockTx[],
  all: false,
  search: '',
  isIphone: false,
  keyboard: false,
  /** The whole list's search field is on its way up with the keyboard. */
  moving: false,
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
jest.mock('../../../rigs/navigation', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').navigation()
)
jest.mock('../../../rigs/walletMenu', () => ({
  ...jest.requireActual<object>('../../../rigs/walletMenu'),
  waitForRows: async () => {}
}))
jest.mock('../../../rigs/txDetails', () => ({
  ...jest.requireActual<object>('../../../rigs/txDetails'),
  openWalletTransactions: async () => {},
  waitForTxRow: async () => {}
}))
jest.mock('../../../rigs/edgeCli', () => ({
  PHONE_SYNC_MS: 120000,
  cliRequirePlugins: async () => {},
  cliWaitForTransactions: async () => {},
  cliNewestTxid: async () => 'txid-1',
  cliWalletSync: async () => {},
  cliSaveTxMetadata: async (
    _ctx: unknown,
    _walletId: string,
    _txid: string,
    metadata: MockTx
  ) => {
    mockState.txs[0] = metadata
  }
}))

function makePhone(): FakeDevice {
  const device = makeFakeDevice()
  const field = (): string =>
    mockState.all
      ? 'TransactionListScene2-SearchFooter'
      : 'TransactionListScene-SearchFooter'
  const found = (): MockTx[] => {
    const { txs, search, fault } = mockState
    if (search === '' || fault === 'filters nothing') return txs
    if (fault === 'finds another row') return txs.slice(1, 2)
    return txs.filter(({ name, category = '', notes = '' }) =>
      [
        name,
        ...(fault === 'skips the notes' ? [] : [notes]),
        ...(fault === 'skips the category' ? [] : [category])
      ].some(text => text.toLowerCase().includes(search))
    )
  }
  /** Whether the fault of the test is that this element takes no tap. */
  const isDead = (name: string = ''): boolean => {
    const [, dead] = (mockState.fault ?? '').split('takes no tap on ')
    return dead != null && name.includes(dead)
  }
  const nodes = (): HierarchyNode[] => {
    const rows = found()
    const at = (y: number): HierarchyNode['bounds'] => ({
      x: 0,
      y,
      width: 100,
      height: 20
    })
    const button = mockState.isIphone ? 'cancelButton' : 'doneButton'
    return [
      ...rows.map(({ name }, i) => ({
        id: `txListRow_${name}`,
        text: name,
        bounds: at(100 + i * 30)
      })),
      ...(rows.length === 0 && mockState.fault !== 'says nothing of no result'
        ? [{ text: NO_RESULT, bounds: at(100) }]
        : []),
      { id: `${field()}.textInput`, text: mockState.search, bounds: at(700) },
      {
        id: `${field()}.clearIcon`,
        bounds: at(mockState.moving ? 850 : 750)
      },
      { id: `${field()}.${button}`, bounds: at(800) }
    ].filter(({ id }: HierarchyNode) => !isDead(id))
  }
  const tapOn = device.tapOn.bind(device)
  device.tapOn = async (...args) => {
    const { id, text, point } = args[0] as ElementSelector & { point?: string }
    // As Mason fails a tap: its words list what it saw on the screen.
    if (isDead(id ?? text)) {
      throw commandFailure(`not found; the screen shows ${REAL.join(', ')}`)
    }
    if (point === '50, 760') mockState.search = ''
    // A tap meant for what the keyboard covers goes to the keyboard:
    if (text === '^See All$' && !mockState.keyboard) {
      mockState.all = mockState.fault !== 'opens no list'
      mockState.moving = mockState.all
      if (mockState.fault === 'loses the search') mockState.search = ''
    }
    if (id?.endsWith('Button') === true) {
      if (nodes().every(node => node.id !== id)) throw new Error(`no ${id}`)
      if (mockState.fault !== 'keeps the search when closed') {
        mockState.search = ''
      }
    }
    return await tapOn({ point: '0, 0' })
  }
  device.inputText = async (...args) => {
    const { text } = args[0] as { text: string }
    mockState.keyboard = true
    mockState.search +=
      mockState.fault === 'loses letters' ? text.slice(1) : text
    return await tapOn({ point: '0, 0' })
  }
  device.waitForAnimationToEnd = async () => {
    mockState.moving = false
    return await tapOn({ point: '0, 0' })
  }
  device.pressKey = async () => {
    mockState.keyboard = false
    return await tapOn({ point: '0, 0' })
  }
  device.hierarchy = async () => {
    await new Promise(resolve => setTimeout(resolve, 500))
    return { children: nodes() }
  }
  return device
}

async function run(): Promise<{
  error: unknown
  shots: Array<boolean | undefined>
}> {
  const shots: Array<boolean | undefined> = []
  const ctx = {
    ...makeDeviceContext(makePhone(), mockState.isIphone ? 'ios' : 'android'),
    freshAccount: async () => FRESH_ACCOUNT,
    standingKeys: async () => ({
      walletId: 'wallet-1',
      name: 'Standing keys',
      transactions: 3
    }),
    checkpoint: async (_: string, { screenshot }: CheckpointOptions) => {
      shots.push(screenshot)
    }
  } as unknown as EdgeE2eContext
  const error = await settle(
    spec.scenarios.standingBitcoin(ctx).then(
      () => undefined,
      (error: unknown) => error
    )
  )
  return { error, shots }
}

describe('the transaction search spec', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    Object.assign(mockState, {
      txs: [{ name: 'Newest' }, ...REAL.map(name => ({ name }))],
      all: false,
      search: '',
      isIphone: false,
      keyboard: false,
      moving: false,
      fault: undefined
    })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it.each([false, true])(
    'passes on a search that works, with no picture (iPhone: %s)',
    async isIphone => {
      mockState.isIphone = isIphone
      const { error, shots } = await run()
      expect(error).toBeUndefined()
      expect(shots).toEqual([false, false, false])
    }
  )

  it('has Mason save nothing of a step that fails', () => {
    expect(spec.showsKeys).toBe(true)
  })

  it.each([
    ['loses letters', 'the field held "uokka"'],
    ['filters nothing', '"quokka" shows 3 payees'],
    ['finds another row', '"quokka" shows 1 payees, the one of'],
    ['skips the notes', '"numbat" shows 0 payees'],
    ['skips the category', '"wombat" shows 0 payees'],
    ['loses the search', '"wombat" shows 3 payees'],
    ['opens no list', "the wallet's own scene shows one"],
    ['says nothing of no result', `"zyzzyva" shows 0 payees, and not "`],
    ['keeps the search when closed', 'still shows 0 payees once its search'],
    ['takes no tap on textInput', 'No tap reached the search field'],
    ['takes no tap on See All', 'No tap reached "See All"'],
    ['takes no tap on doneButton', 'No tap reached the button that closes']
  ])(
    'fails when the app %s, and quotes no real row',
    async (fault, message) => {
      mockState.fault = fault
      const said = String((await run()).error)
      expect(said).toContain(message)
      for (const name of REAL) expect(said).not.toContain(name)
    }
  )
})
