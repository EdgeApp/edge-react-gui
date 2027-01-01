import { describe, expect, it } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'

import { PrivacySettingsScene } from '../../components/scenes/PrivacySettingsScene'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'

describe('PrivacySettingsScene', () => {
  it('lists the networks that have a choice by name, and leaves out the rest', () => {
    const network = (displayName: string, hasChoice: boolean): object =>
      makeFakeCurrencyConfig({
        displayName,
        defaultSettings: hasChoice ? { networkPrivacy: 'none' } : {}
      })
    const rendered = render(
      <FakeProviders
        initialState={{
          core: {
            account: {
              currencyConfig: {
                zcoin: network('Avalanche', true),
                abc: network('Zcash', true),
                none: network('Bitcoin', false),
                mid: network('Monero', true)
              }
            } as any
          }
        }}
      >
        <PrivacySettingsScene
          {...fakeEdgeAppSceneProps('privacySettings', undefined)}
        />
      </FakeProviders>
    )
    expect(
      rendered
        .getAllByText(/^(Avalanche|Zcash|Bitcoin|Monero)$/)
        .map(node => String(node.props.children))
    ).toEqual(['Avalanche', 'Monero', 'Zcash'])
    rendered.unmount()
  })
})
