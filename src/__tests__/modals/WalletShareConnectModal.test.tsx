import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { fireEvent, render } from '@testing-library/react-native'
import { WalletShareNoAnswerError } from 'edge-core-js'
import * as React from 'react'

import { WalletShareConnectModal } from '../../components/modals/WalletShareConnectModal'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { countFades, passTime } from '../../util/fake/fakeFades'
import { FakeProviders } from '../../util/fake/FakeProviders'

type Rendered = ReturnType<typeof render>

interface Answer {
  resolve: (details: unknown) => void
  reject: (error: unknown) => void
}

describe('WalletShareConnectModal', () => {
  let answers: Answer[]
  let resolve: jest.Mock
  let showError: any

  beforeEach(() => {
    answers = []
    resolve = jest.fn()
    showError = jest
      .spyOn(AirshipInstance, 'showError')
      .mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const fetchWalletShareDetails = jest.fn(
    async (_lobbyId: string) =>
      await new Promise((resolve, reject) => {
        answers.push({ resolve, reject })
      })
  )
  const account: any = { fetchWalletShareDetails }

  const renderConnect = (counterpartyName = 'Ada'): Rendered =>
    render(
      <FakeProviders>
        <WalletShareConnectModal
          bridge={{ ...fakeAirshipBridge, resolve }}
          account={account}
          lobbyId="lobby"
          counterpartyName={counterpartyName}
        />
      </FakeProviders>
    )

  it('answers with what the other device wants', async () => {
    for (const kind of ['storage', 'currency']) {
      const rendered = renderConnect()
      expect(
        rendered.queryByText(lstrings.wallet_share_connect_waiting)
      ).not.toBeNull()
      expect(fetchWalletShareDetails).toHaveBeenLastCalledWith('lobby')
      const details = { kind, lobbyId: 'second', walletType: 'some-type' }
      answers[answers.length - 1].resolve(details)
      await passTime(20)
      expect(resolve).toHaveBeenLastCalledWith(details)
      rendered.unmount()
    }
  })

  it('names the other party, or nobody', () => {
    const named = renderConnect()
    expect(JSON.stringify(named.toJSON())).toContain('Connecting to ')
    expect(named.queryByText('Ada')).not.toBeNull()
    named.unmount()

    const nameless = renderConnect('')
    expect(nameless.queryByText('Connecting')).not.toBeNull()
    nameless.unmount()
  })

  it('offers another try when there is no answer', async () => {
    const rendered = renderConnect()
    answers[0].reject(new WalletShareNoAnswerError())
    expect(await countFades(rendered, 400)).toBe(1)
    expect(
      rendered.queryByText(lstrings.wallet_share_connect_no_answer)
    ).not.toBeNull()
    expect(
      rendered.queryByText(lstrings.wallet_share_connect_waiting)
    ).toBeNull()
    expect(rendered.queryByText(lstrings.string_ok)).toBeNull()

    fireEvent.press(rendered.getByText(lstrings.wallet_share_connect_retry))
    expect(await countFades(rendered, 400)).toBe(1)
    expect(answers).toHaveLength(2)
    expect(
      rendered.queryByText(lstrings.wallet_share_connect_waiting)
    ).not.toBeNull()
    expect(resolve).not.toHaveBeenCalled()
    expect(showError).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('says why it refuses a type, without showing the type', async () => {
    const cases = [
      ['reserved', lstrings.wallet_share_invalid_link],
      ['malformed', lstrings.wallet_share_invalid_link],
      [
        'unsupported',
        'This version of Edge does not support this kind of wallet.'
      ]
    ]
    for (const [kind, message] of cases) {
      const rendered = renderConnect()
      resolve.mockClear()
      answers[answers.length - 1].resolve({
        kind,
        lobbyId: 'second',
        walletType: 'strange text'
      })
      await passTime(400)
      expect(rendered.queryByText(message)).not.toBeNull()
      expect(JSON.stringify(rendered.toJSON())).not.toContain('strange text')
      expect(
        rendered.queryByText(lstrings.wallet_share_connect_retry)
      ).toBeNull()
      expect(resolve).not.toHaveBeenCalled()
      fireEvent.press(rendered.getByText(lstrings.string_ok))
      await passTime(20)
      expect(resolve.mock.calls).toEqual([[undefined]])
      rendered.unmount()
    }
  })

  it('closes on any other error, and shows it', async () => {
    const rendered = renderConnect()
    const error = new Error('No network')
    answers[0].reject(error)
    await passTime(20)
    expect(showError.mock.calls).toEqual([[error]])
    expect(resolve.mock.calls).toEqual([[undefined]])
    rendered.unmount()
  })

  it('can be closed at any time, and then ignores the answer', async () => {
    for (const answer of [
      ({ resolve }: Answer) => {
        resolve({ kind: 'storage', lobbyId: 'second', walletType: 'type' })
      },
      ({ reject }: Answer) => {
        reject(new Error('Too late'))
      }
    ]) {
      const rendered = renderConnect()
      resolve.mockClear()
      fireEvent.press(rendered.getByTestId('modal-close-button'))
      answer(answers[answers.length - 1])
      await passTime(20)
      expect(resolve.mock.calls).toEqual([[undefined]])
      expect(showError).not.toHaveBeenCalled()
      rendered.unmount()
    }
  })
})
