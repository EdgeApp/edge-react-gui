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
      // Nothing the read was not told it may quote:
      near: '"Category", another text, "Notes", another text'
    })
    expect(
      await readTxDetails(makeDeviceContext(device, 'ios'), 'phone', {
        ...clock,
        want: { notes: 'Peer note' },
        quotable: [CATEGORY]
      })
    ).toMatchObject({
      near: '"Category", "Expense:E2E Peer", "Notes", "Peer note"'
    })
  })

  it("quotes nothing past the Notes tile on an iPhone's joined labels", async () => {
    const { clock } = makeFakeClock()
    const txid =
      'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16'
    const device = makeFakeDevice({
      screen: [
        `Category, ${CATEGORY}`,
        'Notes, Peer note',
        `Transaction ID, ${txid}`,
        'Recipient Address, bc1qtheothersideofthetransaction'
      ]
    })
    const shown = await readTxDetails(
      makeDeviceContext(device, 'ios'),
      'phone',
      { ...clock, want: { category: CATEGORY, notes: 'Peer note' } }
    )
    expect(shown).toEqual({
      category: CATEGORY,
      notes: 'Peer note',
      near: `"Category" joined with "${CATEGORY}", "Notes" joined with "Peer note"`
    })
  })

  it("quotes neither another value nor the rest of an iPhone's joined label", async () => {
    const { clock } = makeFakeClock()
    const txid =
      'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16'
    const device = makeFakeDevice({
      screen: [
        `Category, ${CATEGORY}`,
        `Notes, Real note, Transaction ID, ${txid}`
      ]
    })
    const shown = await readTxDetails(
      makeDeviceContext(device, 'ios'),
      'phone',
      { ...clock, want: { category: CATEGORY } }
    )
    expect(shown.near).toBe(
      `"Category" joined with "${CATEGORY}", "Notes" joined with another text and 2 more texts`
    )
  })

  it('takes no joined label after a title by itself as its value, nor quotes it', async () => {
    const { clock } = makeFakeClock()
    const txid = 'f4184fc596403b9d'
    const device = makeFakeDevice({
      screen: ['Category', CATEGORY, 'Notes', `Transaction ID, ${txid}`]
    })
    const failed = await readTxDetails(
      makeDeviceContext(device),
      'phone',
      clock
    ).catch((error: unknown) => error)
    expect(failed).toEqual(
      new CheckpointFailure(
        'The transaction details did not show its Category and Notes tiles; near them it saw "Category", another text, "Notes"'
      )
    )
  })

  it("takes no joined label under an iPhone's bare Notes title as the notes", async () => {
    const { clock } = makeFakeClock()
    const txid =
      'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16'
    const at = (text: string, y: number): HierarchyNode => ({
      text,
      bounds: { x: 24, y, width: 300, height: 20 }
    })
    const device = makeFakeDevice({
      elements: [
        at('Category', 300),
        at(CATEGORY, 322),
        at('Notes', 360),
        at(`Transaction ID, ${txid}`, 390)
      ]
    })
    const failed = await readTxDetails(
      makeDeviceContext(device, 'ios'),
      'phone',
      clock
    ).catch((error: unknown) => error)
    expect(failed).toBeInstanceOf(CheckpointFailure)
    expect((failed as Error).message).not.toContain(txid)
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

  it('fails when the tiles never show, quoting only the titles near them', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      screen: [OTHER_PAYEE, 'Category', 'Received Funds']
    })
    await expect(
      readTxDetails(makeDeviceContext(device), 'phone', clock)
    ).rejects.toThrow(
      new CheckpointFailure(
        'The transaction details did not show its Category and Notes tiles; near them it saw "Category", another text, (no Notes tile)'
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

  it('brings a Notes tile Android does not list up before it reads', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      screen: ['Sender Name', PAYEE, ...details('Peer note')],
      elements: [row(PAYEE)],
      bounds: { x: 0, y: 0, width: 1080, height: 1920 }
    })
    let dragged = false
    const hierarchy = device.hierarchy.bind(device)
    device.hierarchy = async () => {
      const tree = await hierarchy()
      // Below the fold until one drag, as on a short phone:
      return {
        ...tree,
        children: (tree.children ?? []).filter(
          node =>
            dragged || (node.text !== 'Notes' && node.text !== 'Peer note')
        )
      }
    }
    const swipe = device.swipe.bind(device)
    device.swipe = async (...args) => {
      dragged = true
      return await swipe(...args)
    }
    await openTxRow(makeDeviceContext(device), PAYEE, 'phone', clock)
    expect(
      device.steps().filter(step => step.startsWith('swipe'))
    ).toHaveLength(1)
  })

  it('drags nothing when the details scene never shows', async () => {
    const { clock } = makeFakeClock()
    const device = makeFakeDevice({
      screen: ['Search Transactions'],
      elements: [row(PAYEE)],
      bounds: { x: 0, y: 0, width: 1080, height: 1920 }
    })
    await expect(
      openTxRow(makeDeviceContext(device), PAYEE, 'phone', clock)
    ).rejects.toThrow('did not show its Category and Notes tiles')
    expect(device.steps().some(step => step.startsWith('swipe'))).toBe(false)
  })

  it('fails by name on a row that is not there', async () => {
    const device = makeFakeDevice({ screen: details('Peer note') })
    await expect(
      openTxRow(makeDeviceContext(device), PAYEE, 'phone')
    ).rejects.toThrow('txListRow_E2E Peer Payee is not visible')
  })
})

/** A details scene whose notes modal saves what is typed. */
function notesScene(
  opts: { saves?: boolean; drops?: boolean; newlineOnHide?: boolean } = {}
): {
  device: ReturnType<typeof makeFakeDevice>
} {
  const { saves = true, drops = false, newlineOnHide = true } = opts
  const field: HierarchyNode = { id: 'textInputModal.textInput', text: '' }
  const elements: HierarchyNode[] = [{ id: 'textInputModal.clearIcon' }]
  const device = makeFakeDevice({ screen: details('Peer note'), elements })
  afterTap(device, (selector, screen) => {
    if (selector.text === 'Notes' || selector.text === '^Notes$')
      elements.push(field)
    if ((selector.text === 'Save' || selector.text === '^Save$') && saves) {
      screen.splice(3, 1, field.text ?? '')
    }
  })
  const inputText = device.inputText.bind(device)
  device.inputText = async (params, callOpts) => {
    const text = typeof params === 'object' ? String(params.text) : ''
    field.text = drops ? text.slice(1) : text
    return await inputText(params, callOpts)
  }
  // As an iPhone's hideKeyboard on a multiline field does:
  const hideKeyboard = device.hideKeyboard.bind(device)
  device.hideKeyboard = async (...args) => {
    if (newlineOnHide) field.text = `${field.text ?? ''}\n`
    return await hideKeyboard(...args)
  }
  // Android's buttons are found by their whole text, as a pattern:
  device.screen.push('Save', '^Notes$', '^Save$')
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
      'tapOn Save'
    ])
    // The field would have kept a newline from hideKeyboard:
    expect(device.screen).toContain('Phone note')
  })

  it('puts the keyboard away on Android, and saves once the field still holds exactly the note', async () => {
    const { clock } = makeFakeClock()
    const { device } = notesScene({ newlineOnHide: false })
    await editTxNotes(makeDeviceContext(device), 'Phone note', 'phone', clock)
    const steps = device.steps().filter(step => step !== 'hierarchy')
    expect(steps.slice(-2)).toEqual(['hideKeyboard', 'tapOn ^Save$'])
    expect(device.screen).toContain('Phone note')
  })

  it('lets a caller type the note its own way', async () => {
    const { clock } = makeFakeClock()
    const { device } = notesScene({ newlineOnHide: false })
    const typeNotes = async (): Promise<void> => {
      await device.inputText({ text: 'Phone note', keyPress: true })
    }
    await editTxNotes(makeDeviceContext(device), 'Phone note', 'phone', {
      ...clock,
      typeNotes
    })
    expect(
      device.log
        .filter(({ command }) => command === 'inputText')
        .map(({ params }) => params)
    ).toEqual([{ text: 'Phone note', keyPress: true }])
    expect(device.screen).toContain('Phone note')
  })

  it('fails, quoting the newline, when putting the keyboard away types one into the field', async () => {
    const { clock } = makeFakeClock()
    const { device } = notesScene()
    await expect(
      editTxNotes(makeDeviceContext(device), 'Phone note', 'phone', clock)
    ).rejects.toThrow(
      new CheckpointFailure(
        'The notes field holds "Phone note\\n" once the keyboard is put away, not "Phone note"'
      )
    )
    expect(device.steps()).not.toContain('tapOn Save')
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

  it('fails when the scene keeps the old note after Save, quoting it only when it may', async () => {
    const { clock } = makeFakeClock()
    const { device } = notesScene({ saves: false })
    await expect(
      editTxNotes(makeDeviceContext(device, 'ios'), 'Phone note', 'phone', {
        ...clock,
        quotable: ['Peer note']
      })
    ).rejects.toThrow(
      new CheckpointFailure(
        'The transaction details show the notes "Peer note" after "Phone note" was saved; near the tiles it saw "Category", another text, "Notes", "Peer note"'
      )
    )
    // The whole message, `near` too, quotes no value it was not given:
    const unquoted = notesScene({ saves: false })
    const failed = await editTxNotes(
      makeDeviceContext(unquoted.device, 'ios'),
      'Phone note',
      'phone',
      clock
    ).catch((error: unknown) => error)
    expect(failed).toEqual(
      new CheckpointFailure(
        'The transaction details show the notes another text after "Phone note" was saved; near the tiles it saw "Category", another text, "Notes", another text'
      )
    )
    expect((failed as Error).message).not.toContain('Peer note')
    expect((failed as Error).message).not.toContain(CATEGORY)
  })

  /**
   * A details scene that a drag moves, with the Notes title at `y`, listed
   * only while on the screen when the phone is an Android one.
   */
  function placedScene(
    y: number,
    platform: 'ios' | 'android'
  ): {
    device: ReturnType<typeof makeFakeDevice>
    drags: () => number
  } {
    const { device } = notesScene({ newlineOnHide: false })
    const height = 2556
    let top = y
    let drags = 0
    const placed = makeFakeDevice({
      bounds: { x: 0, y: 0, width: 1179, height }
    })
    device.screenSize = placed.screenSize.bind(placed)
    const hierarchy = device.hierarchy.bind(device)
    device.hierarchy = async () => {
      const tree = await hierarchy()
      const bounds = { x: 24, y: top, width: 120, height: 40 }
      const shown = top >= 0 && top + 40 <= height
      return {
        ...tree,
        children: (tree.children ?? []).flatMap(node =>
          node.text !== 'Notes' && node.text !== 'Phone note'
            ? [node]
            : platform === 'android' && !shown
            ? []
            : [
                {
                  ...node,
                  bounds: {
                    ...bounds,
                    y: top + (node.text === 'Notes' ? 0 : 50)
                  }
                }
              ]
        )
      }
    }
    const swipe = device.swipe.bind(device)
    device.swipe = async (params, ...rest) => {
      ++drags
      const yOf = (point: unknown): number =>
        Number(String(point).split(', ')[1])
      if (typeof params === 'object') {
        top -= yOf(params.start) - yOf(params.end)
      }
      return await swipe(params, ...rest)
    }
    return { device, drags: () => drags }
  }

  it("drags an iPhone's Notes title from under the foot's card up into reach, by its place", async () => {
    const { clock } = makeFakeClock()
    const { device, drags } = placedScene(2300, 'ios')
    await editTxNotes(
      makeDeviceContext(device, 'ios'),
      'Phone note',
      'phone',
      clock
    )
    // 2300 is under the card; one drag aims it at 40 %:
    expect(drags()).toBe(1)
    expect(device.steps()).toContain('tapOn Notes')
  })

  it('drags an Android scene up while it does not list the Notes title, then into reach', async () => {
    const { clock } = makeFakeClock()
    const { device, drags } = placedScene(3400, 'android')
    await editTxNotes(makeDeviceContext(device), 'Phone note', 'phone', clock)
    // 3400 is off the screen, unlisted: blind drags of 767 to 2633, then
    // 1866, which is listed under the card and aimed at 40 %:
    expect(drags()).toBe(3)
    expect(device.steps()).toContain('tapOn ^Notes$')
  })

  it("drags an iPhone's Notes title down into reach when it is above the band", async () => {
    const { clock } = makeFakeClock()
    const { device, drags } = placedScene(100, 'ios')
    const swipes: Array<[number, number]> = []
    const swipe = device.swipe.bind(device)
    device.swipe = async (params, ...rest) => {
      if (typeof params === 'object') {
        const yOf = (point: unknown): number =>
          Number(String(point).split(', ')[1])
        swipes.push([yOf(params.start), yOf(params.end)])
      }
      return await swipe(params, ...rest)
    }
    await editTxNotes(
      makeDeviceContext(device, 'ios'),
      'Phone note',
      'phone',
      clock
    )
    expect(drags()).toBe(1)
    // A downward drag starts above where it ends:
    expect(swipes[0][0]).toBeLessThan(swipes[0][1])
    expect(device.steps()).toContain('tapOn Notes')
  })

  it('gives up after its drags when the scene does not move, and says where the title was', async () => {
    const { clock } = makeFakeClock()
    const height = 2556
    const device = makeFakeDevice({
      screen: details('Peer note'),
      bounds: { x: 0, y: 0, width: 1179, height }
    })
    const hierarchy = device.hierarchy.bind(device)
    device.hierarchy = async () => {
      const tree = await hierarchy()
      return {
        ...tree,
        children: (tree.children ?? []).map(node =>
          node.text === 'Notes'
            ? { ...node, bounds: { x: 24, y: 2300, width: 120, height: 40 } }
            : node
        )
      }
    }
    await expect(
      editTxNotes(
        makeDeviceContext(device, 'ios'),
        'Phone note',
        'phone',
        clock
      )
    ).rejects.toThrow(
      new CheckpointFailure(
        `A tap on the Notes tile opened no notes modal (no textInputModal.textInput): the Notes title's middle was at ${Math.round(
          (100 * 2320) / height
        )}% of the screen's height; near the tiles the screen showed "Category", another text, "Notes", another text`
      )
    )
    expect(
      device.steps().filter(step => step.startsWith('swipe'))
    ).toHaveLength(5)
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
        'A tap on the Notes tile opened no notes modal (no textInputModal.textInput): the Notes title was on the screen; near the tiles the screen showed "Category", another text, "Notes", another text'
      )
    )
    expect(device.steps()).not.toContain('tapOn textInputModal.textInput')
  })
})
