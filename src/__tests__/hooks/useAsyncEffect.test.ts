import { describe, expect, it } from '@jest/globals'
import { act, renderHook } from '@testing-library/react-native'
import * as React from 'react'

import { useAsyncEffect } from '../../hooks/useAsyncEffect'

describe('useAsyncEffect', () => {
  it('runs once when the deps change again before the run starts', async () => {
    const seen: number[] = []
    const { rerender } = renderHook(
      ({ value }: { value: number }) => {
        useAsyncEffect(
          async () => {
            seen.push(value)
          },
          [value],
          'test'
        )
      },
      { initialProps: { value: 1 } }
    )
    // The first run has not started yet, so it already sees the new value:
    rerender({ value: 2 })
    await act(async () => {})
    expect(seen).toEqual([2])
  })

  it('runs again when the deps change during a run', async () => {
    const seen: number[] = []
    let release = (): void => {}
    const { rerender } = renderHook(
      ({ value }: { value: number }) => {
        useAsyncEffect(
          async () => {
            seen.push(value)
            await new Promise<void>(resolve => {
              release = resolve
            })
          },
          [value],
          'test'
        )
      },
      { initialProps: { value: 1 } }
    )
    await act(async () => {})
    rerender({ value: 2 })
    await act(async () => {})
    expect(seen).toEqual([1])

    await act(async () => {
      release()
    })
    expect(seen).toEqual([1, 2])
  })

  it('starts no waiting run after the component closes', async () => {
    const seen: number[] = []
    let release = (): void => {}
    const { rerender, unmount } = renderHook(
      ({ value }: { value: number }) => {
        useAsyncEffect(
          async () => {
            seen.push(value)
            await new Promise<void>(resolve => {
              release = resolve
            })
          },
          [value],
          'test'
        )
      },
      { initialProps: { value: 1 } }
    )
    await act(async () => {})
    rerender({ value: 2 })
    unmount()
    await act(async () => {
      release()
    })
    expect(seen).toEqual([1])
  })

  it('keeps running after the effects mount again', async () => {
    const seen: number[] = []
    // Strict mode unmounts and mounts the effects of a component that stays:
    const { rerender } = renderHook(
      ({ value }: { value: number }) => {
        useAsyncEffect(
          async () => {
            seen.push(value)
          },
          [value],
          'test'
        )
      },
      { initialProps: { value: 1 }, wrapper: React.StrictMode }
    )
    await act(async () => {})
    rerender({ value: 2 })
    await act(async () => {})
    expect(seen[seen.length - 1]).toBe(2)
  })
})
