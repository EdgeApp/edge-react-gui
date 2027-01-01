import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react-native'
import type { JsonObject } from 'edge-core-js'
import * as React from 'react'

import { ChangeMiningFeeScene } from '../../components/scenes/ChangeMiningFeeScene'
import { FilledTextInput } from '../../components/themed/FilledTextInput'
import { lstrings } from '../../locales/strings'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

const wallet: any = {
  id: 'fakeWallet',
  currencyInfo: {
    ...ethCurrencyInfo,
    defaultSettings: { customFeeSettings: ['gasLimit', 'gasPrice'] }
  },
  watch: () => () => {}
}
const state: FakeState = {
  core: {
    account: {
      currencyWallets: { [wallet.id]: wallet },
      watch: () => () => {}
    } as any
  }
}

/** Opens the scene, and gives what its Done button submits. */
const open = (customNetworkFee: JsonObject): jest.Mock => {
  const onSubmit = jest.fn()
  render(
    <FakeProviders initialState={state}>
      <ChangeMiningFeeScene
        {...fakeEdgeAppSceneProps('changeMiningFee2', {
          maxSpendSet: false,
          spendInfo: {
            tokenId: null,
            spendTargets: [],
            networkFeeOption: 'custom',
            customNetworkFee
          },
          tokenId: null,
          walletId: wallet.id,
          onSubmit
        })}
      />
    </FakeProviders>
  )
  return onSubmit
}
const fields = (): Array<typeof screen.root> =>
  screen.UNSAFE_getAllByType(FilledTextInput)
const values = (): unknown[] => fields().map(field => field.props.value)

describe('ChangeMiningFeeScene', () => {
  it('keeps the custom fees of the wallet', () => {
    open({ gasLimit: '21000', gasPrice: '7' })
    expect(values()).toEqual(['21000', '7'])
  })

  it.each([
    ['none', {}],
    // As many keys as the wallet's own, as two plugins send:
    [
      'a fee inside a fee',
      {
        networkFeeOption: 'custom',
        customNetworkFee: { gasLimit: '21000', gasPrice: '7' }
      }
    ],
    ['an amount', { currencyCode: 'ETH', nativeAmount: '1' }]
  ])('opens with empty fees when it is given %s', (_title, fee) => {
    const onSubmit = open(fee)
    expect(values()).toEqual(['', ''])
    fireEvent.changeText(
      screen.getAllByTestId('undefined.textInput')[0],
      '21000'
    )
    fireEvent.press(screen.getByText(lstrings.string_done_cap))
    expect(onSubmit.mock.calls).toEqual([
      ['custom', { gasLimit: '21000', gasPrice: '' }]
    ])
  })
})
