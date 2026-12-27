import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, render, screen } from '@testing-library/react-native'
import * as React from 'react'
import { Linking, Text } from 'react-native'

import {
  ComponentTestGate,
  LAUNCH_LINK_TIMEOUT_MS
} from '../../testing/ComponentTestGate'
import { flushMicrotasks, withE2eStacks } from '../../util/fake/fakeE2eStack'

jest.mock('../../testing/ComponentTestScreen', () => {
  const { Text } = jest.requireActual<{ Text: React.ComponentType<any> }>(
    'react-native'
  )
  return {
    ComponentTestScreen: (props: { name: string }) => (
      <Text>{`fixture ${props.name}`}</Text>
    )
  }
})

const getInitialURL = jest.spyOn(Linking, 'getInitialURL')
const mounted = jest.fn()

const NormalApp: React.FC = () => {
  React.useEffect(() => {
    mounted()
  }, [])
  return <Text>normal app</Text>
}

beforeEach(() => {
  mounted.mockClear()
  getInitialURL.mockReset()
})

describe('ComponentTestGate', () => {
  it('without the flag, shows the normal app at once and reads no link', async () => {
    await withE2eStacks(false, () => {
      render(<ComponentTestGate NormalApp={NormalApp} />)
      expect(screen.getByText('normal app')).toBeTruthy()
      expect(getInitialURL).not.toHaveBeenCalled()
    })
  })

  it('with a component link, shows its fixture and never mounts the normal app', async () => {
    getInitialURL.mockResolvedValue('edge://e2e/component?name=text-inputs')
    await withE2eStacks(true, async () => {
      render(<ComponentTestGate NormalApp={NormalApp} />)
      expect(screen.queryByText(/normal|fixture/)).toBeNull()
      await act(flushMicrotasks)
      expect(screen.getByText('fixture text-inputs')).toBeTruthy()
      expect(getInitialURL).toHaveBeenCalledTimes(1)
      expect(mounted).not.toHaveBeenCalled()
    })
  })

  it.each<[string, () => Promise<string | null>, string[]]>([
    ['no link', async () => null, []],
    ['a stack link', async () => 'edge://e2e/stack?name=p07', []],
    [
      'an unknown name',
      async () => 'edge://e2e/component?name=nothing',
      ['SyntaxError: Invalid test component name']
    ],
    [
      'a rejected read',
      async () => {
        throw new Error('no url')
      },
      ['Error: no url']
    ]
  ])('with %s, shows the normal app', async (_title, read, warnings) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    getInitialURL.mockImplementation(read)
    await withE2eStacks(true, async () => {
      render(<ComponentTestGate NormalApp={NormalApp} />)
      await act(flushMicrotasks)
      expect(screen.getByText('normal app')).toBeTruthy()
      expect(mounted).toHaveBeenCalledTimes(1)
    })
    expect(warn.mock.calls).toEqual(
      warnings.map(text => ['ComponentTestGate: launch link not used', text])
    )
    warn.mockRestore()
  })

  it('shows the normal app when the read never answers', async () => {
    getInitialURL.mockImplementation(async () => await new Promise(() => {}))
    await withE2eStacks(true, async () => {
      render(<ComponentTestGate NormalApp={NormalApp} />)
      await act(async () => {
        await jest.advanceTimersByTimeAsync(LAUNCH_LINK_TIMEOUT_MS - 1)
      })
      expect(mounted).not.toHaveBeenCalled()
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1)
      })
      expect(screen.getByText('normal app')).toBeTruthy()
    })
  })

  it('changes nothing once it is gone', async () => {
    getInitialURL.mockResolvedValue(null)
    await withE2eStacks(true, async () => {
      render(<ComponentTestGate NormalApp={NormalApp} />)
      screen.unmount()
      await act(flushMicrotasks)
      expect(mounted).not.toHaveBeenCalled()
    })
  })
})
