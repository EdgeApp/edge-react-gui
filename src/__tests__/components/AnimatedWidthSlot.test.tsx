import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { Text } from 'react-native'
import Animated, { getAnimatedStyle } from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { AnimatedWidthSlot } from '../../components/common/AnimatedWidthSlot'

const { ReducedMotionManager } = jest.requireActual<{
  ReducedMotionManager: { setEnabled: (enabled: boolean) => void }
}>('react-native-reanimated/lib/module/ReducedMotion')
/** The system's Reduce Motion, as Reanimated follows it. */
const setReducedMotion = (enabled: boolean): void => {
  ReducedMotionManager.setEnabled(enabled)
}

jest.mock('../../actions/DeviceSettingsActions', () => ({
  getDeviceSettings: jest.fn()
}))
const disableAnimations = (disableAnimations: boolean): void => {
  const settings: Partial<ReturnType<typeof getDeviceSettings>> = {
    disableAnimations
  }
  jest
    .mocked(getDeviceSettings)
    .mockReturnValue(settings as ReturnType<typeof getDeviceSettings>)
}

const WIDTH = 60

const Row: React.FC<{ visible: boolean }> = props => (
  <AnimatedWidthSlot visible={props.visible}>
    <Text>child</Text>
  </AnimatedWidthSlot>
)

/** Lays the child out, which Jest does not do. */
const measure = (): void => {
  const child = screen
    .UNSAFE_getAllByType(Animated.View)
    .find(view => view.props.onLayout != null)
  fireEvent(child!, 'layout', { nativeEvent: { layout: { width: WIDTH } } })
}
const show = (visible: boolean): void => {
  screen.rerender(<Row visible={visible} />)
  if (visible) measure()
}
const width = (): unknown =>
  getAnimatedStyle(screen.toJSON() as any).width ?? 'auto'
/** The opacity of the child, which fades in by itself. */
const childOpacity = (): number | undefined =>
  screen.queryByText('child') == null
    ? undefined
    : (getAnimatedStyle(
        screen.root.findAll(
          node => node.props.jestAnimatedStyle?.value.opacity != null
        )[0] as any
      ).opacity as number)

interface Frame {
  width: unknown
  child?: number
}
const frames = (ms: number): Frame[] => {
  const frame = (): Frame => ({
    width: width(),
    child: childOpacity()
  })
  const out = [frame()]
  for (let i = 0; i < ms; i += 16) {
    act(() => {
      jest.advanceTimersByTime(16)
    })
    out.push(frame())
  }
  return out
}
const widths = (frames: Frame[]): unknown[] => [
  ...new Set(frames.map(frame => frame.width))
]

beforeEach(() => {
  setReducedMotion(false)
  disableAnimations(false)
})

describe('AnimatedWidthSlot', () => {
  it("opens to its child's width and closes to 0, frame by frame", () => {
    render(<Row visible={false} />)
    expect(width()).toBe(0)
    expect(screen.queryByText('child')).toBeNull()

    show(true)
    const opening = frames(500)
    expect(opening[0].width).toBe(0)
    expect(widths(opening).length).toBeGreaterThan(10)
    expect(widths(opening)).toEqual(
      widths(opening).sort((a, b) => Number(a) - Number(b))
    )
    expect(width()).toBe(WIDTH)
    // The child never shows before its fade:
    const fade = opening.map(frame => frame.child ?? NaN)
    expect(fade[0]).toBe(0)
    expect(fade).toEqual([...fade].sort((a, b) => a - b))
    expect(new Set(fade).size).toBeGreaterThan(10)
    expect(childOpacity()).toBe(1)

    show(false)
    expect(screen.queryByText('child')).toBeNull()
    const closing = frames(500)
    expect(closing[0].width).toBe(WIDTH)
    expect(widths(closing).length).toBeGreaterThan(5)
    expect(width()).toBe(0)
    // Shorter on the way back:
    const moving = (all: Frame[], end: number): number =>
      all.findIndex(frame => frame.width === end)
    expect(moving(closing, 0)).toBeLessThan(moving(opening, WIDTH))
  })

  it('is open from the first frame when it mounts that way', () => {
    render(<Row visible />)
    expect(width()).toBe('auto')
    expect(childOpacity()).toBe(1)
    measure()
    expect(widths(frames(100)).slice(-1)).toEqual([WIDTH])

    show(false)
    expect(widths(frames(500)).length).toBeGreaterThan(5)
    expect(width()).toBe(0)
  })

  it('turns back midway from where it is', () => {
    render(<Row visible={false} />)
    show(true)
    frames(96)
    const before = Number(width())
    expect(before).toBeGreaterThan(0)
    expect(before).toBeLessThan(WIDTH)
    show(false)
    for (const frame of frames(500))
      expect(Number(frame.width)).toBeLessThanOrEqual(before + 5)
    expect(width()).toBe(0)
  })

  it.each([false, true])(
    'sets its width at once with animations disabled, Reduce Motion %s',
    reducedMotion => {
      setReducedMotion(reducedMotion)
      disableAnimations(true)
      render(<Row visible={false} />)
      show(true)
      const opening = frames(300)
      expect(opening[1].width).toBe(WIDTH)
      for (const { child } of opening) expect(child).toBe(1)
      show(false)
      expect(frames(300)[1].width).toBe(0)
    }
  )

  it('moves the same under Reduce Motion', () => {
    const film = (reducedMotion: boolean): Frame[] => {
      setReducedMotion(reducedMotion)
      render(<Row visible={false} />)
      const all: Frame[] = []
      // To the end both ways, then turned back midway:
      for (const [visible, ms] of [
        [true, 500],
        [false, 500],
        [true, 96],
        [false, 48],
        [true, 500]
      ] as const) {
        show(visible)
        all.push(...frames(ms))
      }
      screen.unmount()
      return all
    }
    const reduced = film(true)
    expect(widths(reduced).length).toBeGreaterThan(20)
    expect(new Set(reduced.map(frame => frame.child)).size).toBeGreaterThan(10)
    expect(reduced).toEqual(film(false))
  })
})
