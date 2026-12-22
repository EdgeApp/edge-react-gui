import { beforeAll, describe, expect, it, jest } from '@jest/globals'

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
  chooseInMenu,
  literal,
  namedRow,
  openWalletMenu,
  readSecretModal
} from '../rigs/walletMenu'
import { makeFakeCli } from '../test/fakeCli'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import type { EdgeE2eContext } from './context'
import { ELEMENT_TIMEOUT_MS, type HierarchyNode } from './device'
import { CheckpointFailure, HarnessError } from './result'

/** BIP39's public test phrase of 24 words. */
const SEED = `${'abandon '.repeat(23)}art`
const HEIGHT = '2500000'

const contextOf = (device: FakeDevice, logs: string[] = []): EdgeE2eContext =>
  ({
    device: () => device,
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

/** Answers each read from `screen`, given its number from 0. */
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
    await openWalletMenu(
      contextOf(device, logs),
      `My ${code}`,
      code,
      'phone',
      fakeClock()
    )
    return device
  }
  const PRESS = 'longPressOn walletListRow.My ETH.ETH'
  const pressesOf = (device: FakeDevice): number =>
    device.steps().filter(step => step.startsWith('longPressOn')).length

  it('presses a row that is in the clear', async () => {
    const device = await open([[row('ETH', 300), FOOTER]], 'ETH')
    expect(stepsOf(device).slice(1)).toEqual([PRESS])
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
    expect(stepsOf(device).slice(1)).toEqual([PRESS])
  })

  it('turns back at the end of a list that does not show the row', async () => {
    const end = [row('BTC', 200), row('ZEC', 300), FOOTER]
    const device = await open(
      [[row('BTC', 400), FOOTER], end, end, [row('ETH', 200), FOOTER]],
      'ETH'
    )
    expect(strokes).toEqual(['DOWN', 'DOWN', 'UP'])
    expect(stepsOf(device).slice(1)).toEqual([PRESS])
  })

  it('makes the strokes a row far off the screen needs after one read', async () => {
    const far = [row('ETH', 2000), FOOTER]
    const device = await open([far, [row('ETH', 300), FOOTER]], 'ETH')
    // 1420 to go, by strokes of 318:
    expect(strokes).toEqual(Array(4).fill('DOWN'))
    expect(device.steps().filter(step => step === 'hierarchy')).toHaveLength(3)
  })

  it('presses again, and logs it, when a press opened no menu', async () => {
    const device = await open([[row('ETH', 300), FOOTER]], 'ETH', 3)
    expect(stepsOf(device).slice(1)).toEqual([PRESS, PRESS, PRESS])
    expect(logs).toEqual([
      'walletListRow.My ETH.ETH: long press 1 opened no menu',
      'walletListRow.My ETH.ETH: long press 2 opened no menu'
    ])
  })

  it('does not press again when the menu was only slow', async () => {
    const device = makeFakeDevice({ bounds: SCREEN })
    const clock = fakeClock()
    showing(
      device,
      // The first look, the three slow reads after the press, the next look:
      read =>
        read < 4
          ? [row('ETH', 300), FOOTER]
          : [row('ETH', 300), FOOTER, { id: MENU }],
      () => {
        clock.at += ELEMENT_TIMEOUT_MS
      }
    )
    await openWalletMenu(contextOf(device), 'My ETH', 'ETH', 'phone', clock)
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
