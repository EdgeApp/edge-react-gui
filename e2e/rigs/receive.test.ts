import { describe, expect, it } from '@jest/globals'

import type { HierarchyNode } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { contextOf } from '../test/fakeContext'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import { checkReceive, MINIMUM_BALANCE } from './receive'

const ADDRESS = 'an-address-of-the-key'
const ROW: HierarchyNode = {
  id: 'walletListRow.My XRP.XRP',
  bounds: { x: 0, y: 300, width: 400, height: 70 }
}

/** Checks the Receive scene of a phone that shows these texts on it. */
async function check(
  shown: string[],
  hasMinimum?: boolean
): Promise<{ device: FakeDevice; error: unknown }> {
  let now = 0
  const device = makeFakeDevice({
    screen: ['Receive', MINIMUM_BALANCE, 'OK', 'chevronBack'],
    bounds: { x: 0, y: 0, width: 400, height: 800 }
  })
  const read = device.hierarchy.bind(device)
  device.hierarchy = async () => {
    await read()
    return { children: [ROW, ...shown.map(text => ({ text }))] }
  }
  const error = await checkReceive(
    contextOf(device, [], 'ios'),
    { name: 'My XRP', code: 'XRP' },
    {
      isAddress: text => text === ADDRESS,
      hasMinimum,
      now: () => now,
      sleep: async ms => {
        now += ms
      }
    },
    'phone'
  ).then(
    () => undefined,
    (error: unknown) => error
  )
  return { device, error }
}

const tapsOf = (device: FakeDevice): string[] =>
  device.steps().filter(step => step.startsWith('tapOn'))

describe('checkReceive', () => {
  it.each([
    ['alone', [ADDRESS]],
    ['joined with other texts', [`Your Wallet Address, ${ADDRESS}`]]
  ])('passes on the address %s, and goes back twice', async (_, shown) => {
    const { device, error } = await check(shown)
    expect(error).toBeUndefined()
    expect(tapsOf(device)).toEqual([
      'tapOn 200, 335',
      'tapOn Receive',
      'tapOn chevronBack',
      'tapOn chevronBack'
    ])
  })

  it("answers the chain's least balance first", async () => {
    const { device, error } = await check([ADDRESS], true)
    expect(error).toBeUndefined()
    expect(tapsOf(device).slice(1, 3)).toEqual(['tapOn Receive', 'tapOn OK'])
    expect(device.steps()).toContain(`assertVisible ${MINIMUM_BALANCE}`)
  })

  it('fails on another address, and quotes neither', async () => {
    const { error } = await check(['another-address'])
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(String(error)).toContain(
      'The Receive scene of My XRP did not show the address its key gives'
    )
    expect(String(error)).not.toMatch(/another-address|an-address/)
  })
})
