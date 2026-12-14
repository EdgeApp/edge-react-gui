import { describe, expect, it } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'

import { HelpModal } from '../../components/modals/HelpModal'
import { loadE2eStack } from '../../util/e2eStack'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { makeStackDisklet, withE2eStacks } from '../../util/fake/fakeE2eStack'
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
    await withE2eStacks(true, async () => {
      const disklet = await makeStackDisklet('{ "name": "p07" }')
      expect(await loadE2eStack(disklet)).toBe('p07')

      const rendered = render(
        <FakeProviders>
          <HelpModal bridge={fakeAirshipBridge} navigation={fakeNavigation} />
        </FakeProviders>
      )
      expect(rendered.getByText('Test stack: p07')).toBeTruthy()
      rendered.unmount()
    })
  })
})
