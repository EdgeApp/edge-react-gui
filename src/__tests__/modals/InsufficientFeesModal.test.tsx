import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { render, type RenderAPI } from '@testing-library/react-native'
import { type EdgeCurrencyWallet, InsufficientFundsError } from 'edge-core-js'
import type * as React from 'react'
import type { AirshipBridge } from 'react-native-airship'

import { showInsufficientFeesModal } from '../../components/modals/InsufficientFeesModal'
import { Airship } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeNavigation } from '../../util/fake/fakeSceneProps'

const currencyConfig = makeFakeCurrencyConfig({
  ...ethCurrencyInfo,
  displayName: 'Arbitrum One',
  pluginId: 'arbitrum'
})

/** Opens the modal and renders what it hands to Airship. */
const renderModal = async (hideBuyAndSwap?: boolean): Promise<RenderAPI> => {
  const show = jest
    .spyOn(Airship, 'show')
    .mockImplementation(async () => undefined)
  const wallet: Partial<EdgeCurrencyWallet> = {
    currencyConfig,
    currencyInfo: currencyConfig.currencyInfo
  }
  await showInsufficientFeesModal({
    coreError: new InsufficientFundsError({
      networkFee: '12000000000000',
      tokenId: null
    }),
    hideBuyAndSwap,
    navigation: fakeNavigation,
    wallet: wallet as EdgeCurrencyWallet
  })
  const renderElement = show.mock.calls[0][0] as (
    bridge: AirshipBridge<unknown>
  ) => React.ReactElement
  return render(
    <FakeProviders>{renderElement(fakeAirshipBridge)}</FakeProviders>
  )
}

describe('showInsufficientFeesModal', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('offers to buy or swap by default', async () => {
    const rendered = await renderModal()
    expect(rendered.getByText('Buy ETH')).toBeTruthy()
    expect(rendered.getByText(lstrings.buy_crypto_modal_exchange)).toBeTruthy()
    rendered.unmount()
  })

  it('only asks for a deposit when buying and swapping cannot help', async () => {
    const rendered = await renderModal(true)
    expect(rendered.getByText(/0\.000012.*Arbitrum One.*deposit/)).toBeTruthy()
    expect(rendered.getByText(lstrings.string_ok)).toBeTruthy()
    expect(rendered.queryByText('Buy ETH')).toBeNull()
    expect(rendered.queryByText(lstrings.buy_crypto_modal_exchange)).toBeNull()
    rendered.unmount()
  })
})
