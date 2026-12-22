import { beforeAll, describe, expect, it, jest } from '@jest/globals'
import accountbased from 'edge-currency-accountbased'
import utxo from 'edge-currency-plugins'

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
  type PeerWallet,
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
  openWalletMenu,
  readSecretModal,
  renameWallet,
  togglePause,
  waitForRows
} from '../rigs/walletMenu'
import {
  CLI_WALLET_PLUGINS,
  WALLET_TYPE_ROWS,
  WALLET_TYPES,
  walletTypeGroups
} from '../rigs/walletTypes'
import { makeFakeCli } from '../test/fakeCli'
import {
  commandFailure,
  type FakeDevice,
  makeFakeDevice
} from '../test/fakeDevice'
import type { EdgeE2eContext } from './context'
import { ELEMENT_TIMEOUT_MS, type HierarchyNode } from './device'
import { CheckpointFailure, HarnessError } from './result'

/** BIP39's public test phrase of 24 words. */
const SEED = `${'abandon '.repeat(23)}art`
const HEIGHT = '2500000'

const contextOf = (
  device: FakeDevice,
  logs: string[] = [],
  platform = 'android'
): EdgeE2eContext =>
  ({
    device: () => device,
    platform: () => platform,
    log: (line: string) => logs.push(line)
  } as unknown as EdgeE2eContext)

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
          ({ id }) => id === selector.id
        )
        if (shown === wanted) return
      }
      throw commandFailure(`${command} ${selector.id} failed`)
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
  it("opens the list and waits for its own search field, not Assets'", async () => {
    const device = makeFakeDevice({ screen: ['addButton', INPUT] })
    await openCreateList(contextOf(device), 'phone')
    expect(device.steps()).toEqual([
      'tapOn addButton',
      `assertVisible ${INPUT}`
    ])
  })
})

describe('selectAssets', () => {
  const GROUPS = [
    { search: 'Bitcoin segwit', rows: ['btc49', 'btc44'] },
    { search: 'Dash', rows: ['dash'] }
  ]
  const DASH_LIST = createList('Dash', ['dash', 'dash-token'])

  it('types each search once, and taps its rows and the clear icon from one read', async () => {
    const device = makeFakeDevice({ screen: [INPUT] })
    showing(device, read =>
      read === 0
        ? createList('Bitcoin segwit', ['btc49', 'btc44', 'other'])
        : DASH_LIST
    )
    const logs: string[] = []
    const clock = fakeClock()
    await selectAssets(contextOf(device, logs), GROUPS, 'phone', clock)
    expect(device.steps()).toEqual([
      `tapOn ${INPUT}`,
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
    expect(logs).toEqual(['create list: 3 rows picked by 2 searches in 0 s'])
  })

  describe('with Next over the third row, as on a short phone', () => {
    // As the 1080x2340 phone has them, with the keyboard up and away:
    const NEXT = box(1155, 159, 400, 281)
    const LOW_NEXT = box(1900, 159, 400, 281)
    const ROWS = [667, 895, 1123].map((y, i) => ({
      id: `createWalletRow.row${i}`,
      bounds: box(y, 191, 27, 1026)
    }))
    const GROUP = { search: 'eCash', rows: ['row0', 'row1', 'row2'] }
    const screenWith = (next: Bounds): HierarchyNode[] => [
      ...createList('eCash', []),
      ...ROWS,
      { id: 'nextButton', text: 'Next', bounds: next }
    ]

    it('taps that row once the keyboard is away, and takes the field again', async () => {
      const device = makeFakeDevice({ screen: [INPUT] })
      showing(device, read => screenWith(read < 2 ? NEXT : LOW_NEXT))
      await selectAssets(contextOf(device), [GROUP], 'phone', fakeClock())
      expect(stepsOf(device).slice(2)).toEqual([
        `tapOn ${centre(ROWS[0].bounds)}`,
        `tapOn ${centre(ROWS[1].bounds)}`,
        'hideKeyboard',
        `tapOn ${centre(ROWS[2].bounds)}`,
        `tapOn ${centre(CLEAR)}`,
        `tapOn ${INPUT}`
      ])
    })

    it('fails without a tap on it when Next stays there', async () => {
      const device = makeFakeDevice({ screen: [INPUT] })
      showing(device, () => screenWith(NEXT))
      await expect(
        selectAssets(contextOf(device), [GROUP], 'phone', fakeClock())
      ).rejects.toThrow('The Next button stayed over createWalletRow.row2')
      expect(stepsOf(device)).not.toContain(`tapOn ${centre(ROWS[2].bounds)}`)
    })
  })

  it('never taps from a read of the old list, or with another text in the field', async () => {
    const device = makeFakeDevice({ screen: [INPUT] })
    showing(
      device,
      read =>
        [
          // The keyboard starts a word with a capital, so case is no sign:
          createList('DASH', ['btc49', 'dash']),
          createList('Das', ['dash']),
          DASH_LIST
        ][read]
    )
    await selectAssets(contextOf(device), [GROUPS[1]], 'phone', fakeClock())
    expect(device.steps()).toEqual([
      `tapOn ${INPUT}`,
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
      read => (read === 0 ? createList('', ['btc49', 'dash']) : DASH_LIST),
      () => {
        clock.at += ELEMENT_TIMEOUT_MS
      }
    )
    await selectAssets(contextOf(device), [GROUPS[1]], 'phone', clock)
    expect(stepsOf(device).slice(2)).toEqual([
      `tapOn ${rowPoint(0)}`,
      `tapOn ${centre(CLEAR)}`
    ])
    expect(device.steps().filter(step => step === 'hierarchy')).toHaveLength(2)
  })

  it('names the search, the missing row and what the field held', async () => {
    const device = makeFakeDevice({ screen: [INPUT] })
    showing(device, () => createList('Bitcoin segwit', ['btc49', 'other']))
    const failure = selectAssets(
      contextOf(device),
      GROUPS,
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      'The search "Bitcoin segwit" did not put createWalletRow.btc44 on top of the create list; the field held "Bitcoin segwit"'
    )
    expect(stepsOf(device)).toEqual([
      `tapOn ${INPUT}`,
      'inputText Bitcoin segwit'
    ])
  })

  it('says so when only the field differs', async () => {
    const device = makeFakeDevice({ screen: [INPUT] })
    showing(device, () => createList('Dsh', ['dash']))
    await expect(
      selectAssets(contextOf(device), [GROUPS[1]], 'phone', fakeClock())
    ).rejects.toThrow('did not put its rows on top of the create list')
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
    const opts = { ...fakeClock(), waitMs: 9000 }
    await createSelected(contextOf(device), opts, 'phone')
    expect(device.steps()).toEqual([...TAPS, ...Array(3).fill('hierarchy')])
  })

  it("ends on the completion scene once its Next is enabled, not on the create list's", async () => {
    const device = makeFakeDevice({ screen })
    showing(
      device,
      read =>
        [
          [{ id: 'nextButton', text: 'Next' }],
          [button('Next', false)],
          [button('Next')]
        ][read]
    )
    const opts = { ...fakeClock(), waitMs: 9000 }
    await createSelected(contextOf(device), opts, 'phone')
    expect(device.steps()).toEqual([...TAPS, ...Array(3).fill('hierarchy')])
  })

  it('fails when Next stays disabled', async () => {
    const device = makeFakeDevice({ screen })
    showing(device, () => [button('Next', false)])
    const opts = { ...fakeClock(), waitMs: 9000 }
    const failure = createSelected(contextOf(device), opts, 'phone')
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      'The app did not finish creating the wallets within 9 s'
    )
  })
})

describe('importSelected', () => {
  const NEXT = '^Next$'
  const keyField = box(200, 200)
  const heightField = box(500)
  const sceneText = box(120)
  const importScene = (key: string, height: string): HierarchyNode[] => [
    {
      text: 'Enter your private seed, private key, or active key',
      bounds: sceneText
    },
    { id: INPUT, text: key, bounds: keyField },
    { id: INPUT, text: height, bounds: heightField },
    button('Next')
  ]

  /** Drives the import, whose reads after Next answer `after` in turn. */
  const importWith = async (opts: {
    typed?: [string, string]
    after?: HierarchyNode[][]
    waitMs?: number
  }): Promise<FakeDevice> => {
    const { typed = [SEED, HEIGHT], after = [], waitMs = 60000 } = opts
    const device = makeFakeDevice({
      screen: ['nextButton', 'Import Wallets', NEXT]
    })
    let ended = 0
    showing(device, () => {
      const steps = device.steps()
      if (steps.includes(`tapOn ${NEXT}`)) {
        return after[Math.min(ended++, after.length - 1)]
      }
      return steps.includes(`tapOn ${centre(sceneText)}`)
        ? importScene(...typed)
        : importScene('Private Key or Private Seed', '')
    })
    const run = importSelected(
      contextOf(device),
      { ...fakeClock(), seed: SEED, birthdayHeight: HEIGHT, waitMs },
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
    `inputText ${SEED}`,
    `tapOn ${centre(sceneText)}`
  ]

  it('types the height and the seed in their fields, and only reads after Next', async () => {
    const device = await importWith({
      after: [
        importScene(SEED, HEIGHT),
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

  it.each<[string, [string, string]]>([
    ['key', [SEED.slice(1), HEIGHT]],
    ['birthday height', [SEED, HEIGHT.slice(1)]]
  ])(
    'stops before Next when the %s field dropped a character',
    async (field, typed) => {
      const error = await failureOf({ typed })
      expect(error).toBeInstanceOf(HarnessError)
      expect(error.message).toBe(
        `The import scene's ${field} field does not hold what was typed`
      )
      expect(stepsOf(error.device)).toEqual(TYPED)
    }
  )

  it('fails on "Import Key Failed" with its message, no step and no key', async () => {
    const error = await failureOf({
      after: [
        [
          ...importScene(SEED, HEIGHT),
          { text: 'Import Key Failed' },
          { text: SEED },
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
    const error = await failureOf({ after: [importScene(SEED, HEIGHT)] })
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(error.message).toBe('The import scene never ended within 60 s')
    expect(stepsOf(error.device)).toEqual([...TYPED, `tapOn ${NEXT}`])
  })

  it('gives both waits one limit', async () => {
    const error = await failureOf({
      after: [
        ...Array(100).fill(importScene(SEED, HEIGHT)),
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
        { ...fakeClock(), seed: SEED, birthdayHeight: HEIGHT, waitMs: 1000 },
        'phone'
      )
    ).rejects.toThrow('did not show a field for the key')
    expect(device.inputs).toEqual([])
  })
})

describe('namedRow and literal', () => {
  const POLYGON = 'walletListRow.My Polygon (Split from My Ether).POL'

  it('finds a row whose name is no plain text, and nothing else', () => {
    const { id = '' } = namedRow('My Polygon (Split from My Ether)', 'POL')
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
      contextOf(device),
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
      contextOf(device),
      WALLET,
      'Renamed',
      'phone',
      fakeClock()
    )
    await expect(failure).rejects.toThrow(HarnessError)
    await expect(failure).rejects.toThrow('does not hold "Renamed"')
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
      await togglePause(contextOf(device), WALLET, paused, 'phone', fakeClock())
      return device
    }
    expect(tapsOf(await run(true, [pausedRow]))).toEqual([
      'tapOn walletListMenu.togglePause'
    ])
    await run(false, [listed('BTC')])
    await expect(run(true, [pausedRow, MENU])).rejects.toThrow(
      CheckpointFailure
    )
    await expect(run(true, [listed('BTC')])).rejects.toThrow(
      'The row walletListRow.My Bitcoin.BTC never said "Wallet Paused"'
    )
    await expect(run(false, [pausedRow])).rejects.toThrow(
      'The row walletListRow.My Bitcoin.BTC still says "Wallet Paused"'
    )
    await expect(run(false, [])).rejects.toThrow(CheckpointFailure)
  })

  const ARCHIVE = '^Archive$'
  const asked = (name: string): HierarchyNode => ({
    text: `Are you sure you want to archive ${name}?`
  })

  it('archives the wallet the modal names', async () => {
    const device = menuDevice('delete', [ARCHIVE], d =>
      has(d, `tapOn ${ARCHIVE}`) ? [] : [MENU, asked('My Bitcoin')]
    )
    await archiveWallet(contextOf(device), WALLET, {}, 'phone', fakeClock())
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
          contextOf(device),
          WALLET,
          { notListed: [other] },
          'phone',
          fakeClock()
        )
      ).rejects.toThrow(`The wallet list has still walletListRow.${left}`)
    }
  })

  it('finds a button by its bare label on an iPhone alone', () => {
    const selectorOn = (platform: string): unknown =>
      buttonNamed(contextOf(makeFakeDevice(), [], platform), 'Archive')
    expect(selectorOn('ios')).toEqual({ text: 'Archive' })
    expect(selectorOn('android')).toEqual({ text: ARCHIVE })
  })

  it.each<[string, HierarchyNode[]]>([
    ['asked "Are you sure you want to archive My Ether?"', [asked('My Ether')]],
    ['asked', [asked('My Bitcoin 2')]],
    ['did not ask whether to archive My Bitcoin', []]
  ])('confirms nothing when the app %s', async (message, shown) => {
    const device = menuDevice('delete', [ARCHIVE], () => [MENU, ...shown])
    const failure = archiveWallet(
      contextOf(device),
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
        contextOf(device),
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
    await openRestoreWallets(contextOf(device), 'phone')
    expect(device.steps().map(step => step.split(' ')[0])).toEqual([
      'screenSize',
      'hierarchy',
      'swipe',
      'hierarchy',
      'tapOn'
    ])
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
          list('Search Wallets', 'My Bitcoin.BTC'),
          list('zcash', 'My Bitcoin.BTC'),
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
      'searched for "Zcash", did not show walletListRow.My Zcash.ZEC; the field held "Zcash", over 0 rows'
    )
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

describe('walletTypes', () => {
  /** The 44 chains with a TestRail case for creating a wallet, by plugin. */
  const TESTRAIL_CHAINS: Record<string, number> = {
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

  it('has a row for each of the 44 TestRail chains', () => {
    const cases = Object.values(TESTRAIL_CHAINS)
    expect(cases.reduce((sum, count) => sum + count, 0)).toBe(44)
    for (const [pluginId, count] of Object.entries(TESTRAIL_CHAINS)) {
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

  it("is what the app's own list offers, and its searches put the rows on top", () => {
    const currencyConfig: Record<string, object> = {}
    const plugins: Record<string, any> = { ...accountbased, ...utxo }
    const on = buildCurrencyPlugins({
      corePlugins: Object.fromEntries(offered.map(id => [id, true])),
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
    const list = getCreateWalletList({
      currencyConfig,
      currencyWallets: {}
    } as any)
    const byKey = (rows: Array<{ key: string }>): string[] =>
      rows.map(({ key }) => key).sort()
    expect(byKey(list)).toEqual(byKey(WALLET_TYPE_ROWS))
    for (const { key, type } of WALLET_TYPE_ROWS) {
      expect(list.find(item => item.key === key)?.walletType).toBe(type)
    }
    for (const { search, rows } of walletTypeGroups()) {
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
    showing(device, read => createList(groups[read].search, groups[read].rows))
    await selectAssets(contextOf(device), groups, 'phone', fakeClock())
    const steps = device.steps()
    const count = (start: string): number =>
      steps.filter(step => step.startsWith(start)).length
    expect(count('hierarchy')).toBe(groups.length)
    expect(count('inputText')).toBe(groups.length)
    expect(count(`tapOn ${INPUT}`)).toBe(1)
    expect(count('tapOn')).toBe(1 + WALLET_TYPE_ROWS.length + groups.length)
    expect(steps).toHaveLength(1 + 3 * groups.length + WALLET_TYPE_ROWS.length)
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
    await readSecretModal(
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
})

describe('the peer', () => {
  const peerOf = (
    answers: Record<string, object>
  ): { ctx: EdgeE2eContext; calls: string[][] } => {
    const { cli, calls } = makeFakeCli(answers)
    const ran: string[][] = []
    const ctx = {
      cli: async (args: string[]) => {
        ran.push(args)
        const answer = await cli.run(args, {})
        return { ...answer, json: JSON.parse(answer.stdout) }
      }
    } as unknown as EdgeE2eContext
    expect(calls).toEqual([])
    return { ctx, calls: ran }
  }
  const BTC = { id: 'a', name: 'My Bitcoin', type: 'wallet:bitcoin' }
  const ETH = { id: 'b', name: null, type: 'wallet:ethereum' }

  it('lists its wallets by id, name and type', async () => {
    const { ctx } = peerOf({
      'currency-wallets': { currencyWallets: [BTC, ETH] }
    })
    expect(await peerWallets(ctx)).toEqual([BTC, { ...ETH, name: '' }])
  })

  it("answers a wallet's first address", async () => {
    const { ctx, calls } = peerOf({
      'get-addresses': {
        addresses: [{ publicAddress: '1A' }, { publicAddress: '1B' }]
      }
    })
    expect(await peerAddress(ctx, 'a')).toBe('1A')
    expect(calls).toEqual([['get-addresses', '--wallet-id=a']])
    const none = peerOf({ 'get-addresses': { addresses: [] } })
    await expect(peerAddress(none.ctx, 'a')).rejects.toThrow('no address')
  })

  it('stops at the first list that passes', async () => {
    const lists = [[], [BTC], [BTC, ETH]]
    let looks = 0
    const ctx = {
      cli: async () => ({
        code: 0,
        json: { currencyWallets: lists[looks++] }
      })
    } as unknown as EdgeE2eContext
    const found: PeerWallet[] = await waitForPeer(
      ctx,
      'Bitcoin wallet',
      wallets => wallets.length === 1,
      { waitMs: 90000, sleep: async () => {} }
    )
    expect(found).toEqual([BTC])
    expect(looks).toBe(2)
  })

  it('looks 46 times in 90 s, then says what was missing', async () => {
    const { ctx, calls } = peerOf({
      'currency-wallets': { currencyWallets: [BTC] }
    })
    const pauses: number[] = []
    const failure = waitForPeer(ctx, 'Zcash wallet', () => false, {
      waitMs: 90000,
      sleep: async ms => {
        pauses.push(ms)
      }
    })
    await expect(failure).rejects.toThrow(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      'No Zcash wallet on the peer within 90 s: it lists 1 wallets: My Bitcoin (wallet:bitcoin)'
    )
    expect(calls).toHaveLength(46)
    expect(pauses).toEqual(Array(45).fill(2000))
  })
})

describe('the addresses a seed gives', () => {
  let given: SeedWallets
  beforeAll(() => {
    given = seedWallets(SEED)
  })

  /**
   * The test phrase's first addresses, by the Python library bip_utils
   * 2.14.1, which shares no code with this one or with Edge's plugins.
   */
  const PUBLISHED: Record<string, string> = {
    'wallet:bitcoin': '1KBdbBJRVYffWHWWZ1moECfdVBSEnDpLHi',
    'wallet:litecoin': 'LUmq6tzbxhCQe8NwdkkRuR7emEbQGyYVBA',
    'wallet:digibyte': 'DLtLsPWYFfNnGArJ7TU1qzx7S6Up6MH5UP',
    'wallet:bitcoincash':
      'bitcoincash:qzlpu4vqftmmufrt2zvh8v2l8kskjuwllcmx6mydzm',
    'wallet:dogecoin': 'DL1DoPj4HvpnRT9n3YfCkhHXe5287wMyWD',
    'wallet:dash': 'Xn4QfejpcWVkijM1EbPmDaFTLrnAixXUcC',
    'wallet:pivx': 'DAd4XDipqB6N6Q3ybPrGp2yu19ESCtJN7X',
    'wallet:ethereum': '0xF278cF59F82eDcf871d630F28EcC8056f25C1cdb',
    'wallet:ethereumclassic': '0x6758B8ABB06e1a034cE15Cb3827C829705CcAEE1',
    'wallet:ripple': 'rKxpJQ6hLWYbo7p1oo7WHjrcrRFv1TUQeC',
    'wallet:osmosis': 'osmo1r5v5srda7xfth3hn2s26txvrcrntldjuns5tpd'
  }

  it('are the published ones on every chain, and no other chain has them', () => {
    expect(Object.keys(PUBLISHED).sort()).toEqual([...SEED_WALLET_TYPES].sort())
    for (const type of SEED_WALLET_TYPES) {
      for (const [other, address] of Object.entries(PUBLISHED)) {
        expect([type, other, given.isAddress(type, address)]).toEqual([
          type,
          other,
          type === other
        ])
      }
    }
  })

  it('take an address with or without its prefix, and refuse what is none', () => {
    const bare = PUBLISHED['wallet:bitcoincash'].replace('bitcoincash:', '')
    expect(given.isAddress('wallet:bitcoincash', bare)).toBe(true)
    expect(given.isAddress('wallet:osmosis', 'not an address')).toBe(false)
    expect(given.isAddress('wallet:bitcoincash', '')).toBe(false)
    expect(() => given.isAddress('wallet:zcash', 'u1')).toThrow(
      'No seed address known for wallet:zcash'
    )
  })

  it("give Dogecoin's account its published xpub", () => {
    expect(given.dogecoinXpub()).toBe(
      'dgub8s1HuzwkQzdWhMviUGgx4wqfuY8PXHsnTjW8T8ANYhonFDBukZsMSdvaatqRtY1pajQ9q3SaMYrgZPbVnvwLX7DvvaGPnb91E5FJfNbCmj3'
    )
  })
})
