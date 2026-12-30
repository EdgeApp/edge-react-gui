import { describe, expect, it, jest } from '@jest/globals'
import { act, render } from '@testing-library/react-native'
import type { EdgeCurrencyWallet, EdgeMemoryWallet } from 'edge-core-js'
import * as React from 'react'

import { SweepPrivateKeyProcessingScene } from '../../components/scenes/SweepPrivateKeyProcessingScene'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

const tokenId = 'dac17f958d2ee523a2206206994597c13d831ec7'

/** Opens the scene, and returns its navigation and a way to send a sync ratio */
const openScene = async (
  syncRatio: number
): Promise<{
  replace: jest.Mock
  sendSyncRatio: (syncRatio: number) => void
}> => {
  const watchers = new Map<string, (value: unknown) => void>()
  const fakeMemoryWallet: unknown = {
    balanceMap: new Map([
      [null, '0'],
      [tokenId, '20000']
    ]),
    changeEnabledTokenIds: async () => {},
    startEngine: async () => {},
    syncStatus: { totalRatio: syncRatio },
    watch: (name: string, callback: (value: unknown) => void) => {
      watchers.set(name, callback)
      return () => {}
    }
  }
  const fakeReceivingWallet: unknown = {
    currencyConfig: { allTokens: { [tokenId]: { displayName: 'Tether' } } },
    currencyInfo: ethCurrencyInfo
  }
  const sceneProps = fakeEdgeAppSceneProps('sweepPrivateKeyProcessing', {
    memoryWalletPromise: Promise.resolve(fakeMemoryWallet as EdgeMemoryWallet),
    receivingWallet: fakeReceivingWallet as EdgeCurrencyWallet
  })
  const replace = jest.fn()
  const navigation: unknown = { replace }

  render(
    <FakeProviders initialState={fakeRootState}>
      <SweepPrivateKeyProcessingScene
        {...sceneProps}
        navigation={navigation as typeof sceneProps.navigation}
      />
    </FakeProviders>
  )
  await act(async () => {})
  return {
    replace,
    sendSyncRatio: syncRatio => watchers.get('syncRatio')?.(syncRatio)
  }
}

describe('SweepPrivateKeyProcessingScene', () => {
  it('lists the assets once the wallet syncs', async () => {
    const { replace, sendSyncRatio } = await openScene(0)
    expect(replace).not.toHaveBeenCalled()

    await act(async () => {
      sendSyncRatio(1)
    })
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith(
      'sweepPrivateKeySelectCrypto',
      expect.objectContaining({
        sweepPrivateKeyList: [
          expect.objectContaining({ displayName: 'Tether', tokenId }),
          expect.objectContaining({ tokenId: null })
        ]
      })
    )
  })

  it('lists the assets of a wallet that synced before the scene watched it', async () => {
    const { replace } = await openScene(1)

    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith(
      'sweepPrivateKeySelectCrypto',
      expect.anything()
    )
  })
})
