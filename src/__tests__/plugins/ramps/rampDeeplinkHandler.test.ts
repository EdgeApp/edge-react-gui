import { describe, expect, it, jest } from '@jest/globals'

import {
  rampDeeplinkManager,
  type RampLink,
  type RampLinkHandler
} from '../../../plugins/ramps/rampDeeplinkHandler'

describe('rampDeeplinkManager', () => {
  it('forgets every listener when cleared', () => {
    const handler = jest.fn<RampLinkHandler>()
    rampDeeplinkManager.register('buy', 'banxa', handler)
    rampDeeplinkManager.register('sell', 'banxa', handler)
    rampDeeplinkManager.clear()

    for (const direction of ['buy', 'sell'] as const) {
      const link: RampLink = {
        type: 'ramp',
        direction,
        providerId: 'banxa',
        path: '',
        query: {},
        uri: `https://deep.edge.app/ramp/${direction}/banxa`
      }
      expect(rampDeeplinkManager.handleDeeplink(link).success).toBe(false)
    }
    expect(handler).not.toHaveBeenCalled()
  })
})
