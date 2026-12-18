import { describe, expect, it, jest } from '@jest/globals'
import { NavigationContext } from '@react-navigation/native'
import { act, render } from '@testing-library/react-native'
import * as React from 'react'
import { View } from 'react-native'
import { Provider } from 'react-redux'
import { applyMiddleware, legacy_createStore as createStore } from 'redux'
import thunk from 'redux-thunk'

import { useLogEventOnFocus } from '../../hooks/useLogEventOnFocus'
import type { LinkPromo } from '../../types/types'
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
  useLogEventOnFocus('Buy_Quote', 'buyTab')
  return <View testID={props.amount} />
}

describe('useLogEventOnFocus', () => {
  interface PromoState {
    linkPromo: LinkPromo | null
  }
  interface PromoAction {
    type: string
    linkPromo?: LinkPromo | null
  }
  const reducer = (
    state: PromoState = { linkPromo: null },
    action: PromoAction
  ): PromoState =>
    action.linkPromo === undefined ? state : { linkPromo: action.linkPromo }

  const renderProbe = (
    initial: LinkPromo | null = null
  ): {
    setPromo: (linkPromo: LinkPromo | null) => void
    rerender: (amount: string) => void
    focus: () => void
    blur: () => void
  } => {
    const scene = makeSceneNavigation()
    const store = createStore(
      reducer,
      { linkPromo: initial },
      applyMiddleware(thunk)
    )
    const wrap = (amount: string): React.ReactElement => (
      <NavigationContext.Provider value={scene.navigation}>
        <Provider store={store}>
          <Probe amount={amount} />
        </Provider>
      </NavigationContext.Provider>
    )
    const view = render(wrap('0'))
    return {
      setPromo: linkPromo => {
        act(() => {
          store.dispatch({ type: 'SET', linkPromo })
        })
      },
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

  it('logs once more when a promo link lands on the focused scene', () => {
    const logEvent = jest
      .spyOn(tracking, 'logEvent')
      .mockImplementation(() => () => undefined)
    const probe = renderProbe()

    probe.setPromo({ promoId: 'bob', tab: 'buyTab' })
    probe.rerender('1')
    expect(logEvent).toHaveBeenCalledTimes(2)

    // Clearing the promo logs nothing, and a new link for the same campaign
    // is a new entry:
    probe.setPromo(null)
    expect(logEvent).toHaveBeenCalledTimes(2)
    probe.setPromo({ promoId: 'bob', tab: 'buyTab' })
    expect(logEvent).toHaveBeenCalledTimes(3)
    logEvent.mockRestore()
  })

  it('logs once when the scene opens with a promo already set', () => {
    const logEvent = jest
      .spyOn(tracking, 'logEvent')
      .mockImplementation(() => () => undefined)
    renderProbe({ promoId: 'bob', tab: 'buyTab' })

    expect(logEvent).toHaveBeenCalledTimes(1)
    logEvent.mockRestore()
  })

  it('leaves a promo for another tab, or one set while blurred, to focus', () => {
    const logEvent = jest
      .spyOn(tracking, 'logEvent')
      .mockImplementation(() => () => undefined)
    const probe = renderProbe()

    probe.setPromo({ promoId: 'bob', tab: 'sellTab' })
    expect(logEvent).toHaveBeenCalledTimes(1)

    probe.blur()
    probe.setPromo({ promoId: 'bob', tab: 'buyTab' })
    expect(logEvent).toHaveBeenCalledTimes(1)
    probe.focus()
    expect(logEvent).toHaveBeenCalledTimes(2)
    logEvent.mockRestore()
  })
})
