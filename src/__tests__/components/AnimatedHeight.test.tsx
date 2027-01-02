import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import * as Reanimated from 'react-native-reanimated'

import * as DeviceSettingsActions from '../../actions/DeviceSettingsActions'
import { AnimatedHeight } from '../../components/common/AnimatedHeight'
import { asDeviceSettings } from '../../types/types'

jest.mock('react-native-reanimated', () => {
  const actual = jest.requireActual<typeof Reanimated>(
    'react-native-reanimated'
  )
  return {
    __esModule: true,
    ...actual,
    withTiming: jest.fn(actual.withTiming)
  }
})

type Rendered = ReturnType<typeof render>

const renderHeight = (): Rendered =>
  render(
    <AnimatedHeight>
      <Text>Content</Text>
    </AnimatedHeight>
  )

/** Reports a content height, as the native side does. */
const layOut = (rendered: Rendered, height: number): void => {
  const content = rendered
    .UNSAFE_getAllByType(View)
    .find(view => view.props.onLayout != null)
  if (content == null) throw new Error('Nothing measures the content')
  fireEvent(content, 'layout', { nativeEvent: { layout: { height } } })
}

const getHeight = (rendered: Rendered): number | undefined => {
  const json = rendered.toJSON()
  if (json == null || Array.isArray(json)) throw new Error('Not one view')
  const { jestAnimatedStyle, style } = json.props
  return StyleSheet.flatten([style, jestAnimatedStyle?.value]).height
}

const wait = (ms: number): void => {
  act(() => {
    jest.advanceTimersByTime(ms)
  })
}

describe('AnimatedHeight', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('opens at its content height, then moves to each new height', () => {
    const rendered = renderHeight()
    expect(getHeight(rendered)).toBeUndefined()

    layOut(rendered, 100)
    wait(20)
    expect(getHeight(rendered)).toBe(100)

    // Growing passes through the heights in between:
    layOut(rendered, 200)
    wait(150)
    const middle = getHeight(rendered)
    expect(middle).toBeGreaterThan(100)
    expect(middle).toBeLessThan(200)
    wait(300)
    expect(getHeight(rendered)).toBe(200)

    // So does shrinking:
    layOut(rendered, 50)
    wait(150)
    expect(getHeight(rendered)).toBeGreaterThan(50)
    expect(getHeight(rendered)).toBeLessThan(200)
    wait(300)
    expect(getHeight(rendered)).toBe(50)
    rendered.unmount()
  })

  it('arrives on time while the measured height flickers', () => {
    const rendered = renderHeight()
    layOut(rendered, 100)
    wait(20)
    layOut(rendered, 200)
    for (let time = 0; time < 320; time += 32) {
      wait(32)
      layOut(rendered, time % 64 === 0 ? 199.67 : 200)
    }
    expect(getHeight(rendered)).toBe(200)
    rendered.unmount()
  })

  it('moves to the height it is given, once it is known', () => {
    const makeElement = (height?: number): React.ReactElement => (
      <AnimatedHeight height={height}>
        <Text>Content</Text>
      </AnimatedHeight>
    )
    const rendered = render(makeElement())
    wait(20)
    expect(getHeight(rendered)).toBeUndefined()
    rendered.rerender(makeElement(100))
    wait(20)
    expect(getHeight(rendered)).toBe(100)
    rendered.rerender(makeElement(200))
    wait(150)
    expect(getHeight(rendered)).toBeGreaterThan(100)
    expect(getHeight(rendered)).toBeLessThan(200)
    wait(300)
    expect(getHeight(rendered)).toBe(200)
    rendered.unmount()
  })

  it('passes on what to do under Reduce Motion', () => {
    const withTiming = jest.mocked(Reanimated.withTiming)
    for (const reduceMotion of [undefined, Reanimated.ReduceMotion.Never]) {
      withTiming.mockClear()
      const rendered = render(
        <AnimatedHeight reduceMotion={reduceMotion}>
          <Text>Content</Text>
        </AnimatedHeight>
      )
      layOut(rendered, 100)
      layOut(rendered, 200)
      expect(withTiming).toHaveBeenCalledWith(
        200,
        expect.objectContaining({ duration: 300, reduceMotion })
      )
      rendered.unmount()
    }
  })

  it('changes at once when animations are off', () => {
    jest.spyOn(DeviceSettingsActions, 'getDeviceSettings').mockReturnValue({
      ...asDeviceSettings({}),
      disableAnimations: true
    })
    const rendered = renderHeight()
    layOut(rendered, 100)
    layOut(rendered, 200)
    wait(20)
    expect(getHeight(rendered)).toBe(200)
    rendered.unmount()
  })
})
