import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import * as React from 'react'

import { showPendingTxModal } from '../../components/modals/PendingTxModal'
import { Airship } from '../../components/services/AirshipInstance'
import { Paragraph } from '../../components/themed/EdgeText'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

const evmWallet: any = {
  currencyInfo: { pluginId: 'ethereum' },
  getTransactions: async () => [],
  id: 'wallet-1'
}

describe('PendingTxModal', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('names the Full Resync menu item', async () => {
    let modal: React.ReactNode
    jest
      .spyOn(Airship, 'show')
      .mockImplementation(
        async (renderModal: (bridge: any) => React.ReactNode) => {
          modal = renderModal(fakeAirshipBridge)
        }
      )
    await showPendingTxModal(evmWallet, null, fakeNavigation as any)
    const rendered = render(<FakeProviders>{modal}</FakeProviders>)
    // The modal looks up the pending transactions in an async effect:
    await act(async () => {
      await jest.advanceTimersByTimeAsync(100)
    })

    const message = String(rendered.UNSAFE_getByType(Paragraph).props.children)
    process.stdout.write(`Pending transaction modal: ${message}\n`)
    expect(rendered.queryByText(message)).not.toBeNull()
    expect(message).toContain("use Full Resync from the wallet's menu")
    rendered.unmount()
  })
})
