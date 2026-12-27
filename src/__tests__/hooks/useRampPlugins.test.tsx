import { describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import { makeMemoryDisklet } from 'disklet'
import type { EdgeAccount } from 'edge-core-js'
import * as React from 'react'

import { updateFiatPurchaseCount } from '../../actions/RequestReviewActions'
import { ENV } from '../../env'
import { useRampPlugins } from '../../hooks/useRampPlugins'
import type { RampPluginConfig } from '../../plugins/ramps/rampPluginTypes'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { flushPromises } from '../../util/fake/flushPromises'

let mockConfig: RampPluginConfig | undefined
jest.mock('../../plugins/ramps/allRampPlugins', () => ({
  pluginFactories: {
    fake: (config: RampPluginConfig) => {
      mockConfig = config
      return { pluginId: 'fake' }
    }
  }
}))
jest.mock('../../actions/RequestReviewActions', () => ({
  updateFiatPurchaseCount: jest.fn()
}))
jest.mock('../../util/tracking', () => ({
  logEvent: () => ({ type: 'LOG_EVENT' })
}))

const account = {
  dataStore: {},
  disklet: makeMemoryDisklet()
} as unknown as EdgeAccount

const Loader: React.FC = () => {
  useRampPlugins({ account })
  return null
}

describe('useRampPlugins', () => {
  it('counts successful orders and logs a count that fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const count = jest.fn(async () => {
      throw new Error('disk full')
    })
    jest.mocked(updateFiatPurchaseCount).mockReturnValue(count)
    ENV.RAMP_PLUGIN_INITS.fake = {}
    const rendered = render(
      <FakeProviders>
        <Loader />
      </FakeProviders>
    )
    await act(async () => {
      await flushPromises()
    })

    mockConfig?.onLogEvent('Buy_Quote', undefined as any)
    mockConfig?.onLogEvent('Buy_Success', undefined as any)
    mockConfig?.onLogEvent('Sell_Success', undefined as any)
    await flushPromises()
    expect(count).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledWith(
      'Failed to update the fiat purchase count',
      new Error('disk full')
    )

    delete ENV.RAMP_PLUGIN_INITS.fake
    warn.mockRestore()
    rendered.unmount()
  })
})
