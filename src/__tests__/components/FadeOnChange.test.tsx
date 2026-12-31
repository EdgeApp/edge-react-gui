import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { render } from '@testing-library/react-native'
import * as React from 'react'
import { Text } from 'react-native'
import Animated, {
  ReducedMotionConfig,
  ReduceMotion
} from 'react-native-reanimated'

import * as DeviceSettingsActions from '../../actions/DeviceSettingsActions'
import { FadeOnChange } from '../../components/common/FadeOnChange'
import { asDeviceSettings } from '../../types/types'
import { countFades, getFadeOpacity, passTime } from '../../util/fake/fakeFades'

interface Content {
  text: string
  small?: boolean
  loading?: boolean
}

type Rendered = ReturnType<typeof render>

const makeElement = (value: Content): React.ReactElement => (
  <FadeOnChange
    value={value}
    isReady={value => value.loading !== true}
    shouldFade={(drawn, next) => next.small !== true && next.loading !== true}
  >
    {(value, fadeProps) => (
      <Animated.View {...fadeProps}>
        <Text testID="content">{value.text}</Text>
      </Animated.View>
    )}
  </FadeOnChange>
)

const getText = (rendered: Rendered): string =>
  rendered.getByTestId('content').props.children

describe('FadeOnChange', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('changes its content only once faded out', async () => {
    const rendered = render(makeElement({ text: 'one' }))
    expect(getFadeOpacity(rendered)).toBe(1)

    rendered.rerender(makeElement({ text: 'two' }))
    await passTime(50)
    expect(getText(rendered)).toBe('one')
    expect(getFadeOpacity(rendered)).toBeGreaterThan(0)
    expect(getFadeOpacity(rendered)).toBeLessThan(1)

    await passTime(80)
    expect(getText(rendered)).toBe('two')
    expect(getFadeOpacity(rendered)).toBeLessThan(0.5)
    await passTime(300)
    expect(getFadeOpacity(rendered)).toBe(1)
    rendered.unmount()
  })

  it('still fades with Reduce Motion on', async () => {
    const setting = render(<ReducedMotionConfig mode={ReduceMotion.Always} />)
    const rendered = render(makeElement({ text: 'one' }))
    rendered.rerender(makeElement({ text: 'two' }))
    await passTime(50)
    expect(getText(rendered)).toBe('one')
    expect(getFadeOpacity(rendered)).toBeGreaterThan(0)
    expect(getFadeOpacity(rendered)).toBeLessThan(1)
    await passTime(400)
    expect(getText(rendered)).toBe('two')
    expect(getFadeOpacity(rendered)).toBe(1)
    rendered.unmount()
    setting.unmount()
  })

  it('adds no view around its content', () => {
    const rendered = render(
      <FadeOnChange value="one" shouldFade={() => true}>
        {value => <Text testID="content">{value}</Text>}
      </FadeOnChange>
    )
    expect(rendered.toJSON()).toMatchObject({ props: { testID: 'content' } })
    rendered.unmount()
  })

  it('shows small changes at once', async () => {
    const rendered = render(makeElement({ text: 'one' }))
    rendered.rerender(makeElement({ text: 'two', small: true }))
    expect(getText(rendered)).toBe('two')
    expect(await countFades(rendered, 400)).toBe(0)
    rendered.unmount()
  })

  it('takes the latest content when more changes join a fade', async () => {
    const rendered = render(makeElement({ text: 'one' }))
    rendered.rerender(makeElement({ text: 'two' }))
    await passTime(40)
    rendered.rerender(makeElement({ text: 'three' }))
    expect(getText(rendered)).toBe('one')
    await passTime(400)
    expect(getText(rendered)).toBe('three')
    expect(getFadeOpacity(rendered)).toBe(1)
    rendered.unmount()
  })

  it('keeps the old content while the new content loads', async () => {
    const rendered = render(makeElement({ text: 'one' }))
    rendered.rerender(makeElement({ text: '', loading: true }))
    await passTime(200)
    expect(getText(rendered)).toBe('one')
    expect(getFadeOpacity(rendered)).toBe(1)

    // Content that arrives in time needs no loader:
    rendered.rerender(makeElement({ text: 'two', small: true }))
    expect(getText(rendered)).toBe('two')
    expect(await countFades(rendered, 700)).toBe(0)
    rendered.unmount()
  })

  it('shows the loader if the content takes too long', async () => {
    const rendered = render(makeElement({ text: 'one' }))
    rendered.rerender(makeElement({ text: 'loader', loading: true }))
    expect(await countFades(rendered, 900)).toBe(1)
    expect(getText(rendered)).toBe('loader')
    expect(getFadeOpacity(rendered)).toBe(1)
    rendered.unmount()
  })

  it('stays invisible until the content is ready', async () => {
    const rendered = render(makeElement({ text: 'one' }))
    rendered.rerender(makeElement({ text: 'two' }))
    await passTime(40)
    rendered.rerender(makeElement({ text: 'loader', loading: true }))
    await passTime(300)
    expect(getFadeOpacity(rendered)).toBe(0)
    rendered.rerender(makeElement({ text: 'two' }))
    await passTime(400)
    expect(getText(rendered)).toBe('two')
    expect(getFadeOpacity(rendered)).toBe(1)
    rendered.unmount()
  })

  it('changes at once when animations are off', async () => {
    jest.spyOn(DeviceSettingsActions, 'getDeviceSettings').mockReturnValue({
      ...asDeviceSettings({}),
      disableAnimations: true
    })
    const rendered = render(makeElement({ text: 'one' }))
    rendered.rerender(makeElement({ text: 'two' }))
    expect(getText(rendered)).toBe('two')
    expect(await countFades(rendered, 400)).toBe(0)
    rendered.unmount()
  })
})
