import { describe, expect, it } from '@jest/globals'
import { fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import { ActivityIndicator, View } from 'react-native'
import { Path } from 'react-native-svg'

import { CryptoIcon } from '../../components/icons/CryptoIcon'
import { QrCode } from '../../components/themed/QrCode'
import { FakeProviders } from '../../util/fake/FakeProviders'

type Rendered = ReturnType<typeof render>

function renderQr(props: React.ComponentProps<typeof QrCode>): Rendered {
  const rendered = render(
    <FakeProviders>
      <QrCode {...props} />
    </FakeProviders>
  )
  // The code waits for its container's size:
  expect(rendered.UNSAFE_queryByType(ActivityIndicator)).not.toBeNull()
  const container = rendered
    .UNSAFE_getAllByType(View)
    .find(view => view.props.onLayout != null)
  if (container == null) throw new Error('Nothing measures the container')
  fireEvent(container, 'layout', { nativeEvent: { layout: { height: 200 } } })
  return rendered
}

describe('QrCode', () => {
  it('shows an asset icon in the center', () => {
    const rendered = renderQr({ data: 'bitcoin:address', pluginId: 'bitcoin' })
    expect(rendered.UNSAFE_queryByType(Path)).not.toBeNull()
    expect(rendered.UNSAFE_getByType(CryptoIcon).props.pluginId).toBe('bitcoin')
    rendered.unmount()
  })

  it('leaves the center empty without an asset', () => {
    const rendered = renderQr({ data: 'https://example.com/' })
    expect(rendered.UNSAFE_queryByType(Path)).not.toBeNull()
    expect(rendered.UNSAFE_queryByType(CryptoIcon)).toBeNull()
    rendered.unmount()
  })
})
