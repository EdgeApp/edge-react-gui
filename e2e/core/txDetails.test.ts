import { describe, expect, it } from '@jest/globals'

import {
  editTxNotes,
  openTxRow,
  openWalletTransactions,
  readTxDetails,
  txRowId,
  waitForTxRow
} from '../rigs/txDetails'
import { makeDeviceContext } from '../test/deviceContext'
import { makeFakeClock } from '../test/fakeClock'
import { afterTap, makeFakeDevice } from '../test/fakeDevice'
import type { HierarchyNode } from './device'
import { CheckpointFailure } from './result'

const PAYEE = 'E2E Peer Payee'
const CATEGORY = 'Expense:E2E Peer'
/** A real counterparty's name, which no failure may quote. */
const OTHER_PAYEE = 'Some Exchange'

const row = (payee: string): HierarchyNode => ({ id: txRowId(payee) })
const details = (notes: string): string[] => [
  'Category',
  CATEGORY,
  'Notes',
  notes
]

describe('openWalletTransactions', () => {
  it("taps the wallet's own row", async () => {
    const device = makeFakeDevice({
      elements: [{ id: 'walletListRow.Standing keys.BTC' }]
    })
    await openWalletTransactions(
      makeDeviceContext(device),
      { name: 'Standing keys', code: 'BTC' },
      'phone'
    )
    expect(device.steps()).toEqual([
      'tapOn walletListRow.Standing keys.BTC',
      'waitForAnimationToEnd'
    ])
  })
})

describe('waitForTxRow', () => {
  it('finds any row when no payee is given', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({ elements: [row(OTHER_PAYEE)] })
    await waitForTxRow(
      makeDeviceContext(device),
      undefined,
      'phone',
      1000,
      clock
    )
  })

  it("finds the payee's row by txListRow_<payee>", async () => {
    const { clock } = makeFakeClock()
    const elements: HierarchyNode[] = [row(OTHER_PAYEE)]
    const device = makeFakeDevice({ elements })
    let reads = 0
    const hierarchy = device.hierarchy.bind(device)
    device.hierarchy = async () => {
      if (++reads === 4) elements.push(row(PAYEE))
      return await hierarchy()
    }
    await waitForTxRow(makeDeviceContext(device), PAYEE, 'phone', 60000, clock)
    expect(reads).toBe(4)
  })

  it('fails naming the payee and counting the other rows, quoting none', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      elements: [row(OTHER_PAYEE), row('Another')]
    })
    const failed = waitForTxRow(
      makeDeviceContext(device),
      PAYEE,
      'phone',
      30000,
      clock
    )
    await expect(failed).rejects.toThrow(
      new CheckpointFailure(
        'The transaction list showed no row for "E2E Peer Payee" within 30 s; it showed 2 other rows'
      )
    )
    await failed.catch((error: unknown) => {
      expect((error as Error).message).not.toContain(OTHER_PAYEE)
    })
  })

  it('fails on a list with no transaction', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({ screen: ['Search Transactions'] })
    await expect(
      waitForTxRow(makeDeviceContext(device), undefined, 'phone', 240000, clock)
    ).rejects.toThrow(
      new CheckpointFailure(
        'The transaction list showed no transaction within 240 s'
      )
    )
  })
})

describe('readTxDetails', () => {
  it('reads the category and notes on Android, text after title', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({ screen: details('Peer note') })
    expect(
      await readTxDetails(makeDeviceContext(device), 'phone', clock)
    ).toMatchObject({ category: CATEGORY, notes: 'Peer note' })
  })

  it("reads an iPhone's joined labels", async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      screen: [`Category, ${CATEGORY}`, 'Notes, Peer note'],
      mergedLabels: true
    })
    expect(
      await readTxDetails(makeDeviceContext(device, 'ios'), 'phone', clock)
    ).toMatchObject({ category: CATEGORY, notes: 'Peer note' })
  })

  it("reads an iPhone's title and value as separate elements", async () => {
    // What the iPhone showed in S21: each text an element and its own child,
    // the value under its title, in a card whose next tile follows.
    const { clock } = makeFakeClock()
    const text = (shown: string, y: number): HierarchyNode => {
      const bounds = { x: 24, y, width: 300, height: 20 }
      return { text: shown, bounds, children: [{ text: shown, bounds }] }
    }
    const tile = (title: string, value: string, y: number): HierarchyNode => ({
      bounds: { x: 16, y, width: 360, height: 60 },
      children: [text(title, y + 8), text(value, y + 30)]
    })
    const device = makeFakeDevice({
      elements: [
        {
          bounds: { x: 0, y: 300, width: 390, height: 200 },
          children: [
            tile('Category', CATEGORY, 300),
            tile('Notes', 'Peer note', 360),
            tile('Memo', 'Peer memo', 420)
          ]
        }
      ]
    })
    expect(
      await readTxDetails(makeDeviceContext(device, 'ios'), 'phone', clock)
    ).toEqual({
      category: CATEGORY,
      notes: 'Peer note',
      near: '"Category", "Expense:E2E Peer", "Notes", "Peer note"'
    })
  })

  it("reads an iPhone's separate elements in order when the read has no places", async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      screen: ['Category', 'Category', CATEGORY, 'Notes', 'Notes', 'Peer note']
    })
    expect(
      await readTxDetails(makeDeviceContext(device, 'ios'), 'phone', clock)
    ).toMatchObject({ category: CATEGORY, notes: 'Peer note' })
  })

  it('waits for what it wants, and answers the last read when it never comes', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({ screen: details('Old note') })
    expect(
      await readTxDetails(makeDeviceContext(device), 'phone', {
        ...clock,
        want: { notes: 'Peer note' }
      })
    ).toMatchObject({ category: CATEGORY, notes: 'Old note' })
  })

  it('fails when the tiles never show, quoting only the texts near them', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      screen: [OTHER_PAYEE, 'Category', 'Received Funds']
    })
    await expect(
      readTxDetails(makeDeviceContext(device), 'phone', clock)
    ).rejects.toThrow(
      new CheckpointFailure(
        'The transaction details did not show its Category and Notes tiles; near them it saw "Category", "Received Funds", (no Notes tile)'
      )
    )
  })
})

describe('openTxRow', () => {
  it("taps the payee's row and waits for the details", async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      screen: details('Peer note'),
      elements: [row(PAYEE)]
    })
    await openTxRow(makeDeviceContext(device), PAYEE, 'phone', clock)
    expect(device.steps().slice(0, 2)).toEqual([
      'tapOn txListRow_E2E Peer Payee',
      'waitForAnimationToEnd'
    ])
  })

  it('fails by name on a row that is not there', async () => {
    const device = makeFakeDevice({ screen: details('Peer note') })
    await expect(
      openTxRow(makeDeviceContext(device), PAYEE, 'phone')
    ).rejects.toThrow('txListRow_E2E Peer Payee is not visible')
  })
})

/** A details scene whose notes modal saves what is typed. */
function notesScene(opts: { saves?: boolean; drops?: boolean } = {}): {
  device: ReturnType<typeof makeFakeDevice>
} {
  const { saves = true, drops = false } = opts
  const field: HierarchyNode = { id: 'textInputModal.textInput', text: '' }
  const elements: HierarchyNode[] = [{ id: 'textInputModal.clearIcon' }]
  const device = makeFakeDevice({ screen: details('Peer note'), elements })
  afterTap(device, (selector, screen) => {
    if (selector.text === 'Notes') elements.push(field)
    if (selector.text === 'Save' && saves) {
      screen.splice(3, 1, field.text ?? '')
    }
  })
  const inputText = device.inputText.bind(device)
  device.inputText = async (params, callOpts) => {
    const text = typeof params === 'object' ? String(params.text) : ''
    field.text = drops ? text.slice(1) : text
    return await inputText(params, callOpts)
  }
  device.screen.push('Save')
  return { device }
}

describe('editTxNotes', () => {
  it('clears the field, types the note, saves, and waits for the scene to show it', async () => {
    const { clock } = makeFakeClock()
    const { device } = notesScene()
    await editTxNotes(
      makeDeviceContext(device, 'ios'),
      'Phone note',
      'phone',
      clock
    )
    const steps = device.steps().filter(step => step !== 'hierarchy')
    expect(steps).toEqual([
      'screenSize',
      'tapOn Notes',
      'tapOn textInputModal.textInput',
      'tapOn textInputModal.clearIcon',
      'inputText Phone note',
      'hideKeyboard',
      'tapOn Save'
    ])
    expect(device.screen).toContain('Phone note')
  })

  it('fails when the field does not hold the note, and does not save', async () => {
    const { clock } = makeFakeClock()
    const { device } = notesScene({ drops: true })
    await expect(
      editTxNotes(
        makeDeviceContext(device, 'ios'),
        'Phone note',
        'phone',
        clock
      )
    ).rejects.toThrow('The notes field does not hold "Phone note"')
    expect(device.steps()).not.toContain('tapOn Save')
  })

  it('fails when the field never shows', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      screen: [...details('Peer note'), 'Save'],
      elements: [
        { id: 'textInputModal.textInput' },
        { id: 'textInputModal.clearIcon' }
      ]
    })
    await expect(
      editTxNotes(
        makeDeviceContext(device, 'ios'),
        'Phone note',
        'phone',
        clock
      )
    ).rejects.toThrow(
      'The notes field was not on the screen once "Phone note" was typed'
    )
  })

  it('fails when the scene keeps the old note after Save', async () => {
    const { clock } = makeFakeClock()
    const { device } = notesScene({ saves: false })
    await expect(
      editTxNotes(
        makeDeviceContext(device, 'ios'),
        'Phone note',
        'phone',
        clock
      )
    ).rejects.toThrow(
      new CheckpointFailure(
        'The transaction details show the notes "Peer note" after "Phone note" was saved; near the tiles it saw "Category", "Expense:E2E Peer", "Notes", "Peer note", "Save"'
      )
    )
  })

  it('scrolls the Notes title up out of the foot before it taps it', async () => {
    const { clock } = makeFakeClock()
    const { device } = notesScene()
    const boundsOf: Record<string, NonNullable<HierarchyNode['bounds']>> = {
      Notes: { x: 24, y: 2300, width: 120, height: 40 }
    }
    const screen = { x: 0, y: 0, width: 1179, height: 2556 }
    const placed = makeFakeDevice({ screen: [], bounds: screen, boundsOf })
    device.screenSize = placed.screenSize.bind(placed)
    const hierarchy = device.hierarchy.bind(device)
    device.hierarchy = async () => {
      const tree = await hierarchy()
      return {
        ...tree,
        children: (tree.children ?? []).map(node =>
          node.text === 'Notes' && boundsOf.Notes != null
            ? { ...node, bounds: boundsOf.Notes }
            : node
        )
      }
    }
    let scrolls = 0
    const scroll = device.scroll.bind(device)
    device.scroll = async (...args) => {
      ++scrolls
      boundsOf.Notes = { ...boundsOf.Notes, y: boundsOf.Notes.y - 400 }
      return await scroll(...args)
    }
    await editTxNotes(
      makeDeviceContext(device, 'ios'),
      'Phone note',
      'phone',
      clock
    )
    // 2300 is under the IP card, 1900 still past 70 %, 1500 in reach:
    expect(scrolls).toBe(2)
    expect(device.steps()).toContain('tapOn Notes')
  })

  it('fails saying where the title was and what was near the tiles when no modal opens', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      screen: [...details('Peer note'), 'Save'],
      bounds: { x: 0, y: 0, width: 1179, height: 2556 }
    })
    await expect(
      editTxNotes(
        makeDeviceContext(device, 'ios'),
        'Phone note',
        'phone',
        clock
      )
    ).rejects.toThrow(
      new CheckpointFailure(
        'A tap on the Notes tile opened no notes modal (no textInputModal.textInput): the Notes title was on the screen; near the tiles the screen showed "Category", "Expense:E2E Peer", "Notes", "Peer note", "Save"'
      )
    )
    expect(device.steps()).not.toContain('tapOn textInputModal.textInput')
  })
})
