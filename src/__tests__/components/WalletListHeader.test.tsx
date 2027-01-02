import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'

import * as WalletShareActions from '../../actions/WalletShareActions'
import { BalanceCard } from '../../components/cards/BalanceCard'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { WalletListHeader } from '../../components/themed/WalletListHeader'
import { passTime } from '../../util/fake/fakeFades'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

type Rendered = ReturnType<typeof render>

const account: any = {
  currencyWallets: {},
  currencyConfig: {},
  activeWalletIds: [],
  watch: () => () => {}
}
const state: FakeState = { core: { account } }

const makeHeader = (
  hasOpened: React.RefObject<boolean>,
  searching: boolean
): React.ReactElement => (
  <FakeProviders initialState={state}>
    <WalletListHeader
      hasOpened={hasOpened}
      navigation={fakeNavigation as any}
      searching={searching}
      openSortModal={() => {}}
    />
  </FakeProviders>
)

/** The enter animation around the share button, if it has one. */
const getEntering = (rendered: Rendered): unknown => {
  let node: ReturnType<Rendered['getByTestId']> | null =
    rendered.getByTestId('shareButton')
  while (node != null && node.props.entering == null) node = node.parent
  return node?.props.entering
}

describe('WalletListHeader', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('has a share button, which reports a failed share', async () => {
    const error = new Error('No network')
    const start = jest
      .spyOn(WalletShareActions, 'startWalletShare')
      .mockRejectedValue(error)
    const showError = jest
      .spyOn(AirshipInstance, 'showError')
      .mockImplementation(() => {})
    const rendered = render(makeHeader({ current: false }, false))
    fireEvent.press(rendered.getByTestId('shareButton'))
    await passTime(100)
    expect(start).toHaveBeenCalledTimes(1)
    expect(start.mock.calls[0][0]).toBe(account)
    expect(showError).toHaveBeenCalledWith(error)
    rendered.unmount()
  })

  it('starts one share for a double press', async () => {
    let finish: () => void = () => {}
    const start = jest
      .spyOn(WalletShareActions, 'startWalletShare')
      .mockImplementation(async () => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
      })
    const rendered = render(makeHeader({ current: false }, false))
    fireEvent.press(rendered.getByTestId('shareButton'))
    await passTime(1000)
    fireEvent.press(rendered.getByTestId('shareButton'))
    await passTime(100)
    expect(start).toHaveBeenCalledTimes(1)

    finish()
    await passTime(1000)
    fireEvent.press(rendered.getByTestId('shareButton'))
    await passTime(100)
    expect(start).toHaveBeenCalledTimes(2)
    finish()
    await passTime(100)
    rendered.unmount()
  })

  it('leaves for a search, and returns without sliding in', () => {
    const hasOpened = { current: false }
    const rendered = render(makeHeader(hasOpened, false))
    expect(getEntering(rendered)).toBeDefined()
    hasOpened.current = true

    rendered.rerender(makeHeader(hasOpened, true))
    expect(rendered.queryByTestId('shareButton')).toBeNull()
    expect(rendered.UNSAFE_queryByType(BalanceCard)).toBeNull()

    rendered.rerender(makeHeader(hasOpened, false))
    expect(rendered.UNSAFE_queryByType(BalanceCard)).not.toBeNull()
    expect(getEntering(rendered)).toBeUndefined()
    rendered.unmount()
  })
})
