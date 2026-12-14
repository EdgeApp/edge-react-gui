import { describe, expect, it } from '@jest/globals'

import { dismissModals } from '../rigs/modals'
import { makeFakeDevice } from '../test/fakeDevice'
import type { EdgeE2eContext } from './context'

const contextOf = (device: ReturnType<typeof makeFakeDevice>): EdgeE2eContext =>
  ({ device: () => device } as unknown as EdgeE2eContext)

const taps = (device: ReturnType<typeof makeFakeDevice>): unknown[] =>
  device.log
    .filter(({ command }) => command === 'tapOn')
    .map(({ params }) => {
      const { text, textRegex, below } = params as Record<string, unknown>
      return { text, textRegex, below }
    })

describe('dismissModals', () => {
  it('declines notifications with Cancel by default', async () => {
    const device = makeFakeDevice()
    await dismissModals(contextOf(device))
    expect(taps(device)).toEqual([
      {
        text: 'Cancel',
        textRegex: undefined,
        below: { text: 'Security is Our Priority' }
      },
      {
        text: 'Dismiss',
        textRegex: undefined,
        below: { text: 'How Did You Discover Edge?' }
      },
      {
        text: 'Not Now',
        textRegex: undefined,
        below: { text: 'Claim Your Web3 Handle' }
      }
    ])
    const declined = makeFakeDevice()
    await dismissModals(contextOf(declined), undefined, {
      notifications: 'cancel'
    })
    expect(taps(declined)).toEqual(taps(device))
  })

  it("grants notifications: Enable, then the phone's Allow, exactly", async () => {
    const device = makeFakeDevice()
    await dismissModals(contextOf(device), 'phone', { notifications: 'enable' })
    expect(taps(device).slice(0, 2)).toEqual([
      {
        text: 'Enable',
        textRegex: undefined,
        below: { text: 'Security is Our Priority' }
      },
      { text: undefined, textRegex: '^Allow$', below: undefined }
    ])
    expect(taps(device)).toHaveLength(4)
    expect(
      device.log
        .filter(({ command }) => command === 'tapOn')
        .every(
          ({ params }) => (params as { optional?: boolean }).optional === true
        )
    ).toBe(true)
  })
})
