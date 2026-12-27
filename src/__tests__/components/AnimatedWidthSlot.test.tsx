import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { Text } from 'react-native'
import Animated, {
  getAnimatedStyle,
  type SharedValue,
  useSharedValue
} from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { AnimatedWidthSlot } from '../../components/common/AnimatedWidthSlot'
import { EXIT_ANIMATION_DURATION_MS } from '../../components/common/EdgeAnim'

let mockReducedMotion = false
jest.mock('react-native-reanimated', () => ({
  ...jest.requireActual<object>('react-native-reanimated'),
  __esModule: true,
  useReducedMotion: () => mockReducedMotion
}))
const { ReducedMotionManager } = jest.requireActual<{
  ReducedMotionManager: { setEnabled: (enabled: boolean) => void }
}>('react-native-reanimated/lib/module/ReducedMotion')
/** Both what the slot asks for, and what Reanimated follows by itself. */
const setReducedMotion = (enabled: boolean): void => {
  mockReducedMotion = enabled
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
let neighbor: SharedValue<number>

const Row: React.FC<{ visible: boolean; alone?: boolean }> = props => {
  const { alone = false, visible } = props
  neighbor = useSharedValue(1)
  return (
    <AnimatedWidthSlot
      neighborOpacity={alone ? undefined : neighbor}
      visible={visible}
    >
      <Text>child</Text>
    </AnimatedWidthSlot>
  )
}

/** Lays the child out, which Jest does not do. */
const measure = (): void => {
  const child = screen
    .UNSAFE_getAllByType(Animated.View)
    .find(view => view.props.onLayout != null)
  fireEvent(child!, 'layout', { nativeEvent: { layout: { width: WIDTH } } })
}
const show = (visible: boolean, alone?: boolean): void => {
  screen.rerender(<Row visible={visible} alone={alone} />)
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
  opacity: number
  child?: number
}
const frames = (ms: number): Frame[] => {
  const frame = (): Frame => ({
    width: width(),
    opacity: neighbor.value,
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
    for (const { opacity } of [...opening, ...closing]) expect(opacity).toBe(1)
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
      const closing = frames(300)
      expect(closing[1].width).toBe(0)
      for (const { opacity } of [...opening, ...closing])
        expect(opacity).toBe(1)
    }
  )

  describe('under Reduce Motion', () => {
    beforeEach(() => {
      setReducedMotion(true)
    })

    it('opens in one step, and closes in one after the child has faded', () => {
      render(<Row visible={false} alone />)
      show(true, true)
      const opening = frames(300)
      expect(widths(opening)).toEqual([0, WIDTH])
      expect(opening[5].child).toBeGreaterThan(0)
      show(false, true)
      const closing = frames(500)
      expect(widths(closing)).toEqual([WIDTH, 0])
      const step = closing.findIndex(frame => frame.width === 0)
      expect(step * 16).toBeGreaterThanOrEqual(EXIT_ANIMATION_DURATION_MS)
    })

    /** The width changed only while the neighbour was out of sight. */
    const expectUnseenSteps = (all: Frame[]): void => {
      for (let i = 1; i < all.length; ++i) {
        if (all[i].width === all[i - 1].width) continue
        // At most the first moment of its way back:
        expect(all[i].opacity).toBeLessThan(0.01)
      }
    }

    it('steps only while the neighbour is faded out', () => {
      render(<Row visible={false} />)
      for (const [visible, from, to] of [
        [true, 0, WIDTH],
        [false, WIDTH, 0]
      ] as const) {
        show(visible)
        const all = frames(700)
        expect(widths(all)).toEqual([from, to])
        expectUnseenSteps(all)
        expect(all[all.length - 1].opacity).toBe(1)
      }
    })

    it('waits with the child until the neighbour is faded out', () => {
      render(<Row visible={false} />)
      show(true)
      const opening = frames(700)
      const step = opening.findIndex(frame => frame.width === WIDTH)
      const seen = opening.findIndex(frame => (frame.child ?? 0) > 0.01)
      expect(seen).toBeGreaterThanOrEqual(step)
      expect(childOpacity()).toBe(1)
    })

    it.each([false, true])(
      'keeps the child unseen until a late measurement, alone %s',
      alone => {
        render(<Row visible={false} alone={alone} />)
        screen.rerender(<Row visible alone={alone} />)
        // A busy screen can take this long to lay the child out:
        for (const { child, width } of frames(400)) {
          expect(width).toBe(0)
          expect(child).toBe(0)
        }
        measure()
        const opening = frames(700)
        const step = opening.findIndex(frame => frame.width === WIDTH)
        expect(opening[step].child).toBeLessThan(0.2)
        expect(childOpacity()).toBe(1)
      }
    )

    it.each([48, 160, 240, 400])('is turned back after %d ms', ms => {
      render(<Row visible={false} />)
      const all: Frame[] = []
      for (const visible of [true, false, true, false]) {
        show(visible)
        all.push(...frames(ms))
      }
      all.push(...frames(700))
      expectUnseenSteps(all)
      for (let i = 1; i < all.length; ++i) {
        // From the present value, never a jump:
        expect(Math.abs(all[i].opacity - all[i - 1].opacity)).toBeLessThan(0.2)
      }
      expect(all[all.length - 1]).toEqual({ width: 0, opacity: 1 })
    })
  })
})
