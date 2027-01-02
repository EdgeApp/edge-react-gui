import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render } from '@testing-library/react-native'
import qrcodeGenerator from 'qrcode-generator'
import * as React from 'react'
import { ActivityIndicator, View } from 'react-native'
import { Path } from 'react-native-svg'

import { CryptoIcon } from '../../components/icons/CryptoIcon'
import { QrCode } from '../../components/themed/QrCode'
import { FakeProviders } from '../../util/fake/FakeProviders'

jest.mock('qrcode-generator', () =>
  jest.fn(jest.requireActual<typeof qrcodeGenerator>('qrcode-generator'))
)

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

  it('makes its picture once for each text', () => {
    const generate = jest.mocked(qrcodeGenerator)
    const makeElement = (
      data: string,
      marginRem: number
    ): React.ReactElement => (
      <FakeProviders>
        <QrCode data={data} marginRem={marginRem} />
      </FakeProviders>
    )
    const rendered = renderQr({ data: 'one', marginRem: 1 })
    const getPath = (): string => rendered.UNSAFE_getByType(Path).props.d
    const path = getPath()
    generate.mockClear()

    rendered.rerender(makeElement('one', 2))
    expect(generate).not.toHaveBeenCalled()
    expect(getPath()).toBe(path)

    rendered.rerender(makeElement('two', 2))
    expect(generate).toHaveBeenCalledTimes(1)
    expect(getPath()).not.toBe(path)
    rendered.unmount()
  })
})
