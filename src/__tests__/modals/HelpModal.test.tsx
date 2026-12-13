import { describe, expect, it } from '@jest/globals'
import { render } from '@testing-library/react-native'
import { makeMemoryDisklet } from 'disklet'
import * as React from 'react'

import { HelpModal } from '../../components/modals/HelpModal'
import { CONFIG } from '../../config'
import { loadE2eStack } from '../../util/e2eStack'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

describe('HelpModal', () => {
  it('should render with loading props', () => {
    const rendered = render(
      <FakeProviders>
        <HelpModal bridge={fakeAirshipBridge} navigation={fakeNavigation} />
      </FakeProviders>
    )

    expect(rendered.toJSON()).toMatchSnapshot()
    expect(rendered.queryByText(/^Test stack:/)).toBe(null)
    rendered.unmount()
  })

  // Last in the file, since it fills the stack cache this file shares:
  it('shows the test stack under the version and build', async () => {
    const before = CONFIG.ENABLE_E2E_STACKS
    CONFIG.ENABLE_E2E_STACKS = true
    try {
      const disklet = makeMemoryDisklet()
      await disklet.setText('e2eStack.json', '{ "name": "p07" }')
      expect(await loadE2eStack(disklet)).toBe('p07')

      const rendered = render(
        <FakeProviders>
          <HelpModal bridge={fakeAirshipBridge} navigation={fakeNavigation} />
        </FakeProviders>
      )
      expect(rendered.getByText('Test stack: p07')).toBeTruthy()
      rendered.unmount()
    } finally {
      CONFIG.ENABLE_E2E_STACKS = before
    }
  })
})
