import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { databaseLinkOf } from '../core/appLinks'
import { CheckpointFailure } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { makeFakeClock } from '../test/fakeClock'
import { afterTap, type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import {
  DATABASE_NOTE,
  readBalance,
  requireBalance,
  resyncWallet,
  searchForNote,
  STANDING_BITCOIN,
  txRowPlaces,
  visitDatabaseLink,
  waitForRowCount
} from './database'
import type * as Links from './links'
import type * as Security from './securitySettings'
import { txRowId } from './txDetails'
import type * as WalletMenu from './walletMenu'

/** What the rigs this one calls did, in order. */
const mockSteps: string[] = []
/** What the app shows once it has the link. */
let mockAnswer: string[] = []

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
  }
}))
jest.mock('./walletMenu', () => ({
  ...jest.requireActual<typeof WalletMenu>('./walletMenu'),
  openWalletMenu: async (_ctx: unknown, name: string, code: string) => {
    mockSteps.push(`menu ${name} ${code}`)
  },
  chooseInMenu: async (_ctx: unknown, option: string) => {
    mockSteps.push(`choose ${option}`)
  }
}))

beforeEach(() => {
  mockSteps.length = 0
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

describe('waitForRowCount', () => {
  const countOf = async (
    shown: number,
    wanted: number,
    atLeast = false
  ): Promise<number> => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({ elements: rows(shown) as any })
    return await waitForRowCount(makeDeviceContext(device), wanted, 'phone', {
      ...clock,
      atLeast,
      limitMs: 5000
    })
  }

  it('answers the count once the list shows it', async () => {
    expect(await countOf(4, 4)).toBe(4)
    expect(await countOf(5, 4, true)).toBe(5)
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
    await expect(countOf(3, 4, true)).rejects.toThrow(
      new CheckpointFailure(
        'The transaction list showed 3 rows after 5 s, not at least 4'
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
