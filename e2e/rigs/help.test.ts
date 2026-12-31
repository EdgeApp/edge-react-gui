/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals'

import { contextOf } from '../test/fakeContext'
import { makeFakeDevice } from '../test/fakeDevice'
import { openHelp } from './help'

describe('openHelp', () => {
  it('taps Help on the open scene, scrolls to the line, and once more', async () => {
    const device = makeFakeDevice({ screen: ['Help', 'Build 26123012'] })
    await openHelp(contextOf(device), 'Build 26123012')
    expect(device.log.map(({ command }) => command)).toEqual([
      'tapOn',
      'scrollUntilVisible',
      'scroll'
    ])
    expect(device.log[1].params).toMatchObject({
      element: { text: 'Build 26123012' },
      direction: 'DOWN'
    })
  })
})
