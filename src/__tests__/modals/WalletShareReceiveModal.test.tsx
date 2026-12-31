import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import { ActivityIndicator } from 'react-native'

import { WalletShareReceiveModal } from '../../components/modals/WalletShareReceiveModal'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { QrCode } from '../../components/themed/QrCode'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'

type Rendered = ReturnType<typeof render>

const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms)
  })
}

describe('WalletShareReceiveModal', () => {
  let pending: any
  let resolve: jest.Mock
  let showError: any
  let showToast: any
  let onEditNickname: jest.Mock<() => void>

  beforeEach(() => {
    const watchers = new Map<string, Array<(value: unknown) => void>>()
    pending = {
      state: 'pending',
      uri: 'https://deep.edge.app/request-wallets/1234567890a?name=Bob',
      cancelRequest: jest.fn(async () => {}),
      watch: (name: string, callback: (value: unknown) => void) => {
        watchers.set(name, [...(watchers.get(name) ?? []), callback])
        return () => {}
      },
      update: async (changes: object) => {
        await act(async () => {
          Object.assign(pending, changes)
          for (const [name, value] of Object.entries(changes)) {
            for (const callback of watchers.get(name) ?? []) callback(value)
          }
        })
      }
    }
    resolve = jest.fn()
    onEditNickname = jest.fn()
    showError = jest
      .spyOn(AirshipInstance, 'showError')
      .mockImplementation(() => {})
    showToast = jest
      .spyOn(AirshipInstance, 'showToast')
      .mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const renderModal = (showQr?: boolean): Rendered =>
    render(
      <FakeProviders>
        <WalletShareReceiveModal
          bridge={{ ...fakeAirshipBridge, resolve }}
          nickname="Bob"
          pending={pending}
          showQr={showQr}
          onEditNickname={onEditNickname}
        />
      </FakeProviders>
    )

  it('goes from the QR code to waiting to done', async () => {
    const rendered = renderModal()
    expect(rendered.UNSAFE_getByType(QrCode).props.data).toBe(pending.uri)
    expect(
      rendered.queryByText(lstrings.wallet_share_receive_instructions)
    ).not.toBeNull()
    fireEvent.press(rendered.getByTestId('walletShareReceiveNickname'))
    expect(onEditNickname).toHaveBeenCalledTimes(1)

    // Both show while they dissolve into each other:
    await pending.update({ state: 'started' })
    await wait(100)
    expect(rendered.UNSAFE_queryByType(QrCode)).not.toBeNull()
    expect(
      rendered.queryByText(lstrings.wallet_share_receive_waiting)
    ).not.toBeNull()
    await wait(500)
    expect(rendered.UNSAFE_queryByType(QrCode)).toBeNull()
    expect(rendered.queryByTestId('walletShareReceiveNickname')).toBeNull()

    await pending.update({ state: 'done', receivedWalletIds: ['wallet-a'] })
    expect(resolve.mock.calls[0]).toEqual([['wallet-a']])
    expect(showError).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('only waits when there is no QR code to show', () => {
    const rendered = renderModal(false)
    expect(rendered.UNSAFE_queryByType(QrCode)).toBeNull()
    expect(rendered.UNSAFE_queryByType(ActivityIndicator)).not.toBeNull()
    rendered.unmount()
  })

  it('shows an error and closes', async () => {
    const rendered = renderModal()
    const error = new Error('Bad reply')
    await pending.update({ error, state: 'error' })
    expect(showError).toHaveBeenCalledWith(error)
    expect(resolve).toHaveBeenCalledWith(undefined)
    rendered.unmount()
  })

  it("closes at once on the user's own cancel, with no message", async () => {
    // Core closes the share first, and only then learns the network is down:
    pending.cancelRequest = jest.fn(async () => {
      await pending.update({ state: 'closed' })
      throw new Error('No network')
    })
    const rendered = renderModal()
    fireEvent.press(rendered.getByTestId('modal-close-button'))
    expect(resolve).toHaveBeenCalledWith(undefined)
    await wait(100)
    expect(pending.cancelRequest).toHaveBeenCalledTimes(1)
    expect(showToast).not.toHaveBeenCalled()
    expect(showError).not.toHaveBeenCalled()
    rendered.unmount()
  })
})
