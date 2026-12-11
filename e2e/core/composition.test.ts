import { describe, expect, it } from '@jest/globals'

import { npmPinned } from './composition'

describe('npmPinned', () => {
  it('answers whether a module is on an npm release', () => {
    const composition = {
      'edge-react-gui': '0123abc',
      'edge-core-js': 'npm:2.56.0',
      'edge-exchange-plugins': 'f4edae7'
    }
    // Absent, so on the release this checkout pins:
    expect(npmPinned(composition, 'edge-currency-accountbased')).toBe(true)
    expect(npmPinned(composition, 'edge-core-js')).toBe(true)
    expect(npmPinned(composition, 'edge-exchange-plugins')).toBe(false)
  })
})
