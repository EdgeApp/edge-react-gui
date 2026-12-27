import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { Text } from 'react-native'
import BootSplash from 'react-native-bootsplash'

import { componentTitleOf } from '../../../e2e/core/componentLink'
import { lstrings } from '../../locales/strings'
import { ComponentTestScreen } from '../../testing/ComponentTestScreen'
import {
  type ComponentFixtureName,
  componentFixtures
} from '../../testing/fixtures'
import { flushMicrotasks } from '../../util/fake/fakeE2eStack'

jest.mock('react-native-bootsplash', () => ({
  __esModule: true,
  default: { hide: jest.fn(async () => {}) }
}))

// The shared mock has no boundary. This does what the app needs of Sentry's:
jest.mock('@sentry/react-native', () => {
  const { Component } = jest.requireActual<typeof React>('react')
  return {
    ErrorBoundary: class extends Component<any, { failed: boolean }> {
      state = { failed: false }
      static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true }
      }

      render(): any {
        return this.state.failed ? this.props.fallback : this.props.children
      }
    }
  }
})

const hide = jest.mocked(BootSplash.hide)
const fixtures: Record<string, React.ComponentType> = componentFixtures

beforeEach(() => {
  hide.mockClear()
})
afterEach(() => {
  delete fixtures.late
})

describe('ComponentTestScreen', () => {
  it.each(Object.keys(componentFixtures) as ComponentFixtureName[])(
    'renders the %s fixture under the title the rig waits for',
    async name => {
      render(<ComponentTestScreen name={name} />)
      await act(flushMicrotasks)
      expect(screen.getByText(componentTitleOf(name))).toBeTruthy()
      expect(hide.mock.calls).toEqual([[{ fade: true }]])
    },
    90000
  )

  it('hides the splash over the crash screen when a fixture crashes', async () => {
    fixtures.late = () => {
      throw new Error('broken fixture')
    }
    render(<ComponentTestScreen name={'late' as ComponentFixtureName} />)
    await act(flushMicrotasks)
    expect(screen.getByText(lstrings.error_boundary_title)).toBeTruthy()
    expect(hide.mock.calls).toEqual([[{ fade: true }]])
  })

  it('hides the splash only once a fixture that loads late has mounted', async () => {
    let load = (): void => {}
    const loaded = new Promise<void>(resolve => {
      load = resolve
    })
    const events: string[] = []
    const Late: React.FC = () => {
      React.useEffect(() => {
        events.push('mounted')
      }, [])
      return <Text>late fixture</Text>
    }
    hide.mockImplementationOnce(async () => {
      events.push('hidden')
      throw new Error('already hidden')
    })
    fixtures.late = React.lazy(async () => {
      await loaded
      return { default: Late }
    })

    render(<ComponentTestScreen name={'late' as ComponentFixtureName} />)
    await act(flushMicrotasks)
    expect(screen.queryByText('late fixture')).toBeNull()
    expect(events).toEqual([])

    load()
    await act(flushMicrotasks)
    expect(screen.getByText('late fixture')).toBeTruthy()
    expect(events).toEqual(['mounted', 'hidden'])
  })
})
