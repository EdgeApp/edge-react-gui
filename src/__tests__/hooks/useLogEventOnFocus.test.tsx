import { describe, expect, it, jest } from '@jest/globals'
import { NavigationContext } from '@react-navigation/native'
import { act, render } from '@testing-library/react-native'
import * as React from 'react'
import { View } from 'react-native'
import { Provider } from 'react-redux'
import { applyMiddleware, legacy_createStore as createStore } from 'redux'
import thunk from 'redux-thunk'

import { useLogEventOnFocus } from '../../hooks/useLogEventOnFocus'
import * as tracking from '../../util/tracking'

type NavigationEvent = 'focus' | 'blur'

/**
 * A scene navigation that starts focused. `focus` and `blur` deliver the
 * events react-navigation sends when the user leaves and comes back.
 */
const makeSceneNavigation = (): {
  navigation: React.ContextType<typeof NavigationContext>
  focus: () => void
  blur: () => void
} => {
  let isFocused = true
  const listeners: Record<NavigationEvent, Array<() => void>> = {
    focus: [],
    blur: []
  }
  const emit = (event: NavigationEvent): void => {
    isFocused = event === 'focus'
    for (const listener of listeners[event]) listener()
  }
  const navigation = {
    addListener: (event: NavigationEvent, callback: () => void) => {
      listeners[event].push(callback)
      return () => {
        listeners[event] = listeners[event].filter(item => item !== callback)
      }
    },
    isFocused: () => isFocused
  }
  return {
    navigation: navigation as unknown as React.ContextType<
      typeof NavigationContext
    >,
    focus: () => {
      emit('focus')
    },
    blur: () => {
      emit('blur')
    }
  }
}

interface ProbeProps {
  amount: string
}

const Probe: React.FC<ProbeProps> = props => {
  useLogEventOnFocus('Buy_Quote')
  return <View testID={props.amount} />
}

describe('useLogEventOnFocus', () => {
  const store = createStore(() => ({}), applyMiddleware(thunk))

  const renderProbe = (): {
    rerender: (amount: string) => void
    focus: () => void
    blur: () => void
  } => {
    const scene = makeSceneNavigation()
    const wrap = (amount: string): React.ReactElement => (
      <NavigationContext.Provider value={scene.navigation}>
        <Provider store={store}>
          <Probe amount={amount} />
        </Provider>
      </NavigationContext.Provider>
    )
    const view = render(wrap('0'))
    return {
      rerender: amount => {
        view.rerender(wrap(amount))
      },
      focus: () => {
        act(scene.focus)
      },
      blur: () => {
        act(scene.blur)
      }
    }
  }

  it('logs once while the scene re-renders in focus', () => {
    const logEvent = jest
      .spyOn(tracking, 'logEvent')
      .mockImplementation(() => () => undefined)
    const probe = renderProbe()

    probe.rerender('1')
    probe.rerender('12')
    probe.rerender('125')

    expect(logEvent).toHaveBeenCalledTimes(1)
    expect(logEvent).toHaveBeenCalledWith('Buy_Quote')
    logEvent.mockRestore()
  })

  it('logs again each time the scene regains focus', () => {
    const logEvent = jest
      .spyOn(tracking, 'logEvent')
      .mockImplementation(() => () => undefined)
    const probe = renderProbe()

    probe.blur()
    probe.rerender('1')
    probe.focus()

    expect(logEvent).toHaveBeenCalledTimes(2)
    logEvent.mockRestore()
  })
})
