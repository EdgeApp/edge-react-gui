import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { databaseLinkOf } from '../core/appLinks'
import { CheckpointFailure } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { makeFakeClock } from '../test/fakeClock'
import { afterTap, type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import {
  DATABASE_NOTE,
  openHistory,
  readBalance,
  requireBalance,
  requireNote,
  resyncWallet,
  searchForNote,
  STANDING_BITCOIN,
  txRowPlaces,
  visitDatabaseLink,
  waitForRowCount
} from './database'
import type * as Links from './links'
import type * as Navigation from './navigation'
import type { Bounds } from './readHierarchy'
import type * as Security from './securitySettings'
import type * as TxDetails from './txDetails'
import { txRowId } from './txDetails'
import type * as WalletMenu from './walletMenu'

/** What the rigs this one calls did, in order. */
const mockSteps: string[] = []
/** What the app shows once it has the link. */
let mockAnswer: string[] = []
/** Puts the app's answer to a link on the screen, where a test needs it to. */
let mockOpenLink = (): void => {}
/** The notes that the newest transaction's details show. */
let mockNotes = ''

jest.mock('./securitySettings', () => ({
  ...jest.requireActual<typeof Security>('./securitySettings'),
  logOutToPin: async (_ctx: unknown, username: string) => {
    mockSteps.push(`log out ${username}`)
  }
}))
jest.mock('./links', () => ({
  ...jest.requireActual<typeof Links>('./links'),
  openAppLink: async (_ctx: unknown, link: string) => {
    mockSteps.push(`open ${link}`)
    mockOpenLink()
  }
}))
jest.mock('./navigation', () => ({
  ...jest.requireActual<typeof Navigation>('./navigation'),
  goBack: async () => {
    mockSteps.push('back')
  }
}))
jest.mock('./txDetails', () => ({
  ...jest.requireActual<typeof TxDetails>('./txDetails'),
  openTxDetails: async (_ctx: unknown, tapRow: () => Promise<void>) => {
    await tapRow()
  },
  readTxDetails: async () => ({ category: 'Income', notes: mockNotes })
}))
jest.mock('./walletMenu', () => ({
  ...jest.requireActual<typeof WalletMenu>('./walletMenu'),
  openWalletMenu: async (_ctx: unknown, name: string, code: string) => {
    mockSteps.push(`menu ${name} ${code}`)
  },
  chooseInMenu: async (_ctx: unknown, option: string) => {
    mockSteps.push(`choose ${option}`)
  },
  openWallet: async () => {}
}))

beforeEach(() => {
  mockSteps.length = 0
  mockOpenLink = () => {}
})

/** A real counterparty's name, which no failure may quote. */
const PAYEE = 'Some Exchange'
const place = (y: number): object => ({ x: 0, y, width: 400, height: 70 })
const rows = (count: number): object[] =>
  Array.from({ length: count }, (_, i) => ({
    id: txRowId(PAYEE),
    bounds: place(200 + 100 * i)
  }))

describe('txRowPlaces', () => {
  it('counts rows by where they are, since payees repeat', () => {
    const listed: any[] = [
      { id: txRowId('b'), bounds: place(300) },
      { id: txRowId('a'), bounds: place(200) },
      // An iPhone's element and its own child:
      { id: txRowId('a'), bounds: place(200) },
      { id: 'walletListRow.My Wallet.BTC', bounds: place(400) },
      { id: txRowId('no place') }
    ]
    expect(txRowPlaces(listed).map(({ y }) => y)).toEqual([200, 300])
  })
})

const LIST_FIELD = 'TransactionListScene2-SearchFooter.textInput'

describe('openHistory', () => {
  const wallet = { name: 'Standing keys', code: 'BTC' }
  const open = async (
    device: FakeDevice,
    limitMs?: number,
    readMs = 0
  ): Promise<string[]> => {
    const { clock } = makeFakeClock()
    const read = device.hierarchy
    device.hierarchy = async () => {
      await clock.sleep(readMs)
      return await read()
    }
    await openHistory(makeDeviceContext(device, 'ios'), wallet, 'phone', {
      ...clock,
      limitMs
    })
    return device.steps()
  }

  const RECENT = 'Recent Transactions'
  const SEE_ALL = 'See All'
  const at = (y: number, height = 20): Bounds => ({
    x: 20,
    y,
    width: 100,
    height
  })
  /** The tabs' label, so the bar begins at 740, and the search over it. */
  const FOOT = {
    Home: at(800),
    'TransactionListScene-SearchFooter': at(650, 60)
  }

  /**
   * The wallet's scene with its header at `headerAt`. Like Android, it lists
   * only what is on the screen. The link joins the header from the read
   * `rowsFrom` on, and a tap on it opens the list only where nothing covers it.
   * The price chart lies over the header, and keeps a stroke that starts on it.
   * From the read `pushedAt` on, a card that loaded above holds both lower.
   * The reads from `hiddenFrom` until `hiddenTo` show only a system prompt.
   */
  const makeScene = (
    headerAt: number,
    opts: {
      rowsFrom?: number
      pushedAt?: number
      hiddenFrom?: number
      hiddenTo?: number
      covers?: Record<string, Bounds>
    } = {}
  ): { device: FakeDevice; strokes: () => number } => {
    const { rowsFrom = 0, pushedAt, covers } = opts
    const { hiddenFrom = Infinity, hiddenTo = Infinity } = opts
    const boundsOf: Record<string, Bounds> = { ...FOOT, ...covers }
    const fixed = Object.keys(boundsOf)
    const foot = Math.min(740, ...fixed.map(id => boundsOf[id].y))
    const device = makeFakeDevice({
      bounds: { x: 0, y: 0, width: 400, height: 900 },
      boundsOf
    })
    let y = headerAt
    let reads = 0
    let strokes = 0
    let isOpen = false
    const read = device.hierarchy.bind(device)
    device.hierarchy = async () => {
      if (reads === pushedAt) y += 300
      boundsOf[RECENT] = at(y)
      boundsOf[SEE_ALL] = at(y)
      const isListed = y > 0 && y < 900
      device.screen.splice(
        0,
        device.screen.length,
        ...fixed,
        ...(isListed ? [RECENT] : []),
        ...(isListed && reads >= rowsFrom ? [SEE_ALL] : []),
        ...(isOpen ? [LIST_FIELD] : [])
      )
      if (reads >= hiddenFrom && reads < hiddenTo) {
        device.screen.splice(0, device.screen.length, 'Allow')
      }
      reads++
      return await read()
    }
    // A fling goes further than a stroke:
    const fling = async (): Promise<any> => {
      y -= 700
    }
    device.scroll = fling
    device.scrollUntilVisible = async () => ({} as any)
    device.swipe = async ({ startX, startY, endY }: any) => {
      expect(startY).toBeLessThan(foot)
      strokes++
      const isOnChart =
        startX >= 32 && startX <= 368 && startY >= y - 250 && startY < y
      if (!isOnChart) y -= startY - endY
      return {} as any
    }
    afterTap(device, ({ text }) => {
      isOpen = text === SEE_ALL && y > 0 && y + 20 < foot
    })
    return { device, strokes: () => strokes }
  }

  it('goes down until the link is clear of the search, then opens the list', async () => {
    // Below the fold, then listed under the search, then clear of it:
    const { device, strokes } = makeScene(1100)
    expect(await open(device)).toContain('tapOn See All')
    expect(strokes()).toBe(3)
  })

  it('goes down no further than the header while there is no link', async () => {
    const { device, strokes } = makeScene(1100, { rowsFrom: 20 })
    expect(await open(device)).toContain('tapOn See All')
    expect(strokes()).toBe(3)
  })

  it('goes down again when a card that loads late pushes the header under', async () => {
    const { device, strokes } = makeScene(500, { rowsFrom: 20, pushedAt: 5 })
    expect(await open(device)).toContain('tapOn See All')
    expect(strokes()).toBe(1)
  })

  it('spends none of the limit on the way to the header', async () => {
    // Half the limit for each read, as an iPhone can take:
    const { device } = makeScene(1100, { rowsFrom: 5 })
    expect(await open(device, 30000, 15000)).toContain('tapOn See All')
  })

  it('reads the scene after its last stroke too', async () => {
    // Clear only once the twelfth has moved it:
    const { device, strokes } = makeScene(3300)
    expect(await open(device)).toContain('tapOn See All')
    expect(strokes()).toBe(12)
  })

  it('waits, without a stroke, while a prompt hides the scene', async () => {
    // On the way to the header, then in the wait for the link:
    for (const hiddenFrom of [1, 6]) {
      const { device, strokes } = makeScene(1100, {
        rowsFrom: 20,
        hiddenFrom,
        hiddenTo: hiddenFrom + 3
      })
      expect(await open(device)).toContain('tapOn See All')
      expect(strokes()).toBe(3)
    }
  })

  it('fails as the app when the tabs never show again', async () => {
    for (const hiddenFrom of [0, 6]) {
      const { device } = makeScene(1100, { rowsFrom: Infinity, hiddenFrom })
      const opening = open(device, 30000)
      await expect(opening).rejects.toBeInstanceOf(CheckpointFailure)
      await expect(opening).rejects.toThrow(
        new CheckpointFailure(
          "No tabs showed under the wallet's scene for 30 s: the app left the scene, or something covers it"
        )
      )
    }
  })

  it('goes on when a notification card covers the link', async () => {
    const { device, strokes } = makeScene(600, {
      covers: { notifIp2Fa: at(560, 80) }
    })
    expect(await open(device)).toContain('tapOn See All')
    expect(strokes()).toBe(1)
  })

  it('fails when the wallet lists no transaction in time', async () => {
    const { device } = makeScene(300, { rowsFrom: Infinity })
    await expect(open(device, 30000)).rejects.toThrow(
      new CheckpointFailure('The wallet listed no transaction within 30 s')
    )
    await expect(open(device)).rejects.toThrow(
      new CheckpointFailure('The wallet listed no transaction within 240 s')
    )
  })

  it('says when the header never came clear', async () => {
    const { device } = makeScene(700)
    device.swipe = async () => ({} as any)
    await expect(open(device, 30000)).rejects.toThrow(
      new CheckpointFailure(
        'The wallet\'s "Recent Transactions" did not come clear of the foot of its scene in 12 strokes'
      )
    )
  })

  it("fails when the tap leaves the wallet's own scene, with its same rows", async () => {
    const { device } = makeScene(300)
    device.tapOn = async () => ({} as any)
    await expect(open(device)).rejects.toThrow(
      new CheckpointFailure(
        'The whole transaction list did not open after a tap on "See All"'
      )
    )
  })
})

describe('requireNote', () => {
  const need = async (): Promise<void> => {
    const device = makeFakeDevice({ elements: rows(2) as any })
    await requireNote(makeDeviceContext(device), 'after a relaunch', 'phone')
  }

  it('passes on the note, and goes back to the list', async () => {
    mockNotes = DATABASE_NOTE
    await need()
    expect(mockSteps).toEqual(['back'])
  })

  it("fails on another note, which is the wallet's own, without quoting it", async () => {
    mockNotes = 'Rent for May'
    await expect(need()).rejects.toThrow(
      new CheckpointFailure(
        'The newest transaction does not show the note "Database note" after a relaunch'
      )
    )
  })
})

describe('waitForRowCount', () => {
  const countOf = async (
    shown: number,
    wanted: number,
    footAt = 900
  ): Promise<void> => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      elements: [
        ...rows(shown),
        { id: LIST_FIELD, bounds: place(footAt) }
      ] as any
    })
    await waitForRowCount(makeDeviceContext(device), wanted, 'phone', {
      ...clock,
      limitMs: 5000
    })
  }

  it('passes once the list shows the count', async () => {
    await countOf(4, 4)
    await countOf(4, 4, 600)
  })

  it('says when the rows fill the screen, which can hide more of them', async () => {
    await expect(countOf(4, 9, 600)).rejects.toThrow(
      new CheckpointFailure(
        'The transaction list showed 4 rows after 5 s, not 9. They fill the screen, so the wallet may have outgrown it'
      )
    )
  })

  it('fails with the count it saw, naming no row', async () => {
    await expect(countOf(3, 4)).rejects.toThrow(
      new CheckpointFailure(
        'The transaction list showed 3 rows after 5 s, not 4'
      )
    )
    await expect(countOf(5, 4)).rejects.toThrow(
      new CheckpointFailure(
        'The transaction list showed 5 rows after 5 s, not 4'
      )
    )
  })
})

describe("a wallet row's balance", () => {
  const wallet = { name: 'Standing keys', code: 'BTC' }
  const rowSaying = (...texts: string[]): object => ({
    id: 'walletListRow.Standing keys.BTC',
    children: texts.map(text => ({ text }))
  })
  const other = { id: 'walletListRow.Other.BTC', text: '₿ 9' }
  const read = async (
    ...texts: string[]
  ): Promise<{ balance: string; logs: string[] }> => {
    const logs: string[] = []
    const device = makeFakeDevice({
      elements: [other, rowSaying(...texts)] as any
    })
    const balance = await readBalance(
      makeDeviceContext(device, 'ios', logs),
      wallet,
      STANDING_BITCOIN,
      'phone',
      makeFakeClock().clock
    )
    return { balance, logs }
  }

  it("is read from its own text, or from an iPhone's joined one", async () => {
    const split = await read('BTC', 'Standing keys', '₿ 1,234.5', '$ 7.00')
    expect(split).toEqual({ balance: '1,234.5', logs: [] })
    const joined = await read('BTC, Standing keys, ₿ 0.0012, $ 7.00')
    expect(joined.balance).toBe('0.0012')
  })

  it('waits past the 0 a row says before the engine reports one', async () => {
    const elements: any[] = [rowSaying('₿ 0')]
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({ elements })
    const balance = await readBalance(
      makeDeviceContext(device),
      wallet,
      STANDING_BITCOIN,
      'phone',
      {
        now: clock.now,
        sleep: async ms => {
          await clock.sleep(ms)
          if (clock.now() > 20000) elements[0] = rowSaying('₿ 0.5')
        }
      }
    )
    expect(balance).toBe('0.5')
  })

  it('says when there is nothing to compare', async () => {
    expect((await read('₿ 0')).logs).toEqual([
      'The standing wallet holds nothing'
    ])
    await expect(read('BTC', 'Standing keys')).rejects.toThrow(
      new CheckpointFailure("The wallet's row showed no settled balance")
    )
  })

  it('fails on another balance, quoting neither', async () => {
    const need = async (balance: string, ...texts: string[]): Promise<void> => {
      const device = makeFakeDevice({ elements: [rowSaying(...texts)] as any })
      await requireBalance(
        makeDeviceContext(device),
        wallet,
        STANDING_BITCOIN,
        balance,
        'phone',
        makeFakeClock().clock
      )
    }
    await need('0.0012', '₿ 0.0012')
    await expect(need('0.0012', '₿ 0.0013')).rejects.toThrow(
      new CheckpointFailure(
        "The wallet's row shows another balance than before"
      )
    )
    await expect(need('0.0012', 'BTC')).rejects.toThrow(
      new CheckpointFailure("The wallet's row shows no balance")
    )
  })
})

describe('searchForNote', () => {
  it('types one letter at a time on Android, whose field loses fast ones', async () => {
    const typedOn = async (
      platform: 'android' | 'ios',
      leave: string
    ): Promise<string[]> => {
      const { clock } = makeFakeClock()
      const device = makeFakeDevice({
        elements: [
          { id: 'TransactionListScene2-SearchFooter.textInput' },
          { id: `TransactionListScene2-SearchFooter.${leave}` },
          ...(rows(1) as any)
        ]
      })
      await searchForNote(
        makeDeviceContext(device, platform),
        1,
        'phone',
        clock
      )
      return device.inputs.map(({ text }) => text)
    }
    expect(await typedOn('ios', 'cancelButton')).toEqual([DATABASE_NOTE])
    const letters = await typedOn('android', 'doneButton')
    expect(letters.join('')).toBe(DATABASE_NOTE)
    expect(letters).toHaveLength(12)
  })

  it('says what the app showed when the search finds nothing', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      screen: ['Search returned no results'],
      elements: [
        {
          id: 'TransactionListScene2-SearchFooter.textInput',
          text: DATABASE_NOTE
        }
      ]
    })
    await expect(
      searchForNote(makeDeviceContext(device), 4, 'phone', clock)
    ).rejects.toThrow(
      `not 1: the field held "${DATABASE_NOTE}", and the app says "Search returned no results"`
    )
  })
})

describe('resyncWallet', () => {
  it("confirms the resync from the wallet's menu", async () => {
    const device = makeFakeDevice({
      screen: ['Are you sure you want to resync', 'Resync']
    })
    await resyncWallet(makeDeviceContext(device, 'ios'), {
      name: 'Standing keys',
      code: 'BTC'
    })
    expect(mockSteps).toEqual(['menu Standing keys BTC', 'choose resync'])
    expect(device.steps()).toContain('tapOn Resync')
  })
})

describe('visitDatabaseLink', () => {
  const account = { username: 'someone', password: 'x', pin: '0000' }
  const visit = async (
    damage: 'header' | 'check',
    marked: number,
    proof?: { checkpoint?: string; video?: string }
  ): Promise<FakeDevice> => {
    const device = makeFakeDevice({ screen: [...mockAnswer, 'OK'] })
    afterTap(device, ({ text }, screen) => {
      if (text !== 'OK') return
      mockSteps.push('close')
      screen.length = 0
    })
    const ctx = makeDeviceContext(device, 'ios')
    ctx.checkpoint = async id => {
      mockSteps.push(`checkpoint ${id}`)
    }
    ctx.recordScreen = async (role, name, fn) => {
      mockSteps.push(`record ${role} ${name}`)
      await fn()
      mockSteps.push('stop recording')
    }
    await visitDatabaseLink(ctx, account, damage, marked, undefined, proof)
    return device
  }

  it('logs out first, then opens the link and closes its answer', async () => {
    mockAnswer = ['Database test', 'Database files: 1, damaged: 1']
    await visit('header', 1)
    expect(mockSteps).toEqual([
      'log out someone',
      `open ${databaseLinkOf('header')}`,
      'close'
    ])
  })

  it('opens the link again while the logout has not closed the database', async () => {
    const refusal = [
      'Database test failed',
      'An account database is still open',
      'OK'
    ]
    const run = async (refusals: number): Promise<void> => {
      const device = makeFakeDevice()
      let left = refusals
      mockOpenLink = () => {
        device.screen.push(
          ...(left-- > 0
            ? refusal
            : ['Database test', 'Database files: 1, damaged: 1', 'OK'])
        )
      }
      afterTap(device, (_selector, screen) => {
        screen.length = 0
      })
      const ctx = makeDeviceContext(device, 'ios')
      await visitDatabaseLink(ctx, account, 'header', 1)
    }
    const opened = `open ${databaseLinkOf('header')}`
    await run(2)
    expect(mockSteps).toEqual(['log out someone', opened, opened, opened])

    mockSteps.length = 0
    await expect(run(100)).rejects.toThrow(
      'The database link "header" gave no answer; the screen showed Database test failed | An account database is still open'
    )
    expect(mockSteps.filter(step => step === opened)).toHaveLength(8)
  })

  it('films only the notice, after the logout, and checks it while it is up', async () => {
    mockAnswer = ['Database test', 'Database files: 1, damaged: 0']
    await visit('check', 0, { checkpoint: 'replaced', video: 'notice' })
    expect(mockSteps).toEqual([
      'log out someone',
      'record phone notice',
      `open ${databaseLinkOf('check')}`,
      'checkpoint replaced',
      'close',
      'stop recording'
    ])
  })

  it('fails on another count of files or of damaged ones', async () => {
    for (const answer of [
      'Database files: 1, damaged: 1',
      'Database files: 0, damaged: 0',
      'Database files: 2, damaged: 0'
    ]) {
      mockAnswer = ['Database test', answer]
      await expect(visit('check', 0)).rejects.toThrow(
        new CheckpointFailure(
          `The database link "check" answered "${answer}", not 1 file and 0 damaged`
        )
      )
    }
  })
})
