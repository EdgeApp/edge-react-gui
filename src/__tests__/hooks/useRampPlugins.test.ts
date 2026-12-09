import { describe, expect, it, jest } from '@jest/globals'
import { act, renderHook, waitFor } from '@testing-library/react-native'
import type { EdgeAccount } from 'edge-core-js'

import { useRampPlugins } from '../../hooks/useRampPlugins'
import { applyGuiPluginMaps } from '../../pluginMaps'

const mockNavigation = {}
const mockDispatch = jest.fn()
const mockFactory = jest.fn((config: { initOptions: unknown }) => ({
  initOptions: config.initOptions
}))

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation
}))
jest.mock('react-redux', () => ({
  useDispatch: () => mockDispatch
}))
jest.mock('../../plugins/ramps/allRampPlugins', () => ({
  pluginFactories: {
    banxa: (config: { initOptions: unknown }) => mockFactory(config),
    paybis: (config: { initOptions: unknown }) => mockFactory(config)
  }
}))
jest.mock('../../plugins/ramps/utils/createStore', () => ({
  createStore: () => ({})
}))
jest.mock('../../actions/RequestReviewActions', () => ({
  updateFiatPurchaseCount: jest.fn()
}))
jest.mock('../../util/tracking', () => ({
  logEvent: jest.fn()
}))

const account = { dataStore: {}, disklet: {} } as unknown as EdgeAccount

describe('useRampPlugins', () => {
  it('rebuilds its plugins when the ramp plugin keys change', async () => {
    applyGuiPluginMaps({
      guiApiKeys: {},
      rampPlugins: { banxa: { apiKey: 'default-banxa' } }
    })
    const rendered = renderHook(() => useRampPlugins({ account }))
    await waitFor(() => {
      expect(rendered.result.current.isLoading).toBe(false)
    })
    expect(rendered.result.current.data).toEqual([
      { initOptions: { apiKey: 'default-banxa' } }
    ])

    act(() => {
      applyGuiPluginMaps({
        guiApiKeys: {},
        rampPlugins: {
          banxa: { apiKey: 'hardware-banxa' },
          paybis: { apiKey: 'hardware-paybis' }
        }
      })
    })
    await waitFor(() => {
      expect(rendered.result.current.data).toHaveLength(2)
    })
    expect(rendered.result.current.data).toEqual([
      { initOptions: { apiKey: 'hardware-banxa' } },
      { initOptions: { apiKey: 'hardware-paybis' } }
    ])

    rendered.unmount()
    mockFactory.mockClear()
    applyGuiPluginMaps({ guiApiKeys: {}, rampPlugins: {} })
    expect(mockFactory).not.toHaveBeenCalled()
  })
})
