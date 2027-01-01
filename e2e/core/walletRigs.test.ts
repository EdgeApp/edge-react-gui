import { beforeAll, describe, expect, it, jest } from '@jest/globals'
import accountbased from 'edge-currency-accountbased'
import utxo from 'edge-currency-plugins'

import { getUniqueWalletName } from '../../src/actions/CreateWalletActions'
import { CLI_DISABLED_PLUGINS } from '../../src/cli/engine/makeCoreContext'
import {
  filterWalletCreateItemListBySearchText,
  getCreateWalletList
} from '../../src/selectors/getCreateWalletList'
import { buildCurrencyPlugins } from '../../src/util/corePluginsTable'
import {
  createSelected,
  importSelected,
  openCreateList,
  selectAssets
} from '../rigs/createWallet'
import {
  peerAddress,
  peerHasType,
  peerWallets,
  waitForPeer
} from '../rigs/peerWallets'
import {
  type Bounds,
  elementsIn,
  READ_PAUSE_MS,
  readScreen,
  type ReadTiming
} from '../rigs/readHierarchy'
import {
  SEED_WALLET_TYPES,
  type SeedWallets,
  seedWallets
} from '../rigs/seedAddresses'
import { tapCenter } from '../rigs/tap'
import {
  answerPassword,
  archiveWallet,
  buttonNamed,
  chooseInMenu,
  findOnWalletList,
  literal,
  namedRow,
  openRestoreWallets,
  openWallet,
  openWalletMenu,
  readSecretModal,
  renameWallet,
  showWalletRow,
  togglePause,
  waitForPaused,
  waitForRows
} from '../rigs/walletMenu'
import {
  CLI_WALLET_PLUGINS,
  PRIVATE_KEY_IMPORTS,
  SEED_IMPORTS,
  WALLET_TYPE_ROWS,
  WALLET_TYPES,
  walletTypeGroups
} from '../rigs/walletTypes'
import { makeFakeCli } from '../test/fakeCli'
import { contextOf } from '../test/fakeContext'
import {
  commandFailure,
  type FakeDevice,
  makeFakeDevice
} from '../test/fakeDevice'
import { BY_BIP_UTILS, TEST_SEED, XPUB_BY_BIP_UTILS } from '../test/seedPhrase'
import type { EdgeE2eContext } from './context'
import { ELEMENT_TIMEOUT_MS, type HierarchyNode } from './device'
import { CheckpointFailure, HarnessError } from './result'

const HEIGHT = '2500000'

/** A clock that only the pauses move, and the reads when they take time. */
function fakeClock(): Required<ReadTiming> & {
  at: number
  pauses: number[]
} {
  const clock = {
    at: 0,
    pauses: [] as number[],
    now: () => clock.at,
    sleep: async (ms: number) => {
      clock.pauses.push(ms)
      clock.at += ms
    }
  }
  return clock
}

/**
 * Answers each read from `screen`, given its number from 0. A check that an
 * element is visible, or is not, looks three times before it fails.
 */
function showing(
  device: FakeDevice,
  screen: (read: number) => HierarchyNode[],
  onRead: () => void = () => {}
): void {
  const read = device.hierarchy.bind(device)
  let reads = 0
  device.hierarchy = async () => {
    await read()
    onRead()
    return { children: screen(reads++) }
  }
  const check =
    (command: string, wanted: boolean) =>
    async (selector: any): Promise<any> => {
      device.log.push({ command, params: selector })
      for (let look = 0; look < 3; ++look) {
        const shown = elementsIn({ children: screen(reads++) }).some(
          ({ id, text }) =>
            (selector.id ?? selector.text) != null &&
            (selector.id == null || id === selector.id) &&
            (selector.text == null || text === selector.text)
        )
        if (shown === wanted) return
      }
      throw commandFailure(`${command} ${selector.id ?? selector.text} failed`)
    }
  device.assertVisible = check('assertVisible', true)
  device.assertNotVisible = check('assertNotVisible', false)
}

const box = (y: number, height = 40, x = 0, width = 300): Bounds => ({
  x,
  y,
  width,
  height
})
const centre = ({ x, y, width, height }: Bounds): string =>
  `${Math.round(x + width / 2)}, ${Math.round(y + height / 2)}`

/** The steps a device was given, without its reads. */
const stepsOf = (device: FakeDevice): string[] =>
  device.steps().filter(step => step !== 'hierarchy')

describe('readScreen', () => {
  it('answers from a first read that passes, with no pause and no other read', async () => {
    const device = makeFakeDevice({ screen: ['Assets'] })
    const clock = fakeClock()
    const found = await readScreen(
      device,
      screen => screen.children?.[0]?.text,
      { ...clock, limitMs: 1000 }
    )
    expect(found).toBe('Assets')
    expect(device.steps()).toEqual(['hierarchy'])
    expect(clock.pauses).toEqual([])
  })

  it('makes three reads when each takes longer than the limit', async () => {
    const device = makeFakeDevice()
    const clock = fakeClock()
    showing(
      device,
      () => [],
      () => {
        clock.at += 20000
      }
    )
    const found = await readScreen<string>(device, () => undefined, {
      ...clock,
      limitMs: ELEMENT_TIMEOUT_MS
    })
    expect(found).toBeUndefined()
    expect(device.steps()).toHaveLength(3)
  })

  it('goes on until the limit when the reads are fast', async () => {
    const device = makeFakeDevice()
    const clock = fakeClock()
    await readScreen(device, () => undefined, { ...clock, limitMs: 5000 })
    expect(clock.at).toBe(5000)
    expect(clock.pauses).toEqual(Array(10).fill(READ_PAUSE_MS))
    expect(device.steps()).toHaveLength(11)
  })

  it('waits on the real clock by default', async () => {
    jest.useRealTimers()
    const device = makeFakeDevice()
    showing(device, read => (read === 0 ? [] : [{ text: 'Assets' }]))
    const started = Date.now()
    const found = await readScreen(device, ({ children }) => children?.[0], {
      limitMs: 1000
    })
    expect(found).toEqual({ text: 'Assets' })
    expect(Date.now() - started).toBeGreaterThanOrEqual(READ_PAUSE_MS - 10)
  })
})

describe('elementsIn and tapCenter', () => {
  it('lists every element, disabled with what it is in', () => {
    const elements = elementsIn({
      text: 'scene',
      children: [
        { id: 'button', enabled: false, children: [{ text: 'Next' }] },
        { text: 'Migrate' }
      ]
    })
    expect(
      elements.map(({ id, text, enabled }) => [id ?? text, enabled])
    ).toEqual([
      ['scene', true],
      ['button', false],
      ['Next', false],
      ['Migrate', true]
    ])
  })

  it('taps the middle of the bounds', async () => {
    const device = makeFakeDevice()
    await tapCenter(device, { bounds: { x: 10, y: 20, width: 5, height: 40 } })
    expect(device.steps()).toEqual(['tapOn 13, 40'])
  })
})

const INPUT = 'undefined.textInput'
const CLEAR = box(100, 20, 280, 20)

/** The create list with a search in its field and rows from the top. */
const createList = (search: string, keys: string[]): HierarchyNode[] => [
  { id: INPUT, text: search, bounds: box(100) },
  { id: 'undefined.clearIcon', bounds: CLEAR },
  ...keys.map((key, i) => ({
    id: `createWalletRow.${key}`,
    bounds: box(200 + 60 * i)
  }))
]
const rowPoint = (i: number): string => centre(box(200 + 60 * i))

describe('openCreateList', () => {
  it('opens the list and waits for its title', async () => {
    const title = 'Choose Wallets to Add'
    const device = makeFakeDevice({ screen: ['addButton', title] })
    await openCreateList(contextOf(device), 'phone')
    expect(device.steps()).toEqual([
      'tapOn addButton',
      `assertVisible ${title}`
    ])
  })
})

/** The same screen with its fields as an iPhone has them once they lost their id. */
const withoutIds = (nodes: HierarchyNode[], type: string): HierarchyNode[] =>
  nodes.map(({ id, ...node }) =>
    id === INPUT ? { ...node, type } : { id, ...node }
  )

describe('selectAssets', () => {
  const GROUPS = [
    { search: 'Bitcoin segwit', rows: ['btc49', 'btc44'] },
    { search: 'Dash', rows: ['dash'] }
  ]
  const DASH_LIST = createList('Dash', ['dash', 'dash-token'])
  /** An iPhone's field is found by two reads more, before the first search. */
  const SEARCH_TAP = `tapOn ${centre(box(100))}`

  it('finds a search field that has no id on an iPhone, and only there', async () => {
    const search = async (platform: 'ios' | 'android'): Promise<string[]> => {
      const device = makeFakeDevice({ screen: [INPUT] })
      showing(device, read =>
        withoutIds(createList(read < 2 ? '' : 'Dash', ['dash']), 'TextField')
      )
      await selectAssets(
        contextOf(device, [], platform),
        [{ search: 'Dash', rows: ['dash'] }],
        'phone',
        fakeClock()
      )
      return device.steps()
    }
    expect(await search('ios')).toEqual([
      'hierarchy',
      'hierarchy',
      SEARCH_TAP,
      'inputText Dash',
      'hierarchy',
      `tapOn ${rowPoint(0)}`,
      `tapOn ${centre(CLEAR)}`
    ])
    await expect(search('android')).rejects.toThrow(
      'the search field was not on the screen'
    )
  })

  it('fails when the list shows no field', async () => {
    const device = makeFakeDevice({ screen: [] })
    showing(device, () => [{ text: 'Assets' }])
    await expect(
      selectAssets(contextOf(device, [], 'ios'), GROUPS, 'phone', fakeClock())
    ).rejects.toThrow('The create list did not show its search field')
  })

  it('taps an iPhone’s field only once it has come to rest', async () => {
    const device = makeFakeDevice({ screen: [INPUT] })
    /** The list, with its field this far from where it comes to rest. */
    const slid = (by: number): HierarchyNode[] =>
      createList('Dash', ['dash']).map(node =>
        node.id === INPUT ? { ...node, bounds: box(100 + by) } : node
      )
    showing(device, read => slid([400, 90, 0][read] ?? 0))
    const run = async (): Promise<void> => {
      await selectAssets(
        contextOf(device, [], 'ios'),
        [GROUPS[1]],
        'phone',
        fakeClock()
      )
    }
    await run()
    expect(device.steps().slice(0, 6)).toEqual([
      ...Array(4).fill('hierarchy'),
      SEARCH_TAP,
      'inputText Dash'
    ])
    device.log.length = 0
    showing(device, slid)
    await expect(run()).rejects.toThrow('search field never came to rest')
    expect(stepsOf(device)).toEqual([])
  })

  it('types each search once, and taps its rows and the clear icon from one read', async () => {
    const device = makeFakeDevice({ screen: [INPUT] })
    showing(device, read =>
      read < 3
        ? createList('Bitcoin segwit', ['btc49', 'btc44', 'other'])
        : DASH_LIST
    )
    const logs: string[] = []
    const clock = fakeClock()
    await selectAssets(contextOf(device, logs, 'ios'), GROUPS, 'phone', clock)
    expect(device.steps()).toEqual([
      'hierarchy',
      'hierarchy',
      SEARCH_TAP,
      'inputText Bitcoin segwit',
      'hierarchy',
      `tapOn ${rowPoint(0)}`,
      `tapOn ${rowPoint(1)}`,
      `tapOn ${centre(CLEAR)}`,
      'inputText Dash',
      'hierarchy',
      `tapOn ${rowPoint(0)}`,
      `tapOn ${centre(CLEAR)}`
    ])
    expect(logs).toEqual(['create list: 3 rows tapped by 2 searches in 0.5 s'])
  })

  describe('with Next over the third row, as on a short phone', () => {
    // As the 1080x2340 phone has them, with the keyboard up and away:
    const NEXT = box(1155, 159, 400, 281)
    const LOW_NEXT = box(1900, 159, 400, 281)
    const ROWS = [667, 895, 1123].map((y, i) => ({
      id: `createWalletRow.row${i}`,
      bounds: box(y, 191, 27, 1026)
    }))
    const GROUP = { search: 'Filecoin', rows: ['row0', 'row1', 'row2'] }
    /** One row picked before, so that Next shows. */
    const FIRST = { search: 'Filecoin', rows: ['row0'] }
    /** Where an iPhone's icon goes with the Cancel button beside the field. */
    const MOVED_CLEAR = { ...CLEAR, x: CLEAR.x + 64 }
    const screenWith = (next: Bounds): HierarchyNode[] => [
      ...createList('Filecoin', []).slice(0, 1),
      {
        id: 'undefined.clearIcon',
        bounds: next === LOW_NEXT ? MOVED_CLEAR : CLEAR
      },
      ...ROWS,
      { id: 'nextButton', text: 'Next', bounds: next }
    ]

    it('taps that row once the keyboard is away, and takes the field again', async () => {
      const device = makeFakeDevice({ screen: [INPUT] })
      showing(device, read => screenWith(read < 4 ? NEXT : LOW_NEXT))
      await selectAssets(
        contextOf(device, [], 'ios'),
        [FIRST, GROUP],
        'phone',
        fakeClock()
      )
      expect(stepsOf(device).slice(5)).toEqual([
        `tapOn ${centre(ROWS[0].bounds)}`,
        `tapOn ${centre(ROWS[1].bounds)}`,
        'hideKeyboard',
        `tapOn ${centre(ROWS[2].bounds)}`,
        `tapOn ${centre(MOVED_CLEAR)}`,
        SEARCH_TAP
      ])
    })

    it('says so when the clear icon went with the keyboard', async () => {
      const device = makeFakeDevice({ screen: [INPUT] })
      showing(device, read =>
        read < 4
          ? screenWith(NEXT)
          : screenWith(LOW_NEXT).filter(
              ({ id }) => id !== 'undefined.clearIcon'
            )
      )
      const ctx = contextOf(device, [], 'ios')
      const failure = selectAssets(ctx, [FIRST, GROUP], 'phone', fakeClock())
      await expect(failure).rejects.toThrow(CheckpointFailure)
      await expect(failure).rejects.toThrow(
        'The search "Filecoin" lost its clear icon with the keyboard'
      )
    })

    it('blames no Next for a row that went with the keyboard', async () => {
      const lists: HierarchyNode[][] = [
        // The list without the row, another scene, and an app that crashed:
        screenWith(NEXT).filter(({ id }) => id !== 'createWalletRow.row2'),
        [{ text: 'Create Wallets' }],
        []
      ]
      for (const left of lists) {
        const device = makeFakeDevice({ screen: [INPUT] })
        showing(device, read => (read < 4 ? screenWith(NEXT) : left))
        const ctx = contextOf(device, [], 'ios')
        const failure = selectAssets(ctx, [FIRST, GROUP], 'phone', fakeClock())
        await expect(failure).rejects.toThrow(CheckpointFailure)
        await expect(failure).rejects.toThrow(
          /^The create list no longer shows createWalletRow\.row2 once the keyboard was put away$/
        )
      }
    })

    it('counts a row whose middle is just above Next as covered', async () => {
      // Its middle is 1218, and a sixth of Next's height is 26:
      const taps = async (y: number): Promise<string[]> => {
        const device = makeFakeDevice({ screen: [INPUT] })
        showing(device, read =>
          screenWith(read < 4 ? box(y, 159, 400, 281) : LOW_NEXT)
        )
        const ctx = contextOf(device, [], 'ios')
        await selectAssets(ctx, [FIRST, GROUP], 'phone', fakeClock())
        return stepsOf(device)
      }
      expect(await taps(1230)).toContain('hideKeyboard')
      expect(await taps(1260)).not.toContain('hideKeyboard')
    })

    it('takes no third row in the first group, before the app shows Next', async () => {
      const device = makeFakeDevice({ screen: [INPUT] })
      showing(device, () => screenWith(NEXT).slice(0, -1))
      const ctx = contextOf(device, [], 'ios')
      const failure = selectAssets(ctx, [GROUP], 'phone', fakeClock())
      await expect(failure).rejects.toThrow(HarnessError)
      await expect(failure).rejects.toThrow('pick a group of 2 at most first')
      expect(stepsOf(device)).toHaveLength(2)
    })

    it('fails without a tap on it when Next stays there', async () => {
      const device = makeFakeDevice({ screen: [INPUT] })
      showing(device, () => screenWith(NEXT))
      await expect(
        selectAssets(
          contextOf(device, [], 'ios'),
          [FIRST, GROUP],
          'phone',
          fakeClock()
        )
      ).rejects.toThrow(/^The Next button stayed over createWalletRow\.row2$/)
      expect(stepsOf(device)).not.toContain(`tapOn ${centre(ROWS[2].bounds)}`)
    })
  })

  it('never taps from a read of the old list, or with another text in the field', async () => {
    const device = makeFakeDevice({ screen: [INPUT] })
    showing(
      device,
      read =>
        [
          createList('', []),
          createList('', []),
          // The keyboard starts a word with a capital, so case is no sign:
          createList('DASH', ['btc49', 'dash']),
          createList('Das', ['dash']),
          DASH_LIST
        ][read]
    )
    await selectAssets(
      contextOf(device, [], 'ios'),
      [GROUPS[1]],
      'phone',
      fakeClock()
    )
    expect(device.steps()).toEqual([
      'hierarchy',
      'hierarchy',
      SEARCH_TAP,
      'inputText Dash',
      'hierarchy',
      'hierarchy',
      'hierarchy',
      `tapOn ${rowPoint(0)}`,
      `tapOn ${centre(CLEAR)}`
    ])
  })

  it('reads again after a first read of the old list that used the whole limit', async () => {
    const device = makeFakeDevice({ screen: [INPUT] })
    const clock = fakeClock()
    showing(
      device,
      read => (read < 3 ? createList('', ['btc49', 'dash']) : DASH_LIST),
      () => {
        clock.at += ELEMENT_TIMEOUT_MS
      }
    )
    await selectAssets(
      contextOf(device, [], 'ios'),
      [GROUPS[1]],
      'phone',
      clock
    )
    expect(stepsOf(device).slice(2)).toEqual([
      `tapOn ${rowPoint(0)}`,
      `tapOn ${centre(CLEAR)}`
    ])
    expect(device.steps().filter(step => step === 'hierarchy')).toHaveLength(4)
  })

  it('names the search, the missing row and what the field held', async () => {
    const device = makeFakeDevice({ screen: [INPUT] })
    showing(device, () => createList('Bitcoin segwit', ['btc49', 'other']))
    const failure = selectAssets(
      contextOf(device, [], 'ios'),
      GROUPS,
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      'The search "Bitcoin segwit" did not put createWalletRow.btc44 on top of the create list; the field held "Bitcoin segwit"'
    )
    expect(stepsOf(device)).toEqual([SEARCH_TAP, 'inputText Bitcoin segwit'])
  })

  it.each([
    [
      createList('Dsh', ['dash']),
      'the field held "Dsh": the phone dropped typed text or the app wrote over it (EdgeApp/edge-react-gui#6396), which cannot be told apart here'
    ],
    [
      createList('Dash', ['dash']).slice(1),
      'the search field was not on the screen'
    ]
  ])('fails with what is known of the field: %#', async (screen, said) => {
    const device = makeFakeDevice({ screen: [INPUT] })
    showing(device, () => screen)
    const failure = selectAssets(
      contextOf(device),
      [GROUPS[1]],
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      `did not put its rows on top of the create list; ${said}`
    )
  })

  it('names a plugin that only the build turns on as a fault of the setup', async () => {
    const run = async (rows: string[], held = 'Filecoin'): Promise<void> => {
      const device = makeFakeDevice({ screen: [INPUT] })
      showing(device, () => createList(held, rows))
      await selectAssets(
        contextOf(device),
        [{ search: 'Filecoin', rows: ['fil', 'fevm'], fromBuild: ['fil'] }],
        'phone',
        fakeClock()
      )
    }
    const off = run(['fevm'])
    await expect(off).rejects.toThrow(HarnessError)
    await expect(off).rejects.toThrow(/shows no fil, .*config\.json/)
    // Not when another row lacks too, is only out of order, or was not searched:
    await expect(run(['other'])).rejects.toThrow(CheckpointFailure)
    await expect(run(['fevm', 'fil'])).rejects.toThrow(CheckpointFailure)
    await expect(run(['fevm'], 'Filcoin')).rejects.toThrow(CheckpointFailure)
  })

  it('takes the rows from the top, however the read lists them', async () => {
    const device = makeFakeDevice({ screen: [INPUT] })
    showing(device, () => {
      const [field, clear, ...rows] = createList('Bitcoin segwit', [
        'btc49',
        'btc44'
      ])
      return [field, clear, ...rows.reverse()]
    })
    await selectAssets(
      contextOf(device, [], 'ios'),
      [GROUPS[0]],
      'phone',
      fakeClock()
    )
    expect(stepsOf(device).slice(2, 4)).toEqual([
      `tapOn ${rowPoint(0)}`,
      `tapOn ${rowPoint(1)}`
    ])
  })

  describe('on Android, whose rows show their switches', () => {
    const withSwitches = (on: boolean[]): HierarchyNode[] => [
      ...createList('Bitcoin segwit', ['btc49', 'btc44']),
      ...on.map((checked, i) => ({
        type: 'Switch',
        checked,
        bounds: box(205 + 60 * i, 30, 250, 40)
      }))
    ]
    const run = async (
      after: (read: number) => HierarchyNode[]
    ): Promise<FakeDevice> => {
      const device = makeFakeDevice({ screen: [INPUT] })
      showing(device, read =>
        read === 0 ? withSwitches([false, false]) : after(read)
      )
      await selectAssets(contextOf(device), [GROUPS[0]], 'phone', fakeClock())
      return device
    }

    it('goes on once every tapped row is switched on', async () => {
      const device = await run(read => withSwitches([true, read > 1]))
      expect(device.steps().slice(2)).toEqual([
        'hierarchy',
        `tapOn ${rowPoint(0)}`,
        `tapOn ${rowPoint(1)}`,
        'hierarchy',
        'hierarchy',
        `tapOn ${centre(CLEAR)}`
      ])
    })

    it('names the row whose tap did nothing, and taps it no second time', async () => {
      const failure = run(() => withSwitches([true, false]))
      await expect(failure).rejects.toThrow(CheckpointFailure)
      await expect(failure).rejects.toThrow(
        /does not show createWalletRow\.btc44 switched on after a tap: .* cannot be told apart/
      )
      await expect(failure).rejects.not.toThrow('no longer shows')
    })

    it('blames no tap for rows of a list that is gone', async () => {
      // The tap opened the next scene, or the app crashed:
      for (const left of [[{ text: 'Create Wallets' }], []]) {
        const failure = run(() => left)
        await expect(failure).rejects.toThrow(CheckpointFailure)
        await expect(failure).rejects.toThrow(
          /^The create list no longer shows createWalletRow\.btc49, createWalletRow\.btc44 after a tap$/
        )
      }
    })

    it('tells a row that is gone from one that is off', async () => {
      const failure = run(() =>
        withSwitches([false]).filter(({ id }) => id !== 'createWalletRow.btc44')
      )
      await expect(failure).rejects.toThrow(
        /^The create list no longer shows createWalletRow\.btc44 after a tap; The create list does not show createWalletRow\.btc49 switched on after a tap: /
      )
    })
  })
})

/** A button as Android lists it: the text inside what may be disabled. */
const button = (text: string, enabled = true): HierarchyNode => ({
  ...(enabled ? {} : { enabled: false }),
  children: [{ text, bounds: box(700) }]
})

describe('createSelected', () => {
  const screen = ['nextButton', 'Create Wallets']
  const TAPS = ['tapOn nextButton', 'tapOn Create Wallets']

  it('ends on the wallet list after one wallet', async () => {
    const device = makeFakeDevice({ screen })
    showing(device, read =>
      read < 2 ? [button('Create Wallets')] : [{ id: 'addButton' }]
    )
    await createSelected(
      contextOf(device),
      { ...fakeClock(), names: ['My Dash'], waitMs: 9000 },
      'phone'
    )
    expect(device.steps()).toEqual([...TAPS, ...Array(3).fill('hierarchy')])
  })

  it("ends on the completion scene once its Next is enabled, not on the create list's", async () => {
    const device = makeFakeDevice({ screen })
    showing(
      device,
      read =>
        [
          // On an iPhone, and on Android with the label inside:
          [{ id: 'nextButton', text: 'Next' }],
          [{ id: 'nextButton', children: [{ text: 'Next' }] }],
          [button('Next', false)],
          [button('Next')]
        ][read]
    )
    await createSelected(
      contextOf(device),
      { ...fakeClock(), names: ['My Dash'], waitMs: 9000 },
      'phone'
    )
    expect(device.steps()).toEqual([...TAPS, ...Array(4).fill('hierarchy')])
  })

  it('fails when Next stays disabled', async () => {
    const device = makeFakeDevice({ screen })
    showing(device, () => [button('Next', false)])
    const failure = createSelected(
      contextOf(device),
      { ...fakeClock(), names: ['My Dash'], waitMs: 9000 },
      'phone'
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      'The app did not finish creating the wallets within 9 s'
    )
  })

  it('says that no row was picked when the create list has no Next', async () => {
    const device = makeFakeDevice({ screen: [] })
    await expect(
      createSelected(
        contextOf(device),
        { ...fakeClock(), names: ['My Dash'], waitMs: 9000 },
        'phone'
      )
    ).rejects.toThrow('no row was picked')
  })

  it('takes no fault of the device for a row that was not picked', async () => {
    const device = makeFakeDevice({ screen })
    device.tapOn = async () => {
      throw new Error('device lost')
    }
    const failure = createSelected(
      contextOf(device),
      { ...fakeClock(), names: ['My Dash'], waitMs: 9000 },
      'phone'
    )
    await expect(failure).rejects.toThrow(/^device lost$/)
  })

  it('fails when the app went on as for one wallet of two', async () => {
    const device = makeFakeDevice({ screen })
    showing(device, () => [{ id: 'addButton' }])
    await expect(
      createSelected(
        contextOf(device),
        { ...fakeClock(), names: ['My Dash', 'My Doge'], waitMs: 9000 },
        'phone'
      )
    ).rejects.toThrow('with 2 rows tapped (My Dash, My Doge)')
  })

  describe('on an iPhone, whose rows show no switch', () => {
    /** A row whose texts are one label, which the text inside has too. */
    const row = (name: string, i: number): HierarchyNode => ({
      text: `BTC, ${name}, Done`,
      bounds: box(200 + 60 * i, 50),
      children: [{ text: name, bounds: box(210 + 60 * i, 20) }]
    })
    const names = ['My Bitcoin', 'My Bitcoin', 'My Dash']
    const run = async (
      lists: string[][]
    ): Promise<{ steps: string[]; error?: Error }> => {
      const device = makeFakeDevice({ screen })
      showing(device, read => [
        ...lists[Math.min(read, lists.length - 1)].map(row),
        button('Next')
      ])
      const error = await createSelected(
        contextOf(device, [], 'ios'),
        { ...fakeClock(), names, waitMs: 9000 },
        'phone'
      ).then(
        () => undefined,
        (error: unknown) => error as Error
      )
      return { steps: device.steps().slice(TAPS.length), error }
    }

    it('finds every picked wallet in the read that ended the wait', async () => {
      const { steps, error } = await run([names])
      expect(error).toBeUndefined()
      expect(steps).toEqual(['hierarchy'])
    })

    it('looks again further down for one that a read lacks', async () => {
      const { steps, error } = await run([names.slice(0, 2), ['My Dash']])
      expect(error).toBeUndefined()
      expect(steps).toEqual(['hierarchy', 'scroll DOWN', 'hierarchy'])
    })

    it('makes four looks at most', async () => {
      const looks = [
        'hierarchy',
        ...Array(3).fill(['scroll DOWN', 'hierarchy']).flat()
      ]
      const last = await run([[], [], [], names])
      expect(last.error).toBeUndefined()
      expect(last.steps).toEqual(looks)
      const late = await run([[], [], [], [], names])
      expect(late.error).toBeInstanceOf(CheckpointFailure)
      expect(late.steps).toEqual(looks)
    })

    it('names the wallet no row was picked for, one of two with a name too', async () => {
      const { error } = await run([['My Bitcoin', 'My Dash', 'My Doge']])
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(error?.message).toMatch(
        /tapped, and My Bitcoin is not among the wallets to create: .* cannot be told apart/
      )
    })
  })
})

describe('importSelected', () => {
  const NEXT = '^Next$'
  const NAMES = ['My Zcash']
  const keyField = box(200, 200)
  const heightField = box(500)
  const sceneText = box(120)
  /** The import scene, `lower` than where it comes to rest. */
  const importScene = (
    key: string,
    height: string,
    lower: number = 0
  ): HierarchyNode[] => [
    {
      text: 'Enter your private seed, private key, or active key',
      bounds: { ...sceneText, y: sceneText.y + lower }
    },
    {
      id: INPUT,
      text: key,
      bounds: { ...keyField, y: keyField.y + lower }
    },
    {
      id: INPUT,
      text: height,
      bounds: { ...heightField, y: heightField.y + lower }
    },
    button('Next')
  ]

  /** Drives the import, whose reads after Next answer `after` in turn. */
  const importWith = async (opts: {
    typed?: [string, string]
    /** The screen once the key was typed, where it is not the import scene. */
    left?: HierarchyNode[]
    /** How much lower the scene is in each read before the first tap. */
    slide?: (read: number) => number
    /** What a read before the first tap shows instead of the scene. */
    before?: (read: number) => HierarchyNode[] | undefined
    /** How long each read takes. */
    stall?: (read: number) => number
    after?: HierarchyNode[][]
    waitMs?: number
    platform?: 'android' | 'ios'
  }): Promise<FakeDevice> => {
    const {
      typed = [TEST_SEED, HEIGHT],
      left = importScene(...typed),
      slide = () => 0,
      before = () => undefined,
      stall = () => 0,
      after = [],
      waitMs = 60000,
      platform
    } = opts
    const device = makeFakeDevice({
      screen: ['nextButton', 'Import Wallets', NEXT]
    })
    const clock = fakeClock()
    let ended = 0
    let reads = 0
    showing(
      device,
      read => {
        const steps = device.steps()
        if (steps.includes(`tapOn ${NEXT}`)) {
          return after[Math.min(ended++, after.length - 1)]
        }
        const tapped = stepsOf(device).length > 2
        return steps.includes(`tapOn ${centre(sceneText)}`)
          ? left
          : (tapped ? undefined : before(read)) ??
              importScene(
                'Private Key or Private Seed',
                '',
                tapped ? 0 : slide(read)
              )
      },
      () => {
        clock.at += stall(reads++)
      }
    )
    const run = importSelected(
      contextOf(device, [], platform),
      {
        ...clock,
        names: NAMES,
        importText: TEST_SEED,
        birthdayHeight: HEIGHT,
        waitMs
      },
      'phone'
    )
    await run.catch((error: unknown) => {
      throw Object.assign(error as Error, { device })
    })
    return device
  }
  const failureOf = async (
    opts: Parameters<typeof importWith>[0]
  ): Promise<Error & { device: FakeDevice }> =>
    await importWith(opts).then(
      () => {
        throw new Error('it passed')
      },
      (error: unknown) => error as Error & { device: FakeDevice }
    )

  const TYPED = [
    'tapOn nextButton',
    'tapOn Import Wallets',
    `tapOn ${centre(heightField)}`,
    ...Array.from(HEIGHT).map(digit => `inputText ${digit}`),
    `tapOn ${centre(keyField)}`,
    `inputText ${TEST_SEED}`,
    `tapOn ${centre(sceneText)}`
  ]

  it('types the height and the seed in their fields, and only reads after Next', async () => {
    const device = await importWith({
      after: [
        importScene(TEST_SEED, HEIGHT),
        [button('Migrate', false), button('Next', false)],
        [button('Migrate'), button('Next')]
      ]
    })
    expect(stepsOf(device)).toEqual([...TYPED, `tapOn ${NEXT}`])
    // One read before the scene had gone, one that saw "Migrate", and one
    // more for Next:
    const steps = device.steps()
    expect(steps.slice(steps.indexOf(`tapOn ${NEXT}`) + 1)).toEqual(
      Array(3).fill('hierarchy')
    )
  })

  it('taps the height once two reads in a row have it in one place', async () => {
    const readsBefore = async (
      slide?: (read: number) => number
    ): Promise<number> => {
      const device = await importWith({
        slide,
        after: [[button('Migrate'), button('Next')]]
      })
      expect(stepsOf(device)).toEqual([...TYPED, `tapOn ${NEXT}`])
      return device
        .steps()
        .slice(0, device.steps().indexOf(`tapOn ${centre(heightField)}`))
        .filter(step => step === 'hierarchy').length
    }
    // The first read has the scene on its way in:
    expect(await readsBefore(read => (read === 0 ? 90 : 0))).toBe(3)
    // A scene at rest costs one read more than its first:
    expect(await readsBefore()).toBe(2)
  })

  it('taps the height when a read without it falls between two that have it in one place', async () => {
    const device = await importWith({
      before: read => (read === 1 ? [] : undefined),
      after: [[button('Migrate'), button('Next')]]
    })
    expect(stepsOf(device)).toEqual([...TYPED, `tapOn ${NEXT}`])
    const steps = device.steps()
    expect(
      steps
        .slice(0, steps.indexOf(`tapOn ${centre(heightField)}`))
        .filter(step => step === 'hierarchy')
    ).toHaveLength(3)
  })

  it('reads once more when the limit passes on a read without the field', async () => {
    // Two reads have it in different places, then one without it stalls
    // past the limit and the wait's last read, which starts after it, lacks
    // it too; the one more read has the field where the second did:
    const device = await importWith({
      slide: read => (read === 0 ? 90 : 0),
      before: read => (read === 2 || read === 3 ? [] : undefined),
      stall: read => (read === 2 ? ELEMENT_TIMEOUT_MS : 0),
      after: [[button('Migrate'), button('Next')]]
    })
    expect(stepsOf(device)).toEqual([...TYPED, `tapOn ${NEXT}`])
    const steps = device.steps()
    expect(
      steps
        .slice(0, steps.indexOf(`tapOn ${centre(heightField)}`))
        .filter(step => step === 'hierarchy')
    ).toHaveLength(5)
  })

  it.each<[string, (read: number) => number, number, string]>([
    [
      'lacks it',
      () => 0,
      4,
      "The import scene's birthday height field was seen and then not again, so nothing was typed"
    ],
    [
      'has it in another place',
      read => (read === 4 ? 45 : 0),
      3,
      "The import scene's birthday height field never came to rest: no read had it where the last read that had it did, so nothing was typed"
    ]
  ])(
    'types nothing when, after two reads with the field and a stalled one without, one more read %s',
    async (_, slide, lastEmpty, message) => {
      // Reads 0 and 1 have it in different places, read 2 lacks it and
      // ends past the limit, read 3, the wait's last, lacks it too, and
      // read 4 is the one more read:
      const error = await failureOf({
        slide: read => (read === 0 ? 90 : slide(read)),
        before: read => (read >= 2 && read <= lastEmpty ? [] : undefined),
        stall: read => (read === 2 ? ELEMENT_TIMEOUT_MS : 0)
      })
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(error.message).toBe(message)
      expect(error.message).not.toContain(TEST_SEED)
      expect(stepsOf(error.device)).toEqual(TYPED.slice(0, 2))
      expect(error.device.inputs).toEqual([])
      expect(
        error.device.steps().filter(step => step === 'hierarchy')
      ).toHaveLength(5)
    }
  )

  it('types nothing in a scene that never comes to rest', async () => {
    const error = await failureOf({ slide: read => 90 + read })
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(error.message).toBe(
      "The import scene's birthday height field never came to rest: no read had it where the last read that had it did, so nothing was typed"
    )
    expect(stepsOf(error.device)).toEqual(TYPED.slice(0, 2))
  })

  describe('typeKeys, after a read that outlasts the limit', () => {
    /**
     * The first read stalls past the limit and the third is the first with
     * the fields, so the wait ends with one read that had them; `extra` is
     * what the read after that shows.
     */
    const stalled = {
      stall: (read: number) => (read === 0 ? ELEMENT_TIMEOUT_MS : 0),
      before: (read: number) => (read < 2 ? [] : read === 3 ? extra : undefined)
    }
    let extra: HierarchyNode[] = []
    const readsBeforeTyping = (device: FakeDevice): number => {
      const steps = device.steps()
      const typing = steps.findIndex(step => step.startsWith('inputText'))
      return steps
        .slice(0, typing < 0 ? steps.length : typing)
        .filter(step => step === 'hierarchy').length
    }

    it('types the digits when one more read has the field in the same place', async () => {
      extra = importScene('Private Key or Private Seed', '')
      const device = await importWith({
        ...stalled,
        after: [[button('Migrate'), button('Next')]]
      })
      expect(stepsOf(device)).toEqual([...TYPED, `tapOn ${NEXT}`])
      expect(readsBeforeTyping(device)).toBe(4)
    })

    it.each<[string, () => HierarchyNode[], string]>([
      [
        'in another place',
        () => importScene('Private Key or Private Seed', '', 90),
        "The import scene's birthday height field never came to rest: no read had it where the last read that had it did, so nothing was typed"
      ],
      [
        'not at all',
        () => [],
        "The import scene's birthday height field was seen once and then not again, so nothing was typed"
      ]
    ])(
      'types nothing when one more read has the field %s',
      async (_, screen, message) => {
        extra = screen()
        const error = await failureOf(stalled)
        expect(error).toBeInstanceOf(CheckpointFailure)
        expect(error.message).toBe(message)
        expect(error.message).not.toContain(TEST_SEED)
        expect(stepsOf(error.device)).toEqual(TYPED.slice(0, 2))
        expect(error.device.inputs).toEqual([])
        expect(readsBeforeTyping(error.device)).toBe(4)
      }
    )

    it("fails with the app's own words when one more read shows a refusal", async () => {
      extra = [
        { text: 'Import Key Failed' },
        { text: 'These cannot be imported: Zcash.' }
      ]
      const error = await failureOf(stalled)
      expect(error.message).toBe(
        'Import Key Failed: These cannot be imported: Zcash.'
      )
      expect(error.device.inputs).toEqual([])
    })
  })

  it.each<[string, [string, string]]>([
    ['key', [TEST_SEED.slice(1), HEIGHT]],
    ['birthday height', [TEST_SEED, HEIGHT.slice(1)]]
  ])(
    'stops before Next when the %s field dropped a character',
    async (field, typed) => {
      const error = await failureOf({ typed })
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(error.message).toMatch(
        `The import scene's ${field} field does not hold what was typed: the phone dropped typed text or the app wrote over it`
      )
      expect(error.message).not.toContain('abandon')
      expect(stepsOf(error.device)).toEqual(TYPED)
    }
  )

  it.each<[string, HierarchyNode[]]>([
    ['the app crashed', []],
    ['the wallet list came up', [{ id: 'addButton' }]],
    ['one field alone is left', importScene(TEST_SEED, HEIGHT).slice(0, 2)]
  ])('takes no lost scene for mistyping, when %s', async (_, left) => {
    const error = await failureOf({ left })
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(error.message).toBe(
      'The import scene no longer shows its two fields after the key was typed'
    )
    expect(stepsOf(error.device)).toEqual(TYPED)
  })

  it('names the wallet an iPhone does not list once it has imported', async () => {
    const done = (...names: string[]): HierarchyNode[] => [
      ...names.map((text, i) => ({ text, bounds: box(200 + 60 * i) })),
      button('Migrate'),
      button('Next')
    ]
    await importWith({ platform: 'ios', after: [done(...NAMES)] })
    const error = await failureOf({ platform: 'ios', after: [done('My Dash')] })
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(error.message).toContain(
      'tapped, and My Zcash is not among the wallets to create'
    )
  })

  it('fails on "Import Key Failed" with its message, no step and no key', async () => {
    const error = await failureOf({
      after: [
        [
          ...importScene(TEST_SEED, HEIGHT),
          { text: 'Import Key Failed' },
          { text: TEST_SEED },
          { text: `Private Key, ${TEST_SEED}` },
          { text: 'These cannot be imported: Zcash.' }
        ]
      ]
    })
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(error.message).toBe(
      'Import Key Failed: These cannot be imported: Zcash.'
    )
    expect(stepsOf(error.device)).toEqual([...TYPED, `tapOn ${NEXT}`])
  })

  it('fails when the import scene never ends, with no step and no key', async () => {
    const error = await failureOf({ after: [importScene(TEST_SEED, HEIGHT)] })
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(error.message).toBe('The import scene never ended within 60 s')
    expect(stepsOf(error.device)).toEqual([...TYPED, `tapOn ${NEXT}`])
  })

  it.each<[string, HierarchyNode[]]>([
    ['its text alone is left', importScene(TEST_SEED, HEIGHT).slice(0, 1)],
    ['its fields alone are left', importScene(TEST_SEED, HEIGHT).slice(1, 3)]
  ])('still calls it the import scene when %s', async (_, screen) => {
    const error = await failureOf({ after: [screen] })
    expect(error.message).toBe('The import scene never ended within 60 s')
  })

  it.each<[string, HierarchyNode[]]>([
    ['the app crashed', []],
    ['another scene came', [{ text: TEST_SEED }, { id: 'addButton' }]]
  ])('says that the import scene went when %s', async (_, screen) => {
    const error = await failureOf({
      after: [importScene(TEST_SEED, HEIGHT), screen]
    })
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(error.message).toBe(
      'The import scene went, and no completion scene with "Migrate" came within 60 s'
    )
    expect(stepsOf(error.device)).toEqual([...TYPED, `tapOn ${NEXT}`])
  })

  it('gives both waits one limit', async () => {
    const error = await failureOf({
      after: [
        ...Array(100).fill(importScene(TEST_SEED, HEIGHT)),
        [button('Migrate', false), button('Next', false)]
      ]
    })
    expect(error.message).toBe(
      'The app did not finish importing the wallets within 60 s'
    )
    const steps = error.device.steps()
    const reads = steps.length - steps.indexOf(`tapOn ${NEXT}`) - 1
    // 50 s of the import scene leave 10 s for the wallets:
    expect(reads).toBe(101 + 21)
  })

  it('fails when the scene shows one field alone', async () => {
    const device = makeFakeDevice({ screen: ['nextButton', 'Import Wallets'] })
    showing(device, () => importScene('', '').slice(0, 2))
    await expect(
      importSelected(
        contextOf(device),
        {
          ...fakeClock(),
          names: NAMES,
          importText: TEST_SEED,
          birthdayHeight: HEIGHT,
          waitMs: 1000
        },
        'phone'
      )
    ).rejects.toThrow('did not show a field for the key')
    expect(device.inputs).toEqual([])
  })

  /** Runs the import against one screen that never changes. */
  const against = async (
    screen: HierarchyNode[]
  ): Promise<{ device: FakeDevice; error: Error }> => {
    const device = makeFakeDevice({
      screen: ['nextButton', 'Import Wallets', NEXT]
    })
    showing(device, () => screen)
    const error = await importSelected(
      contextOf(device),
      {
        ...fakeClock(),
        names: NAMES,
        importText: TEST_SEED,
        birthdayHeight: HEIGHT,
        waitMs: 1000
      },
      'phone'
    ).then(
      () => new Error('it passed'),
      (error: unknown) => error as Error
    )
    return { device, error }
  }

  it("fails with the app's own words when it refuses a chain before the scene", async () => {
    const { device, error } = await against([
      { text: 'Import Key Failed' },
      { text: 'These cannot be imported: Osmosis.' }
    ])
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(error.message).toBe(
      'Import Key Failed: These cannot be imported: Osmosis.'
    )
    expect(device.inputs).toEqual([])
  })

  it('tells the two fields by their place, however the read lists them', async () => {
    const [text, key, height, next] = importScene('', '')
    const { device } = await against([text, height, key, next])
    expect(stepsOf(device).slice(2, 3)).toEqual([
      `tapOn ${centre(heightField)}`
    ])
  })

  it('fails when the scene shows no text to put the keyboard away with', async () => {
    const { error } = await against(importScene('', '').slice(1))
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(error.message).toBe(
      'The import scene no longer shows its text after the key was typed'
    )
  })
})

describe('importSelected with a private key, which asks for no height', () => {
  const NEXT = '^Next$'
  // Made up for this test; no wallet of anyone's uses it:
  const KEY = `0x${'c1'.repeat(32)}`
  const keyField = box(200, 200)
  const sceneText = box(120)
  /** The scene, this far from where it comes to rest. */
  const importScene = (key: string, by = 0): HierarchyNode[] => [
    { text: 'Enter your private seed, private key', bounds: box(120 + by) },
    { id: INPUT, text: key, bounds: box(200 + by, 200) },
    button('Next')
  ]
  /** Imports the key; each read is what `screen` says of the steps so far. */
  const importKey = async (
    screen: (steps: string[]) => HierarchyNode[],
    platform: 'ios' | 'android' = 'android'
  ): Promise<{ device: FakeDevice; error?: Error }> => {
    const device = makeFakeDevice({
      screen: ['nextButton', 'Import Wallets', NEXT]
    })
    showing(device, () => screen(device.steps()))
    const error = await importSelected(
      contextOf(device, [], platform),
      { ...fakeClock(), names: ['My Solana'], importText: KEY, waitMs: 1000 },
      'phone'
    ).then(
      () => undefined,
      (error: unknown) => error as Error
    )
    return { device, error }
  }
  const TYPED = [
    'tapOn nextButton',
    'tapOn Import Wallets',
    `tapOn ${centre(keyField)}`,
    `inputText ${KEY}`,
    `tapOn ${centre(sceneText)}`
  ]
  const typedOrNot = (steps: string[]): HierarchyNode[] =>
    importScene(steps.includes(`inputText ${KEY}`) ? KEY : 'Private Key')

  it('types the key into the one field, and only reads after Next', async () => {
    const { device, error } = await importKey(steps =>
      steps.includes(`tapOn ${NEXT}`)
        ? [button('Migrate'), button('Next')]
        : typedOrNot(steps)
    )
    expect(error).toBeUndefined()
    expect(stepsOf(device)).toEqual([...TYPED, `tapOn ${NEXT}`])
  })

  it('taps the field where it comes to rest, once two reads have it there', async () => {
    let reads = 0
    const { device, error } = await importKey(steps =>
      steps.includes(`tapOn ${NEXT}`)
        ? [button('Migrate'), button('Next')]
        : reads < 2
        ? importScene('Private Key', [400, 90][reads++])
        : typedOrNot(steps)
    )
    expect(error).toBeUndefined()
    expect(stepsOf(device)).toEqual([...TYPED, `tapOn ${NEXT}`])
    const steps = device.steps()
    expect(
      steps
        .slice(0, steps.indexOf(TYPED[2]))
        .filter(step => step === 'hierarchy')
    ).toHaveLength(4)
  })

  it('types no key into a field that never comes to rest', async () => {
    let reads = 0
    const { device, error } = await importKey(() =>
      importScene('Private Key', 90 + reads++)
    )
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(error?.message).toBe(
      "The import scene's key field never came to rest: no read had it where the last read that had it did, so nothing was typed"
    )
    expect(device.inputs).toEqual([])
    expect(stepsOf(device)).toEqual(TYPED.slice(0, 2))
  })

  it('finds a field that has no id on an iPhone', async () => {
    const { device, error } = await importKey(
      steps =>
        steps.includes(`tapOn ${NEXT}`)
          ? [
              { text: 'SOL, My Solana', bounds: box(300) },
              button('Migrate'),
              button('Next')
            ]
          : withoutIds(typedOrNot(steps), 'TextView'),
      'ios'
    )
    expect(error).toBeUndefined()
    expect(stepsOf(device)).toEqual([...TYPED, `tapOn ${NEXT}`])
  })

  it('quotes no key when the app refuses it', async () => {
    const { error } = await importKey(steps =>
      steps.includes(`tapOn ${NEXT}`)
        ? [
            ...importScene(KEY),
            { text: 'Import Key Failed' },
            { text: 'Try another key' }
          ]
        : typedOrNot(steps)
    )
    expect(error?.message).toBe('Import Key Failed: Try another key')
  })

  it.each<[string, (steps: string[]) => HierarchyNode[], string]>([
    [
      'two fields',
      () => [...importScene(''), { id: INPUT, bounds: box(500) }],
      'did not show one field, for the key'
    ],
    [
      'a key the phone typed wrong',
      () => importScene(KEY.slice(1)),
      "scene's key field does not hold what was typed"
    ],
    [
      'no field once it was typed',
      steps =>
        steps.includes(`tapOn ${centre(sceneText)}`)
          ? [{ text: 'Assets' }]
          : typedOrNot(steps),
      'no longer shows its field after the key was typed'
    ],
    [
      'an import that never ends',
      typedOrNot,
      'The import scene never ended within 1 s'
    ]
  ])('fails, and quotes no key, on %s', async (_, screen, message) => {
    const { error } = await importKey(screen)
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(error?.message).toContain(message)
    expect(error?.message).not.toContain(KEY.slice(2, 12))
  })
})

describe('openWallet', () => {
  const ROW = 'walletListRow.My ETH.ETH'
  const row = { id: ROW, bounds: box(300, 70) }
  const open = async (
    screen: (taps: number, looks: number, swipes: number) => HierarchyNode[]
  ): Promise<{
    taps: number
    swipes: number
    logs: string[]
    error?: Error
  }> => {
    const device = makeFakeDevice({ bounds: box(0, 800, 0, 400) })
    const logs: string[] = []
    const countOf = (start: string): number =>
      device.steps().filter(step => step.startsWith(start)).length
    const taps = (): number => countOf(`tapOn ${centre(row.bounds)}`)
    const swipes = (): number => countOf('swipe')
    showing(device, () =>
      screen(taps(), countOf('assertVisible Receive'), swipes())
    )
    const error = await openWallet(
      contextOf(device, logs, 'ios'),
      { name: 'My ETH', code: 'ETH' },
      'phone'
    ).then(
      () => undefined,
      (error: unknown) => error as Error
    )
    return { taps: taps(), swipes: swipes(), logs, error }
  }

  it('taps the row where the read has it', async () => {
    const { taps, logs, error } = await open(taps =>
      taps > 0 ? [{ text: 'Receive' }] : [row]
    )
    expect([taps, logs, error]).toEqual([1, [], undefined])
  })

  it('taps again, and logs it, when a tap opened nothing', async () => {
    const { taps, logs, error } = await open(taps =>
      taps > 1 ? [{ text: 'Receive' }] : [row]
    )
    expect([taps, error]).toEqual([2, undefined])
    expect(logs).toEqual([`${ROW}: tap 1 opened no transaction list`])
  })

  // An iPhone's label may join the button's icon to its text:
  const list = [{ text: '\ue900 Receive' }]

  it.each([1, 3])(
    'takes a list that opened only after the look of tap %i, and scrolls nothing on it',
    async tap => {
      // The look answers before the list is there, the next read has it:
      let late = false
      let reads = 0
      const { taps, swipes, logs, error } = await open((taps, looks) => {
        if (taps < tap || looks < tap) return [row]
        // Each look reads three times:
        if (!late) {
          late = ++reads === 3
          return [row]
        }
        return list
      })
      expect([taps, error]).toEqual([tap, undefined])
      // A nudge is two swipes, and only the misses before it had one:
      expect(swipes).toBe(2 * (tap - 1))
      expect(logs).toHaveLength(tap)
    }
  )

  it('takes a list that opens while the row is looked for again', async () => {
    const { taps, swipes, logs, error } = await open((taps, looks, swipes) =>
      swipes > 0 ? list : [row]
    )
    expect([taps, swipes, error]).toEqual([1, 2, undefined])
    expect(logs).toEqual([`${ROW}: tap 1 opened no transaction list`])
  })

  it('takes no Receive for the list before a tap, or beside the row', async () => {
    const before = await open(taps => (taps > 0 ? list : [...list, row]))
    expect(before.taps).toBe(1)
    const beside = await open(() => [row, { text: 'x Receive' }])
    expect(beside.taps).toBe(3)
    expect(beside.error?.message).toContain('did not open after 3 taps')
  })

  it('fails when three taps open nothing, and under an open menu', async () => {
    const never = await open(() => [row])
    expect(never.taps).toBe(3)
    expect(never.error?.message).toContain('did not open after 3 taps')
    const covered = await open(() => [{ id: 'walletListMenu.walletSettings' }])
    expect(covered.taps).toBe(0)
    expect(covered.error?.message).toContain("A wallet's menu was open")
  })
})

describe('namedRow and literal', () => {
  const POLYGON = 'walletListRow.My Polygon (Split from My Ether).POL'

  it('finds a row whose name is no plain text, and nothing else', () => {
    const { id } = namedRow('My Polygon (Split from My Ether)', 'POL')
    const row = new RegExp(id)
    expect(row.test(POLYGON)).toBe(true)
    expect(row.test(`${POLYGON}.send`)).toBe(false)
    expect(
      row.test('walletListRow.My Arbitrum One (Split from My Ether).ETH')
    ).toBe(false)
    // As Mason would take the plain id:
    expect(new RegExp(POLYGON).test(POLYGON)).toBe(false)
  })

  it('leaves a name with no regex character as it is', () => {
    expect(namedRow('My Bitcoin', 'BTC')).toEqual({
      id: 'walletListRow.My Bitcoin.BTC'
    })
    expect(literal('At least one wallet.')).toBe('At least one wallet.')
    expect(literal('A (b).')).toBe('A \\(b\\)\\.')
  })
})

describe('openWalletMenu', () => {
  const SCREEN = { x: 0, y: 0, width: 400, height: 800 }
  const FOOTER = { id: 'WalletListScene-SearchFooter', bounds: box(650, 60) }
  const row = (code: string, y: number): HierarchyNode => ({
    id: `walletListRow.My ${code}.${code}`,
    bounds: box(y, 70)
  })
  const MENU = 'walletListMenu.walletSettings'
  let strokes: string[] = []
  let logs: string[] = []
  const open = async (
    screens: HierarchyNode[][],
    code: string,
    opensAt = 1
  ): Promise<FakeDevice> => {
    const device = makeFakeDevice({ bounds: SCREEN })
    let looks = 0
    showing(device, () => {
      const presses = pressesOf(device)
      const last = screens[Math.min(looks, screens.length - 1)]
      if (presses === 0) looks++
      return presses >= opensAt ? [...last, { id: MENU }] : last
    })
    strokes = []
    logs = []
    const foot = screens[0].includes(FOOTER) ? 650 : 800
    device.swipe = async ({ startY, endY }: any) => {
      strokes.push(startY > endY ? 'DOWN' : 'UP')
      // Clear of the header, and of the card a stroke would not get past:
      for (const y of [startY, endY]) {
        expect(y).toBeGreaterThan(120)
        expect(y).toBeLessThan(foot)
      }
      return undefined as any
    }
    await openWalletMenu(contextOf(device, logs), `My ${code}`, code, 'phone')
    return device
  }
  const PRESS = 'longPressOn walletListRow.My ETH.ETH'
  const OPENED = `assertVisible ${MENU}`
  const pressesOf = (device: FakeDevice): number =>
    device.steps().filter(step => step.startsWith('longPressOn')).length

  it('presses a row that is in the clear', async () => {
    const device = await open([[row('ETH', 300), FOOTER]], 'ETH')
    expect(stepsOf(device).slice(1)).toEqual([PRESS, OPENED])
    expect(logs).toEqual([])
  })

  it('scrolls a row out from under the footer, a card and the header', async () => {
    const card = { id: 'notifIp2Fa', bounds: box(500, 100) }
    const device = await open(
      [
        [row('ETH', 700), FOOTER],
        [row('ETH', 450), FOOTER, card],
        [row('ETH', 50), FOOTER, card],
        [row('ETH', 300), FOOTER, card]
      ],
      'ETH'
    )
    expect(strokes).toEqual(['DOWN', 'DOWN', 'UP'])
    expect(stepsOf(device).slice(1)).toEqual([PRESS, OPENED])
  })

  it('turns back at the end of a list that does not show the row', async () => {
    const end = [row('BTC', 200), row('ZEC', 300), FOOTER]
    const device = await open(
      [[row('BTC', 400), FOOTER], end, end, [row('ETH', 200), FOOTER]],
      'ETH'
    )
    expect(strokes).toEqual(['DOWN', 'DOWN', 'UP'])
    expect(stepsOf(device).slice(1)).toEqual([PRESS, OPENED])
  })

  it('does not count a row behind an open menu as shown', async () => {
    const device = makeFakeDevice({ bounds: SCREEN })
    showing(device, () => [row('ETH', 300), FOOTER, { id: MENU }])
    await expect(
      showWalletRow(contextOf(device), { name: 'My ETH', code: 'ETH' })
    ).rejects.toThrow("A wallet's menu is open over the row")
  })

  it('makes the strokes a row far off the screen needs after one read', async () => {
    const far = [row('ETH', 2000), FOOTER]
    const device = await open([far, [row('ETH', 300), FOOTER]], 'ETH')
    // 1420 to go, by strokes of 318:
    expect(strokes).toEqual(Array(5).fill('DOWN'))
    expect(device.steps().filter(step => step === 'hierarchy')).toHaveLength(2)
  })

  it('presses again, and logs it, when a press opened no menu', async () => {
    const device = await open([[row('ETH', 300), FOOTER]], 'ETH', 3)
    expect(pressesOf(device)).toBe(3)
    expect(logs).toEqual([
      'walletListRow.My ETH.ETH: long press 1 opened no menu',
      'walletListRow.My ETH.ETH: long press 2 opened no menu'
    ])
    // A nudge up and back before each press that is made again:
    expect(strokes).toEqual(['DOWN', 'UP', 'DOWN', 'UP'])
  })

  it('does not press again when the menu was only slow', async () => {
    const device = makeFakeDevice({ bounds: SCREEN })
    // The first look, the check's three after the press, the next look:
    showing(device, read =>
      read < 4
        ? [row('ETH', 300), FOOTER]
        : [row('ETH', 300), FOOTER, { id: MENU }]
    )
    await openWalletMenu(contextOf(device), 'My ETH', 'ETH', 'phone')
    expect(pressesOf(device)).toBe(1)
  })

  it.each([
    ['before its parenthesis', 'My Base.ETH', 'My Polygon '],
    [
      'as a pattern when that would find another row too',
      'My Polygon (Split from My BNB).POL',
      'My Polygon \\(Split from My Ether\\)\\.POL$'
    ]
  ])('presses a row %s', async (_, other, pressed) => {
    const device = makeFakeDevice({ bounds: SCREEN })
    const name = 'My Polygon (Split from My Ether)'
    const rows = [`${name}.POL`, `${name}.POL.send`, other].map(
      (suffix, i) => ({
        id: `walletListRow.${suffix}`,
        bounds: box(200 + 80 * i)
      })
    )
    showing(device, read => (read === 0 ? rows : [{ id: MENU }]))
    await openWalletMenu(contextOf(device), name, 'POL', 'phone')
    const prefix = pressed.endsWith('$') ? 'walletListRow\\.' : 'walletListRow.'
    expect(stepsOf(device)).toContain(`longPressOn ${prefix}${pressed}`)
  })

  it('waits for a menu that is open before the first press to go', async () => {
    const run = async (goesAt: number): Promise<FakeDevice> => {
      const device = makeFakeDevice({ bounds: SCREEN })
      showing(device, read => [
        row('ETH', 300),
        FOOTER,
        ...(read < goesAt || pressesOf(device) > 0 ? [{ id: MENU }] : [])
      ])
      await openWalletMenu(
        contextOf(device),
        'My ETH',
        'ETH',
        'phone',
        fakeClock()
      )
      return device
    }
    expect(pressesOf(await run(3))).toBe(1)
    const failure = run(Infinity)
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      "A wallet's menu stayed open before the one of walletListRow.My ETH.ETH was asked for"
    )
  })

  it('swipes nowhere on a phone that does not say how large it is', async () => {
    const device = makeFakeDevice()
    showing(device, () => [row('ETH', 300), FOOTER])
    let swipes = 0
    device.screenSize = async () => undefined
    device.swipe = async () => {
      if (++swipes > 50) throw new Error('it swipes without end')
      return undefined as any
    }
    const failure = openWalletMenu(contextOf(device), 'My ETH', 'ETH', 'phone')
    await expect(failure).rejects.toThrow(HarnessError)
    await expect(failure).rejects.toThrow('did not say how large its screen is')
    expect(swipes).toBe(0)
  })

  it('makes 20 strokes at most after one read', async () => {
    const far = [row('ETH', 90000), FOOTER]
    await open([far, [row('ETH', 300), FOOTER]], 'ETH')
    expect(strokes).toHaveLength(20)
  })

  it('takes no fault of the device for a missed press', async () => {
    const device = makeFakeDevice({ bounds: SCREEN })
    showing(device, () => [row('ETH', 300), FOOTER])
    device.assertVisible = async () => {
      throw new Error('device lost')
    }
    await expect(
      openWalletMenu(contextOf(device), 'My ETH', 'ETH', 'phone')
    ).rejects.toThrow('device lost')
    expect(pressesOf(device)).toBe(1)
  })

  it('fails when three presses open no menu', async () => {
    await expect(open([[row('ETH', 300), FOOTER]], 'ETH', 4)).rejects.toThrow(
      'The menu of walletListRow.My ETH.ETH did not open after 3 long presses'
    )
  })

  it('gives up on a row that never shows, and names it', async () => {
    await expect(open([[row('BTC', 200)]], 'ETH')).rejects.toThrow(
      'The wallet list never showed the row walletListRow.My ETH.ETH'
    )
  })
})

describe('chooseInMenu and answerPassword', () => {
  it('taps the option by its id', async () => {
    const device = makeFakeDevice({ screen: ['walletListMenu.getSeed'] })
    await chooseInMenu(contextOf(device), 'getSeed', 'phone')
    expect(device.steps()).toEqual(['tapOn walletListMenu.getSeed'])
  })

  it('submits exactly the right password after a refused one', async () => {
    const FIELD = 'textInputModal.textInput'
    const ICON = 'textInputModal.clearIcon'
    const device = makeFakeDevice({ screen: [FIELD, ICON] })
    // A field that keeps its text after a refusal:
    let held = ''
    const submitted: string[] = []
    const { tapOn, inputText, pressKey } = device
    device.tapOn = async (params: any) => {
      if (params.id === ICON) held = ''
      return await tapOn(params)
    }
    device.inputText = async (params: any) => {
      held += params.text
      return await inputText(params)
    }
    device.pressKey = async (params: any) => {
      submitted.push(held)
      return await pressKey(params)
    }
    await answerPassword(contextOf(device), 'wrong', undefined, 'phone')
    await answerPassword(contextOf(device), 'right', { again: true }, 'phone')
    expect(submitted).toEqual(['wrong', 'right'])
    expect(device.steps()).toEqual([
      `tapOn ${FIELD}`,
      'inputText wrong',
      'pressKey Enter',
      `tapOn ${FIELD}`,
      `tapOn ${ICON}`,
      'inputText right',
      'pressKey Enter'
    ])
    expect(device.inputs.map(({ field }) => field)).toEqual([FIELD, FIELD])
  })
})

describe('walletTypes', () => {
  /**
   * The 44 TestRail cases for creating a wallet, as a count for each of 42
   * plugins: Litecoin and DigiByte have two each.
   */
  const TESTRAIL_CASES: Record<string, number> = {
    ...{ bitcoin: 1, bitcoincash: 1, litecoin: 2, dash: 1, qtum: 1, zcoin: 1 },
    ...{ ufo: 1, digibyte: 2, dogecoin: 1, feathercoin: 1, groestlcoin: 1 },
    ...{ pivx: 1, vertcoin: 1, ecash: 1 },
    ...{ ethereum: 1, zksync: 1, optimism: 1, binancesmartchain: 1, rsk: 1 },
    ...{ sonic: 1, polygon: 1, avalanche: 1, bobevm: 1, monad: 1, opbnb: 1 },
    ...{ abstract: 1, arbitrum: 1, celo: 1, ethereumclassic: 1, holesky: 1 },
    ...{ sepolia: 1, ethereumpow: 1, filecoinfevm: 1, hyperevm: 1, amoy: 1 },
    ...{ liberland: 1, coreum: 1, osmosis: 1, thorchainrune: 1, mayachain: 1 },
    ...{ nym: 1, axelar: 1 }
  }
  const rowsOf = (pluginId: string): typeof WALLET_TYPE_ROWS => {
    const entry = WALLET_TYPES[pluginId]
    return Array.isArray(entry) ? entry : []
  }
  const pluginIds = Object.keys(WALLET_TYPES)
  const offered = pluginIds.filter(pluginId => rowsOf(pluginId).length > 0)

  it("has one entry for each of the app's currency plugins", () => {
    const table = buildCurrencyPlugins({ corePlugins: {}, swapPlugins: {} })
    expect([...pluginIds].sort()).toEqual(Object.keys(table).sort())
  })

  it('has no create key twice, and no group over three rows', () => {
    const keys = WALLET_TYPE_ROWS.map(({ key }) => key)
    expect(new Set(keys).size).toBe(keys.length)
    const groups = walletTypeGroups()
    expect(groups.flatMap(({ rows }) => rows)).toEqual(keys)
    expect(Math.max(...groups.map(({ rows }) => rows.length))).toBe(3)
  })

  it('has a row for each of the 44 TestRail cases, over 42 plugins', () => {
    const cases = Object.values(TESTRAIL_CASES)
    expect(cases.reduce((sum, count) => sum + count, 0)).toBe(44)
    expect(cases).toHaveLength(42)
    for (const [pluginId, count] of Object.entries(TESTRAIL_CASES)) {
      expect([pluginId, rowsOf(pluginId).length >= count]).toEqual([
        pluginId,
        true
      ])
    }
  })

  it('leaves to the phone just what the CLI cannot load', () => {
    const phoneOnly = offered.filter(id => !CLI_WALLET_PLUGINS.includes(id))
    // Filecoin's plugin breaks as the CLI loads it (docs/EDGE_CLI.md):
    expect(phoneOnly.sort()).toEqual(
      [...CLI_DISABLED_PLUGINS, 'filecoin'].sort()
    )
  })

  it('marks each of them that only the build can turn on', () => {
    const table = buildCurrencyPlugins({ corePlugins: {}, swapPlugins: {} })
    const marked = WALLET_TYPE_ROWS.filter(row => row.fromBuild === true)
    expect(marked.map(({ type }) => type).sort()).toEqual(
      offered
        .filter(id => !CLI_WALLET_PLUGINS.includes(id) && table[id] === false)
        .map(id => `wallet:${id}`)
        .sort()
    )
    expect(walletTypeGroups().flatMap(({ fromBuild }) => fromBuild)).toEqual(
      marked.map(({ key }) => key)
    )
  })

  /** What the app offers with every plugin on that a build can turn on. */
  const offeredBy = (
    betaFeatures: boolean
  ): { account: any; list: ReturnType<typeof getCreateWalletList> } => {
    const currencyConfig: Record<string, object> = {}
    const plugins: Record<string, any> = { ...accountbased, ...utxo }
    const on = buildCurrencyPlugins({
      betaFeatures,
      corePlugins: Object.fromEntries(pluginIds.map(id => [id, true])),
      swapPlugins: {}
    })
    for (const [pluginId, init] of Object.entries(on)) {
      if (init === false) continue
      const plugin = plugins[pluginId]
      const { currencyInfo } =
        typeof plugin === 'function'
          ? plugin({
              initOptions: {},
              infoPayload: {},
              io: {},
              log: Object.assign(() => {}, { warn() {}, error() {} }),
              nativeIo: {},
              pluginDisklet: {}
            })
          : plugin
      currencyConfig[pluginId] = { currencyInfo, builtinTokens: {} }
    }
    const account: any = { currencyConfig, currencyWallets: {} }
    return { account, list: getCreateWalletList(account) }
  }

  it("is what the app's own list offers", () => {
    const { account, list } = offeredBy(false)
    const byKey = (rows: Array<{ key: string }>): string[] =>
      rows.map(({ key }) => key).sort()
    expect(byKey(list)).toEqual(byKey(WALLET_TYPE_ROWS))
    for (const { key, type, name, phoneCode } of WALLET_TYPE_ROWS) {
      const item = list.find(item => item.key === key)
      const { pluginId = '', currencyCode, walletType } = item ?? {}
      expect([walletType, getUniqueWalletName(account, pluginId)]).toEqual([
        type,
        name
      ])
      if (phoneCode != null) expect(phoneCode).toBe(currencyCode)
    }
  })

  it.each([
    ['', false],
    ['beta ', true]
  ])('has searches that put its rows on top in a %sbuild', (_, beta) => {
    const { list } = offeredBy(beta)
    const searches = [
      ...walletTypeGroups(),
      ...walletTypeGroups(PRIVATE_KEY_IMPORTS),
      ...SEED_IMPORTS.map(({ search, key }) => ({ search, rows: [key] }))
    ]
    for (const { search, rows } of searches) {
      const found = filterWalletCreateItemListBySearchText(
        list,
        search.toLowerCase()
      )
      const top = found.slice(0, rows.length).map(({ key }) => key)
      expect([search, top]).toEqual([search, rows])
    }
  })

  it('is picked with one read and one typing for each search', async () => {
    const groups = walletTypeGroups()
    const device = makeFakeDevice({ screen: [INPUT] })
    showing(device, read => {
      const { search, rows } = groups[Math.max(0, read - 2)]
      return createList(search, rows)
    })
    await selectAssets(
      contextOf(device, [], 'ios'),
      groups,
      'phone',
      fakeClock()
    )
    const steps = device.steps()
    const count = (start: string): number =>
      steps.filter(step => step.startsWith(start)).length
    // An iPhone reads twice more, for the field:
    expect(count('hierarchy')).toBe(2 + groups.length)
    expect(count('inputText')).toBe(groups.length)
    expect(count(`tapOn ${centre(box(100))}`)).toBe(1)
    expect(count('tapOn')).toBe(1 + WALLET_TYPE_ROWS.length + groups.length)
    expect(steps).toHaveLength(3 + 3 * groups.length + WALLET_TYPE_ROWS.length)
  })
})

describe('what a wallet menu does', () => {
  const MENU = { id: 'walletListMenu.walletSettings' }
  const WALLET = { name: 'My Bitcoin', code: 'BTC' }
  const listed = (...texts: string[]): HierarchyNode => ({
    id: 'walletListRow.My Bitcoin.BTC',
    bounds: box(300),
    children: texts.map(text => ({ text }))
  })
  const has = (device: FakeDevice, step: string): boolean =>
    device.steps().includes(step)
  const PRESS = 'longPressOn walletListRow.My Bitcoin.BTC'

  /**
   * The wallet list, whose menu opens on a long press; `after` answers the
   * screen once the option was tapped.
   */
  const menuDevice = (
    option: string,
    screen: string[],
    after: (device: FakeDevice) => HierarchyNode[]
  ): FakeDevice => {
    const device = makeFakeDevice({
      bounds: { x: 0, y: 0, width: 400, height: 800 },
      screen: [`walletListMenu.${option}`, ...screen]
    })
    showing(device, () => {
      if (has(device, `tapOn walletListMenu.${option}`)) return after(device)
      return has(device, PRESS) ? [listed(), MENU] : [listed()]
    })
    return device
  }
  const tapsOf = (device: FakeDevice): string[] =>
    stepsOf(device).filter(
      step => !/^(screenSize|longPressOn|assert)/.test(step)
    )

  const FIELD = 'walletSettingsNameInput.textInput'
  const CLEAR_NAME = 'walletSettingsNameInput.clearIcon'
  const DONE = 'walletSettingsDoneButton'
  const RENAME = [
    'tapOn walletListMenu.walletSettings',
    `tapOn ${FIELD}`,
    `tapOn ${CLEAR_NAME}`,
    'inputText Renamed'
  ]

  it('renames a wallet in an emptied field, and waits for the menu to go', async () => {
    let closing = 0
    const renamed = { id: 'walletListRow.Renamed.BTC' }
    const device = menuDevice('walletSettings', [FIELD, CLEAR_NAME, DONE], d =>
      has(d, `tapOn ${DONE}`)
        ? closing++ < 2
          ? [MENU, renamed]
          : [renamed]
        : [MENU, { id: FIELD, text: 'Renamed' }]
    )
    await renameWallet(
      contextOf(device, [], 'ios'),
      WALLET,
      'Renamed',
      'phone',
      fakeClock()
    )
    expect(tapsOf(device)).toEqual([
      ...RENAME,
      'pressKey Enter',
      `tapOn ${DONE}`
    ])
    expect(closing).toBe(3)
  })

  it('saves no name the phone typed wrong', async () => {
    const device = menuDevice(
      'walletSettings',
      [FIELD, CLEAR_NAME, DONE],
      () => [MENU, { id: FIELD, text: 'Renmed' }]
    )
    const failure = renameWallet(
      contextOf(device, [], 'ios'),
      WALLET,
      'Renamed',
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      'does not hold "Renamed": the phone dropped typed text or the app wrote over it'
    )
    expect(tapsOf(device)).toEqual(RENAME)
  })

  it('takes no closed settings modal for a name typed wrong', async () => {
    const device = menuDevice(
      'walletSettings',
      [FIELD, CLEAR_NAME, DONE],
      () => [listed()]
    )
    const failure = renameWallet(
      contextOf(device, [], 'ios'),
      WALLET,
      'Renamed',
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      /^The wallet's name field was not on the screen once "Renamed" was typed$/
    )
    expect(tapsOf(device)).toEqual(RENAME)
  })

  it("waits until the wallet's own row says it is paused, or no longer", async () => {
    const other = {
      id: 'walletListRow.My Ether.ETH',
      children: [{ text: 'Wallet Paused' }]
    }
    // An iPhone joins a row's texts into one:
    const pausedRow = listed('BTC, Wallet Paused, My Bitcoin')
    const run = async (
      paused: boolean,
      row: HierarchyNode[]
    ): Promise<FakeDevice> => {
      const device = menuDevice('togglePause', [], () => [other, ...row])
      await togglePause(
        contextOf(device, [], 'ios'),
        WALLET,
        paused,
        'phone',
        fakeClock()
      )
      return device
    }
    expect(tapsOf(await run(true, [pausedRow]))).toEqual([
      'tapOn walletListMenu.togglePause'
    ])
    await run(false, [listed('BTC')])
    await expect(run(true, [pausedRow, MENU])).rejects.toThrow(
      "A wallet's menu stayed open over the row walletListRow.My Bitcoin.BTC"
    )
    await expect(run(true, [listed('BTC')])).rejects.toThrow(
      'The row walletListRow.My Bitcoin.BTC never said "Wallet Paused"'
    )
    await expect(run(false, [pausedRow])).rejects.toThrow(
      'The row walletListRow.My Bitcoin.BTC still says "Wallet Paused"'
    )
    for (const paused of [true, false]) {
      await expect(run(paused, [])).rejects.toThrow(
        'The wallet list has no walletListRow.My Bitcoin.BTC'
      )
    }
  })

  describe('waitForPaused, when the pause never shows', () => {
    const ID = 'walletListRow.My Bitcoin.BTC'
    /** The row's screens in turn, the last one again once they run out. */
    const pauseWith = async (
      ...screens: HierarchyNode[][]
    ): Promise<FakeDevice> => {
      let read = 0
      const device = menuDevice(
        'togglePause',
        [],
        () => screens[Math.min(read++, screens.length - 1)]
      )
      await togglePause(
        contextOf(device, [], 'ios'),
        WALLET,
        true,
        'phone',
        fakeClock()
      )
      return device
    }

    it('names an "Engine Failed" overlay the row shows instead', async () => {
      await expect(
        pauseWith([
          listed('My Bitcoin', 'Engine Failed: network unreachable', 'BTC')
        ])
      ).rejects.toThrow(
        `The row ${ID} never said "Wallet Paused"; it said: My Bitcoin | Engine Failed: network unreachable | BTC`
      )
    })

    it("names the row's name and code when it shows no overlay", async () => {
      await expect(pauseWith([listed('My Bitcoin', 'BTC')])).rejects.toThrow(
        new CheckpointFailure(
          `The row ${ID} never said "Wallet Paused"; it said: My Bitcoin | BTC`
        )
      )
    })

    it('quotes 200 characters of the texts at most', async () => {
      const long = 'x'.repeat(300)
      const failure = await pauseWith([listed('My Bitcoin', long)]).then(
        () => new Error('it passed'),
        (error: unknown) => error as Error
      )
      const said = failure.message.split('; it said: ')[1]
      expect(said).toBe(`My Bitcoin | ${long}`.slice(0, 200))
      expect(said).toHaveLength(200)
    })

    it('says so when the row has no text at all', async () => {
      await expect(pauseWith([listed()])).rejects.toThrow(
        `The row ${ID} never said "Wallet Paused"; it said: (no text)`
      )
    })

    it('passes once the row turns paused within the limit', async () => {
      await pauseWith(
        [listed('My Bitcoin', 'BTC')],
        [listed('My Bitcoin', 'BTC')],
        [listed('BTC, Wallet Paused, My Bitcoin')]
      )
    })
  })

  const ARCHIVE = 'Archive'
  const asked = (name: string): HierarchyNode => ({
    text: `Are you sure you want to archive ${name}?`
  })

  it('archives the wallet the modal names', async () => {
    const device = menuDevice('delete', [ARCHIVE], d =>
      has(d, `tapOn ${ARCHIVE}`)
        ? [{ id: 'walletListRow.My Ether.ETH' }]
        : [MENU, asked('My Bitcoin')]
    )
    await archiveWallet(
      contextOf(device, [], 'ios'),
      WALLET,
      {},
      'phone',
      fakeClock()
    )
    expect(tapsOf(device)).toEqual([
      'tapOn walletListMenu.delete',
      `tapOn ${ARCHIVE}`
    ])
  })

  it('fails when an archived wallet, or another one, has not gone', async () => {
    const other = { name: 'My Ether', code: 'ETH' }
    for (const left of ['My Bitcoin.BTC', 'My Ether.ETH']) {
      const device = menuDevice('delete', [ARCHIVE], d =>
        has(d, `tapOn ${ARCHIVE}`)
          ? [{ id: `walletListRow.${left}` }]
          : [MENU, asked('My Bitcoin')]
      )
      await expect(
        archiveWallet(
          contextOf(device, [], 'ios'),
          WALLET,
          { notListed: [other] },
          'phone',
          fakeClock()
        )
      ).rejects.toThrow(`The wallet list has still walletListRow.${left}`)
    }
  })

  it('fails when another wallet went with the archived one', async () => {
    const device = menuDevice('delete', [ARCHIVE], d =>
      has(d, `tapOn ${ARCHIVE}`)
        ? [{ id: 'walletListRow.My Base.ETH' }]
        : [MENU, asked('My Bitcoin')]
    )
    await expect(
      archiveWallet(
        contextOf(device, [], 'ios'),
        WALLET,
        {
          listed: [
            { name: 'My Base', code: 'ETH' },
            { name: 'My Ether', code: 'ETH' }
          ]
        },
        'phone',
        fakeClock()
      )
    ).rejects.toThrow('The wallet list has no walletListRow.My Ether.ETH')
  })

  it.each<[string, string, HierarchyNode[]]>([
    [
      'an empty list with its header',
      'The wallet list has no wallet at all',
      [{ id: 'addButton' }]
    ],
    [
      'an empty list with its footer',
      'The wallet list has no wallet at all',
      [{ id: 'WalletListScene-SearchFooter' }]
    ],
    [
      'another scene',
      'The wallet list is not on the screen',
      [{ text: 'Assets' }]
    ],
    ['an app that crashed', 'The wallet list is not on the screen', []]
  ])(
    'takes no wallet for gone, or for paused, on %s',
    async (_, message, screen) => {
      for (const platform of ['android', 'ios'] as const) {
        const device = makeFakeDevice()
        showing(device, () => screen)
        const ctx = contextOf(device, [], platform)
        await expect(
          waitForRows(ctx, { notListed: [WALLET] }, 'phone', fakeClock())
        ).rejects.toThrow(new CheckpointFailure(message))
        await expect(
          waitForPaused(ctx, WALLET, false, 'phone', fakeClock())
        ).rejects.toThrow(new CheckpointFailure(message))
        // Only reads, so it takes no step to say so:
        expect(stepsOf(device)).toEqual([])
      }
    }
  )

  it('names the menu that covers the whole list', async () => {
    const device = makeFakeDevice()
    showing(device, () => [MENU])
    await expect(
      waitForRows(
        contextOf(device, [], 'ios'),
        { notListed: [WALLET] },
        'phone',
        fakeClock()
      )
    ).rejects.toThrow('The wallet list has a menu over it')
  })

  it('waits as long as the caller says', async () => {
    const device = makeFakeDevice()
    const clock = fakeClock()
    showing(device, () => (clock.at < 25000 ? [] : [listed()]))
    await waitForRows(
      contextOf(device, [], 'ios'),
      { listed: [WALLET] },
      'phone',
      { ...clock, now: () => clock.at, waitMs: 30000 }
    )
    expect(clock.at).toBeGreaterThanOrEqual(25000)
  })

  it('finds a button by its bare label on an iPhone alone', () => {
    const selectorOn = (platform: 'android' | 'ios'): unknown =>
      buttonNamed(contextOf(makeFakeDevice(), [], platform), 'Archive')
    expect(selectorOn('ios')).toEqual({ text: 'Archive' })
    expect(selectorOn('android')).toEqual({ text: '^Archive$' })
    expect(buttonNamed(contextOf(makeFakeDevice()), 'OK?')).toEqual({
      text: '^OK\\?$'
    })
  })

  it.each<[string, HierarchyNode[]]>([
    ['asked "Are you sure you want to archive My Ether?"', [asked('My Ether')]],
    ['asked', [asked('My Bitcoin 2')]],
    ['did not ask whether to archive My Bitcoin', []]
  ])('confirms nothing when the app %s', async (message, shown) => {
    const device = menuDevice('delete', [ARCHIVE], () => [MENU, ...shown])
    const failure = archiveWallet(
      contextOf(device, [], 'ios'),
      WALLET,
      {},
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(message)
    expect(tapsOf(device)).toEqual(['tapOn walletListMenu.delete'])
  })

  it('waits for one read with every listed row and no other', async () => {
    const split = { name: 'My Polygon (Split from My Ether)', code: 'POL' }
    const ether = { name: 'My Ether', code: 'ETH' }
    const rowOf = ({ name, code }: typeof ether): HierarchyNode => ({
      id: `walletListRow.${name}.${code}`
    })
    const run = async (...reads: HierarchyNode[][]): Promise<FakeDevice> => {
      const device = makeFakeDevice()
      showing(device, read => reads[Math.min(read, reads.length - 1)])
      await waitForRows(
        contextOf(device, [], 'ios'),
        { listed: [WALLET, split], notListed: [ether] },
        'phone',
        fakeClock()
      )
      return device
    }
    const right = [listed(), rowOf(split)]
    await expect(run([...right, MENU])).rejects.toThrow(
      'The wallet list has a menu over it'
    )
    expect((await run(right)).steps()).toEqual(['hierarchy'])
    const late = await run([listed()], [...right, rowOf(ether)], right)
    expect(late.steps()).toHaveLength(3)
    await expect(run([listed(), rowOf(ether)])).rejects.toThrow(
      'The wallet list has no walletListRow.My Polygon (Split from My Ether).POL, still walletListRow.My Ether.ETH'
    )
  })

  it('scrolls the restore button clear of the footer before it taps it', async () => {
    const BUTTON = 'Restore Wallets'
    const device = makeFakeDevice({
      bounds: { x: 0, y: 0, width: 400, height: 800 },
      screen: [BUTTON]
    })
    showing(device, read => [
      listed(),
      { text: BUTTON, bounds: box(read === 0 ? 700 : 400) },
      { id: 'WalletListScene-SearchFooter', bounds: box(650, 60) }
    ])
    await openRestoreWallets(contextOf(device, [], 'ios'), 'phone')
    expect(device.steps().map(step => step.split(' ')[0])).toEqual([
      'screenSize',
      'hierarchy',
      'swipe',
      'hierarchy',
      'tapOn'
    ])
  })

  it('does not tap the restore button under an open menu', async () => {
    const device = makeFakeDevice({
      bounds: { x: 0, y: 0, width: 400, height: 800 },
      screen: ['Restore Wallets']
    })
    showing(device, () => [listed(), MENU])
    const failure = openRestoreWallets(contextOf(device), 'phone')
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow("A wallet's menu is open")
    expect(stepsOf(device)).toEqual(['screenSize'])
  })
})

describe("an Android phone's wallet list, longer than its screen", () => {
  const MENU = { id: 'walletListMenu.walletSettings' }
  /** The balance and the header, whose button is 50 above the first row. */
  const HEADER = 300
  const ROW = 100
  const VIEW = 800
  const wallet = (code: string): { name: string; code: string } => ({
    name: `My ${code}`,
    code
  })
  const CODES = ['BTC', 'ETH', 'POL', 'BNB', 'ZEC', 'XRP', 'DOGE', 'LTC', 'ARB']

  interface Options {
    codes?: string[]
    /** The strokes that move nothing, by number from 0. */
    lost?: number[]
    /** What a stroke moves, where it is not its own length. */
    travel?: number
    texts?: Record<string, string>
    menuAfter?: number
    /** How far down the list is scrolled at first. */
    start?: number
  }
  const isListed = ({ bounds: { y, height } }: { bounds: Bounds }): boolean =>
    y + height > 0 && y < VIEW
  /** A list that scrolls, and lists only the rows on the screen. */
  const listDevice = (
    opts: Options = {}
  ): { device: FakeDevice; at: () => number; strokes: () => number } => {
    const { codes = CODES, lost = [], travel, texts = {}, menuAfter } = opts
    const { start = 0 } = opts
    const device = makeFakeDevice({
      bounds: { x: 0, y: 0, width: 400, height: VIEW }
    })
    const end = Math.max(0, HEADER + codes.length * ROW + 300 - VIEW)
    let at = Math.min(end, start)
    let strokes = 0
    showing(device, () => [
      { id: 'WalletListScene-SearchFooter', bounds: box(650, 60) },
      ...(menuAfter != null && strokes >= menuAfter ? [MENU] : []),
      ...[
        { id: 'addButton', bounds: box(HEADER - 50 - at) },
        ...codes.map((code, i) => ({
          id: `walletListRow.My ${code}.${code}`,
          bounds: box(HEADER + i * ROW - at, ROW),
          // A row that is cut lists only the texts of it that are not:
          children: [
            { text: code, bounds: box(HEADER + i * ROW - at + 70, 20) },
            { text: texts[code], bounds: box(HEADER + i * ROW - at + 40, 20) }
          ].filter(isListed)
        }))
      ].filter(isListed)
    ])
    device.swipe = async ({ startY, endY }: any) => {
      const moved =
        travel == null ? startY - endY : Math.sign(startY - endY) * travel
      if (!lost.includes(strokes++)) {
        at = Math.min(end, Math.max(0, at + moved))
      }
      return undefined as any
    }
    return { device, at: () => at, strokes: () => strokes }
  }
  const wait = async (
    rows: Parameters<typeof waitForRows>[1],
    opts?: Options
  ): Promise<ReturnType<typeof listDevice>> => {
    const list = listDevice(opts)
    await waitForRows(contextOf(list.device), rows, 'phone', {
      ...fakeClock(),
      waitMs: 1000
    })
    return list
  }

  it('finds a wallet below the fold, and goes back to the header', async () => {
    const { at, strokes } = await wait({ listed: [wallet('ARB')] })
    expect(strokes()).toBeGreaterThan(0)
    expect(at()).toBeLessThan(HEADER)
  })

  it('takes no wallet below the fold for gone', async () => {
    const failure = wait({ notListed: [wallet('ARB')] })
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow('still walletListRow.My ARB.ARB')
    // Also when one stroke at a time does nothing:
    await expect(
      wait({ notListed: [wallet('ARB')] }, { lost: [0, 2, 4] })
    ).rejects.toThrow('still walletListRow.My ARB.ARB')
  })

  it('takes no wallet above a list that is scrolled down for gone', async () => {
    const start = 700
    await expect(
      wait({ notListed: [wallet('BTC')] }, { start })
    ).rejects.toThrow('still walletListRow.My BTC.BTC')
    const { at } = await wait({ listed: CODES.map(wallet) }, { start })
    expect(at()).toBeLessThan(HEADER)
  })

  it('finds one gone once it has seen every other row', async () => {
    const { at } = await wait({
      listed: CODES.map(wallet),
      notListed: [wallet('ADA')]
    })
    expect(at()).toBeLessThan(HEADER)
  })

  it('does not scroll for rows that the screen shows', async () => {
    const { strokes } = await wait({ listed: [wallet('BTC'), wallet('ETH')] })
    expect(strokes()).toBe(0)
  })

  it('says so when it could not see the whole list', async () => {
    // Strokes that pass over rows:
    const codes = [...CODES, ...CODES.map(code => `T${code}`)]
    await expect(
      wait({ notListed: [wallet('ADA')] }, { travel: 900, codes })
    ).rejects.toThrow('The wallet list has not been seen whole')
    // A menu that opens on the way:
    await expect(
      wait({ notListed: [wallet('ADA')] }, { menuAfter: 1 })
    ).rejects.toThrow('a menu over it')
  })

  /** Waits for a wallet's pause on a list where the one of `isPaused` has it. */
  const pauseOf = async (
    code: string,
    paused: boolean,
    isPaused: string,
    opts: Options = {}
  ): Promise<void> => {
    const { device } = listDevice({
      texts: { [isPaused]: 'Wallet Paused' },
      ...opts
    })
    await waitForPaused(
      contextOf(device),
      wallet(code),
      paused,
      'phone',
      fakeClock()
    )
  }

  it('reads the pause of a wallet below the fold', async () => {
    await pauseOf('ARB', true, 'ARB')
    await expect(pauseOf('ARB', false, 'ARB')).rejects.toThrow('still says')
    await expect(pauseOf('ADA', false, 'ARB')).rejects.toThrow(
      'The wallet list has no walletListRow.My ADA.ADA'
    )
  })

  it('reads the pause of no row that the edge of the screen cuts', async () => {
    const codes = Array.from({ length: 20 }, (_, i) => `C${i}`)
    for (const code of codes) {
      await pauseOf(code, true, code, { codes })
      await expect(pauseOf(code, false, code, { codes })).rejects.toThrow(
        `The row walletListRow.My ${code}.${code} still says "Wallet Paused"`
      )
      await pauseOf(code, false, '', { codes })
    }
  })

  it('takes no wallet for gone from a list it did not see whole', async () => {
    const codes = [...CODES, ...CODES.map(code => `T${code}`)]
    await expect(
      pauseOf('ADA', true, '', { codes, travel: 900 })
    ).rejects.toThrow(
      'The wallet list has not been seen whole, and what was seen has no walletListRow.My ADA.ADA'
    )
    await expect(pauseOf('ADA', true, '', { menuAfter: 1 })).rejects.toThrow(
      "A wallet's menu stayed open over the row walletListRow.My ADA.ADA"
    )
    await expect(pauseOf('ADA', true, '', { codes: [] })).rejects.toThrow(
      'The wallet list has no wallet at all'
    )
  })
})

describe('findOnWalletList', () => {
  const LIST_FIELD = 'WalletListScene-SearchFooter.textInput'
  const WALLETS = [
    { search: 'Zcash', name: 'My Zcash', code: 'ZEC' },
    { search: 'Zano', name: 'My Zano', code: 'ZANO' }
  ]
  const list = (held: string, ...rows: string[]): HierarchyNode[] => [
    { id: LIST_FIELD, text: held, bounds: box(100) },
    { id: 'WalletListScene-SearchFooter.clearIcon', bounds: CLEAR },
    ...rows.flatMap(row => [
      { id: `walletListRow.${row}` },
      { id: `walletListRow.${row}.send` },
      { id: `walletListRow.${row}.request.menu` }
    ])
  ]

  it('takes one read a search once the list is filtered', async () => {
    const device = makeFakeDevice({ screen: [LIST_FIELD] })
    showing(
      device,
      read =>
        [
          [],
          list('Search Wallets', 'My Bitcoin.BTC', 'My Zcash.ZEC'),
          // The field has the search before the app has filtered the list:
          list('zcash', 'My Bitcoin.BTC', 'My Zcash.ZEC'),
          list('zcash', 'My Zcash 2.ZEC', 'My Zcash.ZEC'),
          list('Zano', 'My Zano.ZANO')
        ][read]
    )
    await findOnWalletList(contextOf(device), WALLETS, 'phone', fakeClock())
    expect(device.steps()).toEqual([
      'hierarchy',
      'hierarchy',
      `tapOn ${LIST_FIELD}`,
      'inputText Zcash',
      'hierarchy',
      'hierarchy',
      `tapOn ${centre(CLEAR)}`,
      'inputText Zano',
      'hierarchy',
      `tapOn ${centre(CLEAR)}`
    ])
  })

  it('names the wallet the list does not show', async () => {
    const device = makeFakeDevice({ screen: [LIST_FIELD] })
    showing(device, read =>
      read === 0 ? list('', 'My Bitcoin.BTC') : list('Zcash')
    )
    const failure = findOnWalletList(
      contextOf(device),
      WALLETS,
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      'searched for "Zcash", did not come to show walletListRow.My Zcash.ZEC among fewer wallets; it had 0 rows; the field held "Zcash"'
    )
  })

  it.each([
    ['the field lost a letter', list('Zcsh', 'My Zcash.ZEC'), 'held "Zcsh": '],
    [
      'the list was never filtered',
      list('Zcash', 'My Bitcoin.BTC', 'My Zcash.ZEC'),
      'it had 2 rows, as before the search'
    ],
    [
      'the scene is another',
      [{ id: 'walletListRow.My Zcash.ZEC' }],
      'the search field was not on the screen'
    ]
  ])('fails with the row listed when %s', async (_, screen, message) => {
    const device = makeFakeDevice({ screen: [LIST_FIELD] })
    showing(device, read =>
      read === 0 ? list('', 'My Bitcoin.BTC', 'My Zcash.ZEC') : screen
    )
    const failure = findOnWalletList(
      contextOf(device),
      [WALLETS[0]],
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(message)
  })

  it('types nothing before the list is there', async () => {
    const device = makeFakeDevice({ screen: [LIST_FIELD] })
    showing(device, () => list('Search Wallets'))
    await expect(
      findOnWalletList(contextOf(device), WALLETS, 'phone', fakeClock())
    ).rejects.toThrow('The wallet list did not come up')
    expect(stepsOf(device)).toEqual([])
  })
})

describe('readSecretModal', () => {
  const REM = 16
  const TITLE = 'View XPub Address'
  const SECRET = 'dgub8secret'
  const CLOSE = 'modal-close-button'

  /**
   * A modal's title and close button as `EdgeModal` lays them out: the
   * button's top 1 rem above its title's, and about 3 rem high, so that its
   * middle is within 0.2 rem of the middle of a one-line title.
   */
  const modal = (
    title: string,
    topRem: number
  ): { nodes: HierarchyNode[]; close: Bounds } => {
    const close = box((topRem - 1) * REM, 3.15 * REM, 340, 3.75 * REM)
    return {
      close,
      nodes: [
        { text: title, bounds: box(topRem * REM, 1.5 * REM, 16) },
        { id: CLOSE, bounds: close }
      ]
    }
  }
  /** The wallet menu, with a row that has the secret modal's title. */
  const menuAt = (topRem: number): ReturnType<typeof modal> => {
    const { nodes, close } = modal('My Doge', topRem)
    const row = { text: TITLE, bounds: box((topRem + 6) * REM, 1.2 * REM, 40) }
    return { close, nodes: [...nodes, row] }
  }
  const secretAt = (y: number): HierarchyNode => ({
    text: SECRET,
    bounds: box(y, 60, 16)
  })
  const holds = (text: string): boolean => text === SECRET
  const inside = (point: string, bounds: Bounds): boolean => {
    const [x, y] = point.split(', ').map(Number)
    return (
      x > bounds.x &&
      x < bounds.x + bounds.width &&
      y > bounds.y &&
      y < bounds.y + bounds.height
    )
  }

  const MENU_TOP = 20
  it.each([6, 1.75, 0.25, -6])(
    'closes the secret modal when it is %s rem taller than the menu',
    async taller => {
      const menu = menuAt(MENU_TOP)
      const secret = modal(TITLE, MENU_TOP - taller)
      const device = makeFakeDevice()
      showing(device, () =>
        device.steps().some(step => step.startsWith('tapOn'))
          ? [{ text: 'Assets' }]
          : [...menu.nodes, ...secret.nodes, secretAt(500)]
      )
      const read = readSecretModal(
        contextOf(device),
        TITLE,
        holds,
        'phone',
        fakeClock()
      )
      expect(await read).toBe(SECRET)
      const steps = stepsOf(device)
      expect(steps).toHaveLength(1)
      expect(inside(steps[0].replace('tapOn ', ''), secret.close)).toBe(true)
      if (taller === 1.75) {
        // So a rule that picked the menu's button would have failed:
        expect(inside(centre(menu.close), secret.close)).toBe(false)
      }
    }
  )

  it('waits until the modal has stopped sliding, and until both have gone', async () => {
    const { nodes } = modal(TITLE, 20)
    const device = makeFakeDevice()
    showing(
      device,
      read =>
        [
          [{ text: 'Assets' }],
          [...nodes, secretAt(700)],
          [...nodes, secretAt(520)],
          [...nodes, secretAt(500)],
          [...nodes, secretAt(500)],
          nodes,
          [{ text: 'Assets' }]
        ][read]
    )
    await readSecretModal(contextOf(device), TITLE, holds, 'phone', fakeClock())
    const steps = device.steps()
    expect(steps.map(step => step.split(' ')[0])).toEqual([
      ...Array(5).fill('hierarchy'),
      'tapOn',
      ...Array(2).fill('hierarchy')
    ])
  })

  it('gives `holds` every text of the screen', async () => {
    const { nodes } = modal(TITLE, 20)
    const device = makeFakeDevice()
    showing(device, () => [...nodes, secretAt(500)])
    let seen: string[] = []
    const answer = await readSecretModal(
      contextOf(device),
      TITLE,
      (text, texts) => {
        seen = texts
        return false
      },
      'phone',
      fakeClock()
    )
    expect(seen).toEqual([TITLE, SECRET])
    // One it does not accept is left as it is, on the screen:
    expect(answer).toBeUndefined()
    expect(stepsOf(device)).toEqual([])
  })

  it('throws without the secret when a modal stays', async () => {
    const { nodes } = modal(TITLE, 20)
    const device = makeFakeDevice()
    showing(device, () => [...nodes, secretAt(500)])
    const failure = readSecretModal(
      contextOf(device),
      TITLE,
      holds,
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      /^The "View XPub Address" modal did not close$/
    )
  })

  it('answers undefined, with no step, when the secret never shows', async () => {
    const device = makeFakeDevice()
    showing(device, () => modal(TITLE, 20).nodes)
    expect(
      await readSecretModal(
        contextOf(device),
        TITLE,
        holds,
        'phone',
        fakeClock()
      )
    ).toBeUndefined()
    expect(stepsOf(device)).toEqual([])
  })

  it.each<[string, (read: number) => HierarchyNode[]]>([
    ['never holds still', read => [...modal(TITLE, 20).nodes, secretAt(read)]],
    [
      'has no close button beside its title',
      () => [...modal('Another title', 20).nodes, secretAt(500)]
    ],
    [
      'went again',
      read => [...modal(TITLE, 20).nodes, ...(read === 0 ? [secretAt(1)] : [])]
    ]
  ])('says that a secret came, with no step, when it %s', async (_, screen) => {
    const device = makeFakeDevice()
    showing(device, screen)
    const failure = readSecretModal(
      contextOf(device),
      TITLE,
      holds,
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      /^The "View XPub Address" modal showed its text, but never held still with a close button beside its title, so it was not closed$/
    )
    expect(stepsOf(device)).toEqual([])
  })

  it("fails with the app's refusal of the password, and blames no one", async () => {
    const device = makeFakeDevice()
    showing(device, () => [{ text: 'Invalid Password' }])
    const failure = readSecretModal(
      contextOf(device),
      TITLE,
      holds,
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      'the phone typed it wrong or the app refused the right one'
    )
  })
})

describe('the peer', () => {
  const peerOf = (
    answers: Record<string, object>
  ): {
    ctx: EdgeE2eContext
    calls: ReturnType<typeof makeFakeCli>['calls']
  } => {
    const { cli, calls } = makeFakeCli(answers)
    const ctx = {
      cli: async (args: string[]) => {
        const answer = await cli.run(args, {})
        return { ...answer, json: JSON.parse(answer.stdout) }
      }
    } as unknown as EdgeE2eContext
    return { ctx, calls }
  }
  const BTC = { id: 'a', name: 'My Bitcoin', type: 'wallet:bitcoin' }
  const ETH = { id: 'b', name: null, type: 'wallet:ethereum' }

  it('lists its loaded wallets, and the types of the others', async () => {
    const { ctx } = peerOf({
      'currency-wallets': {
        currencyWallets: [BTC, ETH],
        unloadedWallets: [{ walletId: 'c', walletType: 'wallet:arbitrum' }]
      }
    })
    const peer = await peerWallets(ctx)
    expect(peer).toEqual({
      loaded: [BTC, { ...ETH, name: '' }],
      unloaded: ['wallet:arbitrum']
    })
    expect(
      ['wallet:bitcoin', 'wallet:arbitrum', 'wallet:polygon'].map(type =>
        peerHasType(peer, type)
      )
    ).toEqual([true, true, false])
  })

  it("answers a wallet's first address", async () => {
    const { ctx, calls } = peerOf({
      'get-addresses': {
        addresses: [{ publicAddress: '1A' }, { publicAddress: '1B' }]
      }
    })
    expect(await peerAddress(ctx, 'a')).toBe('1A')
    expect(calls.map(({ args }) => args)).toEqual([
      ['get-addresses', '--wallet-id=a']
    ])
    const none = peerOf({ 'get-addresses': { addresses: [] } })
    await expect(peerAddress(none.ctx, 'a')).rejects.toThrow('no address')
  })

  it('stops at the first list that passes', async () => {
    const lists = [[], [BTC], [BTC, ETH]]
    let looks = 0
    const ctx = {
      cli: async () => ({
        code: 0,
        json: { currencyWallets: lists[looks++], unloadedWallets: [] }
      })
    } as unknown as EdgeE2eContext
    const found = await waitForPeer(
      ctx,
      'Bitcoin wallet',
      ({ loaded }) => (loaded.length === 1 ? [] : ['no Bitcoin']),
      { waitMs: 90000, sleep: async () => {} }
    )
    expect(found).toEqual({ loaded: [BTC], unloaded: [] })
    expect(looks).toBe(2)
  })

  it('looks 46 times in 90 s, then says what was missing', async () => {
    const { ctx, calls } = peerOf({
      'currency-wallets': {
        currencyWallets: [BTC],
        unloadedWallets: [{ walletType: 'wallet:zcash' }, { walletType: '' }]
      }
    })
    const pauses: number[] = []
    const failure = waitForPeer(ctx, 'Zcash wallet', () => ['no Zcash'], {
      waitMs: 90000,
      sleep: async ms => {
        pauses.push(ms)
      }
    })
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      'No Zcash wallet on the peer within 90 s: no Zcash; it has not loaded wallet:zcash, a wallet with no key; it lists 1 wallets: My Bitcoin (wallet:bitcoin)'
    )
    expect(calls).toHaveLength(46)
    expect(pauses).toEqual(Array(45).fill(2000))
  })
})

describe('the addresses a seed gives', () => {
  let given: SeedWallets
  beforeAll(() => {
    given = seedWallets(TEST_SEED)
  })

  it('are the ones bip_utils gives on every chain, and no other chain has them', () => {
    expect(Object.keys(BY_BIP_UTILS).sort()).toEqual(
      [...SEED_WALLET_TYPES].sort()
    )
    for (const type of SEED_WALLET_TYPES) {
      for (const [other, address] of Object.entries(BY_BIP_UTILS)) {
        expect([type, other, given.isAddress(type, address)]).toEqual([
          type,
          other,
          type === other
        ])
      }
    }
  })

  it('take an address with or without its prefix, and refuse what is none', () => {
    const bare = BY_BIP_UTILS['wallet:bitcoincash'].replace('bitcoincash:', '')
    expect(given.isAddress('wallet:bitcoincash', bare)).toBe(true)
    expect(given.isAddress('wallet:osmosis', 'not an address')).toBe(false)
    expect(given.isAddress('wallet:bitcoincash', '')).toBe(false)
    // Not in the alphabet of either:
    for (const type of ['wallet:osmosis', 'wallet:bitcoincash']) {
      const known = BY_BIP_UTILS[type]
      expect(
        given.isAddress(type, known.slice(0, 20) + 'b' + known.slice(21))
      ).toBe(false)
    }
    // The Cosmos Hub's address of the same seed holds the same key hash:
    const cosmos = BY_BIP_UTILS['wallet:osmosis'].replace('osmo1', 'cosmos1')
    expect(given.isAddress('wallet:osmosis', cosmos)).toBe(false)
    expect(() => given.isAddress('wallet:zcash', 'u1')).toThrow(
      'No seed address known for wallet:zcash'
    )
  })

  it("give Dogecoin's account the xpub bip_utils gives", () => {
    expect(given.dogecoinXpub()).toBe(XPUB_BY_BIP_UTILS)
  })
})
