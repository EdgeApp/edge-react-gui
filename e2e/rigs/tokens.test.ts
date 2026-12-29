import { describe, expect, it } from '@jest/globals'

import type { HierarchyNode } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { contextOf } from '../test/fakeContext'
import { makeFakeDevice } from '../test/fakeDevice'
import { tokenRow, tokenTermsTitle, waitForTokenForm } from './tokens'

/** A made-up contract address: 0x and 40 hexadecimal digits, no token's own. */
const CONTRACT = `0x${'aB'.repeat(20)}`

/** A text input of the Add Token scene at a height, as a read lists it. */
const field = (
  y: number,
  text: string | undefined,
  more: Partial<HierarchyNode> = {}
): HierarchyNode => ({
  id: 'undefined.textInput',
  text,
  bounds: { x: 20, y, width: 360, height: 50 },
  ...more
})

/** The scene behind's search, which an iPhone can still list. */
const SEARCH: HierarchyNode = {
  id: 'manageTokensSearch.textInput',
  text: 'usd',
  bounds: { x: 20, y: 90, width: 360, height: 40 }
}

/** The four fields from the top, filled in. */
const FILLED = [
  field(200, CONTRACT),
  field(300, 'TEST'),
  field(400, 'Test Token'),
  field(500, '18')
]

/** A clock that only the waits move. */
function timing(): { now: () => number; sleep: (ms: number) => Promise<void> } {
  let now = 0
  return {
    now: () => now,
    sleep: async ms => {
      now += ms
    }
  }
}

/** Reads the form of a phone whose hierarchy lists these elements. */
async function read(
  elements: HierarchyNode[],
  expected: Parameters<typeof waitForTokenForm>[1] = {},
  platform: 'android' | 'ios' = 'android'
): Promise<unknown> {
  const device = makeFakeDevice({ elements })
  return await waitForTokenForm(
    contextOf(device, [], platform),
    expected,
    'phone',
    timing()
  ).catch((error: unknown) => error)
}

describe('tokenRow', () => {
  it('is the row id the app gives a token', () => {
    expect(tokenRow('USDC', 'USD Coin')).toEqual({
      id: 'manageTokensRow.USDC.USD Coin'
    })
  })

  it('escapes a name a phone would read as a pattern', () => {
    const { id = '' } = tokenRow('TKN', 'Token (old)')
    const pattern = new RegExp(`^${id}$`)
    expect(pattern.test('manageTokensRow.TKN.Token (old)')).toBe(true)
    expect(pattern.test('manageTokensRow.TKN.Token old')).toBe(false)
  })
})

describe('tokenTermsTitle', () => {
  it("names the chain's own coin", () => {
    expect(tokenTermsTitle('ETH')).toBe('ETH Needed to Send Tokens')
  })
})

describe('waitForTokenForm', () => {
  const form = {
    contractAddress: CONTRACT,
    currencyCode: 'TEST',
    displayName: 'Test Token',
    decimals: '18'
  }

  it('reads the four fields from the top, whatever order a read lists them in', async () => {
    const [address, code, name, decimals] = FILLED
    expect(await read([decimals, name, address, code])).toEqual(form)
  })

  it("leaves out the search of the scene behind, and what has no place or no input's id", async () => {
    expect(
      await read([
        SEARCH,
        ...FILLED,
        { id: 'undefined.textInput', text: 'no bounds' },
        { id: 'saveButton', text: 'Save', bounds: SEARCH.bounds },
        { text: 'Contract Address', bounds: SEARCH.bounds }
      ])
    ).toEqual(form)
  })

  it('takes an input an iPhone lists with no id, on an iPhone only', async () => {
    const [address, code, name] = FILLED
    const unnamed: HierarchyNode = {
      type: 'TextField',
      text: '18',
      bounds: { x: 20, y: 500, width: 360, height: 50 }
    }
    expect(await read([address, code, name, unnamed], {}, 'ios')).toEqual(form)
    const error = await read([address, code, name, unnamed], {}, 'android')
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(String(error)).toContain('showed 3 text fields, not its 4')
  })

  it('reads an empty field as holding nothing', async () => {
    expect(
      await read([
        field(200, undefined),
        field(300, undefined),
        field(400, undefined),
        field(500, undefined)
      ])
    ).toEqual({
      contractAddress: '',
      currencyCode: '',
      displayName: '',
      decimals: ''
    })
  })

  it('compares a contract address without its case, and nothing else so', async () => {
    expect(
      await read(FILLED, { contractAddress: CONTRACT.toLowerCase() })
    ).toEqual(form)
    const error = await read(FILLED, { currencyCode: 'test' })
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(String(error)).toContain(
      'The Add Token scene\'s fields never held {"currencyCode":"test"}'
    )
    expect(String(error)).toContain('currencyCode "TEST"')
  })

  it('lets a field that is not named hold anything', async () => {
    expect(await read(FILLED, { decimals: '18' })).toEqual(form)
  })

  it.each([
    ['no field', [], 0],
    ['three fields', FILLED.slice(0, 3), 3],
    ['five fields', [...FILLED, field(600, 'more')], 5]
  ])('fails on a scene with %s', async (_, elements, count) => {
    const error = await read(elements)
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(String(error)).toContain(
      `The Add Token scene showed ${count} text fields, not its 4`
    )
  })
})
