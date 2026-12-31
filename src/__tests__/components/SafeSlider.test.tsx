import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import { ActivityIndicator, StyleSheet } from 'react-native'
import { State } from 'react-native-gesture-handler'
import {
  fireGestureHandler,
  getByGestureTestId
} from 'react-native-gesture-handler/jest-utils'

import * as DeviceSettingsActions from '../../actions/DeviceSettingsActions'
import { SafeSlider } from '../../components/themed/SafeSlider'
import { lstrings } from '../../locales/strings'
import { initialState as initialSettings } from '../../reducers/scenes/SettingsReducer'
import { asDeviceSettings } from '../../types/types'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

const developerState: FakeState = {
  ui: { settings: { ...initialSettings, developerModeOn: true } }
}

const enableButtonMode = (): void => {
  jest.spyOn(DeviceSettingsActions, 'getDeviceSettings').mockReturnValue({
    ...asDeviceSettings({}),
    slidersAsButtons: true
  })
}

describe('SafeSlider', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('renders a slider when the developer option is off', () => {
    const rendered = render(
      <FakeProviders initialState={developerState}>
        <SafeSlider disabled={false} onSlidingComplete={() => {}} />
      </FakeProviders>
    )

    expect(
      rendered.queryByText(lstrings.send_confirmation_slide_to_confirm)
    ).not.toBeNull()
    expect(
      rendered.queryByText(lstrings.send_confirmation_button_confirm)
    ).toBeNull()
    rendered.unmount()
  })

  it('renders a slider when developer mode is off', () => {
    enableButtonMode()

    const rendered = render(
      <FakeProviders>
        <SafeSlider disabled={false} onSlidingComplete={() => {}} />
      </FakeProviders>
    )

    expect(
      rendered.queryByText(lstrings.send_confirmation_slide_to_confirm)
    ).not.toBeNull()
    expect(
      rendered.queryByText(lstrings.send_confirmation_button_confirm)
    ).toBeNull()
    rendered.unmount()
  })

  it('runs the completion handler from the button', async () => {
    enableButtonMode()
    const onSlidingComplete = jest.fn<(reset: () => void) => void>()

    const rendered = render(
      <FakeProviders initialState={developerState}>
        <SafeSlider disabled={false} onSlidingComplete={onSlidingComplete} />
      </FakeProviders>
    )

    expect(
      rendered.queryByText(lstrings.send_confirmation_slide_to_confirm)
    ).toBeNull()
    await act(async () => {
      fireEvent.press(rendered.getByTestId('confirmSliderThumb'))
    })
    expect(onSlidingComplete).toHaveBeenCalledTimes(1)

    // A second press while the action is in flight does nothing:
    await act(async () => {
      fireEvent.press(rendered.getByTestId('confirmSliderThumb'))
    })
    expect(onSlidingComplete).toHaveBeenCalledTimes(1)

    // The reset callback re-arms the button:
    const reset = onSlidingComplete.mock.calls[0][0]
    await act(async () => {
      reset()
    })
    await act(async () => {
      fireEvent.press(rendered.getByTestId('confirmSliderThumb'))
    })
    expect(onSlidingComplete).toHaveBeenCalledTimes(2)
    rendered.unmount()
  })

  it('blocks presses and shows the disabled text when disabled', async () => {
    enableButtonMode()
    const onSlidingComplete = jest.fn<(reset: () => void) => void>()

    const rendered = render(
      <FakeProviders initialState={developerState}>
        <SafeSlider
          disabled
          disabledText="Enter an amount"
          onSlidingComplete={onSlidingComplete}
        />
      </FakeProviders>
    )

    expect(rendered.queryByText('Enter an amount')).not.toBeNull()
    await act(async () => {
      fireEvent.press(rendered.getByTestId('confirmSliderThumb'))
    })
    expect(onSlidingComplete).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('shows the locked text and blocks presses when locked', async () => {
    enableButtonMode()
    const onSlidingComplete = jest.fn<(reset: () => void) => void>()

    const rendered = render(
      <FakeProviders initialState={developerState}>
        <SafeSlider
          disabled={false}
          lockedText="Sent"
          onSlidingComplete={onSlidingComplete}
        />
      </FakeProviders>
    )

    expect(rendered.queryByText('Sent')).not.toBeNull()
    await act(async () => {
      fireEvent.press(rendered.getByTestId('confirmSliderThumb'))
    })
    expect(onSlidingComplete).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('shows the button label in place of a disabled swipe instruction', () => {
    enableButtonMode()

    const rendered = render(
      <FakeProviders initialState={developerState}>
        <SafeSlider
          disabled
          disabledText={lstrings.send_confirmation_slide_to_confirm}
          onSlidingComplete={() => {}}
        />
      </FakeProviders>
    )

    expect(
      rendered.queryByText(lstrings.send_confirmation_button_confirm)
    ).not.toBeNull()
    expect(
      rendered.queryByText(lstrings.send_confirmation_slide_to_confirm)
    ).toBeNull()
    rendered.unmount()
  })

  it('shows the locked text without a spinner when locked after a press', async () => {
    enableButtonMode()
    const onSlidingComplete = jest.fn<(reset: () => void) => void>()
    const renderSlider = (lockedText?: string): React.ReactElement => (
      <FakeProviders initialState={developerState}>
        <SafeSlider
          disabled={false}
          lockedText={lockedText}
          onSlidingComplete={onSlidingComplete}
        />
      </FakeProviders>
    )

    const rendered = render(renderSlider())
    await act(async () => {
      fireEvent.press(rendered.getByTestId('confirmSliderThumb'))
    })
    expect(rendered.UNSAFE_queryByType(ActivityIndicator)).not.toBeNull()

    // Locking after the press replaces the spinner with the locked text:
    rendered.rerender(renderSlider('Sent'))
    expect(rendered.queryByText('Sent')).not.toBeNull()
    expect(rendered.UNSAFE_queryByType(ActivityIndicator)).toBeNull()
    await act(async () => {
      fireEvent.press(rendered.getByTestId('confirmSliderThumb'))
    })
    expect(onSlidingComplete).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  describe('fades', () => {
    /** Slides the thumb all the way to the left. */
    const slide = async (): Promise<void> => {
      await act(async () => {
        fireGestureHandler(getByGestureTestId('confirmSliderGesture'), [
          { state: State.BEGAN, translationX: 0 },
          { state: State.ACTIVE, translationX: -100 },
          { translationX: -1000 },
          { state: State.END, translationX: -1000 }
        ])
      })
      await wait(20)
    }

    const wait = async (ms: number): Promise<void> => {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(ms)
      })
    }

    const thumbColor = (rendered: ReturnType<typeof render>): unknown => {
      const { jestAnimatedStyle, style } =
        rendered.getByTestId('confirmSliderThumb').props
      return StyleSheet.flatten([style, jestAnimatedStyle?.value])
        .backgroundColor
    }

    const renderSlider = (
      disabled: boolean,
      onSlidingComplete: (reset: () => void) => Promise<void> | void = () => {}
    ): React.ReactElement => (
      <FakeProviders>
        <SafeSlider
          disabled={disabled}
          disabledText="View only"
          onSlidingComplete={onSlidingComplete}
        />
      </FakeProviders>
    )

    it('moves its colors between disabled and enabled', async () => {
      const rendered = render(renderSlider(true))
      await wait(400)
      const disabledColor = thumbColor(rendered)
      expect(rendered.queryByText('View only')).not.toBeNull()

      rendered.rerender(renderSlider(false))
      await wait(150)
      const middleColor = thumbColor(rendered)
      await wait(400)
      const enabledColor = thumbColor(rendered)
      expect(new Set([disabledColor, middleColor, enabledColor]).size).toBe(3)
      expect(
        rendered.queryByText(lstrings.send_confirmation_slide_to_confirm)
      ).not.toBeNull()

      rendered.rerender(renderSlider(true))
      await wait(150)
      expect([disabledColor, enabledColor]).not.toContain(thumbColor(rendered))
      await wait(400)
      expect(thumbColor(rendered)).toBe(disabledColor)
      rendered.unmount()
    })

    it('swaps its text and spinner around an action that fails', async () => {
      let fail: (error: Error) => void = () => {}
      const onSlidingComplete = jest.fn(async () => {
        await new Promise<void>((resolve, reject) => {
          fail = reject
        })
      })
      const rendered = render(renderSlider(false, onSlidingComplete))
      await slide()
      expect(onSlidingComplete).toHaveBeenCalledTimes(1)
      const spinner = rendered.UNSAFE_getByType(ActivityIndicator)
      expect(getEntering(spinner)).toBe('FadeIn')
      expect(
        rendered.queryByText(lstrings.send_confirmation_slide_to_confirm)
      ).toBeNull()

      await act(async () => {
        fail(new Error('No network'))
      })
      await wait(600)
      expect(rendered.UNSAFE_queryByType(ActivityIndicator)).toBeNull()
      const label = rendered.getByText(
        lstrings.send_confirmation_slide_to_confirm
      )
      expect(getEntering(label)).toBe('FadeIn')
      rendered.unmount()
    })
  })
})

/** Names the enter animation of the closest view around this one. */
function getEntering(
  view: ReturnType<typeof render>['UNSAFE_root']
): string | undefined {
  let node: typeof view | null = view
  while (node != null && node.props.exiting == null) node = node.parent
  expect(node?.props.exiting.constructor.name).toBe('FadeOut')
  return node?.props.entering?.constructor.name
}
