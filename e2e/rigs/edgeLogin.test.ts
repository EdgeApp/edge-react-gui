import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID } from '../core/appName'
import type { EdgeE2eContext } from '../core/context'
import type { HierarchyNode } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { makeFakeClock } from '../test/fakeClock'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import {
  DENY,
  denyEdgeLogin,
  EDGE_LOGIN_SUCCESS,
  EDGE_LOGIN_WARNING,
  GRANT_POLL_MS,
  GRANT_READY_MS,
  grantEdgeLogin
} from './edgeLogin'
import { SCROLLS_TO_END } from './navigation'

const contextOf = (device: FakeDevice): EdgeE2eContext =>
  ({
    device: () => device,
    platform: () => 'android',
    app: () => DEVELOP_APP_ID
  } as unknown as EdgeE2eContext)

/**
 * The Edge Login scene, whose grant button reads each of `labels` in turn,
 * then the last, at each look at the hierarchy.
 */
function edgeLoginScene(labels: string[]): FakeDevice {
  const device = makeFakeDevice({
    // What the taps and asserts find; the hierarchy below is the scene's:
    screen: [
      EDGE_LOGIN_WARNING,
      '^Grant Full Access$',
      EDGE_LOGIN_SUCCESS,
      '^OK$'
    ]
  })
  let look = 0
  device.hierarchy = async () => {
    device.log.push({ command: 'hierarchy' })
    const label = labels[Math.min(look++, labels.length - 1)]
    const tree: HierarchyNode = {
      children: [EDGE_LOGIN_WARNING, label, DENY].map(text => ({ text }))
    }
    return tree
  }
  return device
}

describe('grantEdgeLogin', () => {
  it('scrolls to the end, waits out the countdown, grants and answers OK', async () => {
    const device = edgeLoginScene([
      'Grant Full Access (5)',
      'Grant Full Access (1)',
      'Grant Full Access'
    ])
    const { clock, sleeps } = makeFakeClock()
    await grantEdgeLogin(contextOf(device), 'phone', clock)
    const steps = device.steps()
    expect(steps).toEqual([
      `assertVisible ${EDGE_LOGIN_WARNING}`,
      ...Array(SCROLLS_TO_END).fill('scroll DOWN'),
      'waitForAnimationToEnd',
      'hierarchy',
      'hierarchy',
      'hierarchy',
      'tapOn ^Grant Full Access$',
      `assertVisible ${EDGE_LOGIN_SUCCESS}`,
      'tapOn ^OK$',
      'waitForAnimationToEnd'
    ])
    expect(sleeps).toEqual([GRANT_POLL_MS, GRANT_POLL_MS])
    expect(device.log[device.log.length - 2].params).toMatchObject({
      below: { text: EDGE_LOGIN_SUCCESS }
    })
  })

  it('finds the button in a label that joins several texts', async () => {
    const device = edgeLoginScene(['Grant Full Access, Deny'])
    const { clock, sleeps } = makeFakeClock()
    await grantEdgeLogin(contextOf(device), 'phone', clock)
    expect(sleeps).toEqual([])
    expect(device.steps()).toContain('tapOn ^Grant Full Access$')
  })

  it('fails at its deadline naming the countdown, without tapping it', async () => {
    const device = edgeLoginScene([
      'Grant Full Access (5)',
      'Grant Full Access (3)'
    ])
    const { clock, sleeps } = makeFakeClock()
    const error = await grantEdgeLogin(contextOf(device), 'phone', clock).catch(
      (error: unknown) => error
    )
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect((error as Error).message).toBe(
      'the Edge Login scene shows no "Grant Full Access" button within 15 s: it last showed "Grant Full Access (3)"'
    )
    expect(sleeps).toHaveLength(GRANT_READY_MS / GRANT_POLL_MS)
    expect(device.steps().filter(step => step.startsWith('tapOn'))).toEqual([])
  })

  it('fails naming the screen when no grant button shows', async () => {
    const device = makeFakeDevice({ screen: [EDGE_LOGIN_WARNING, 'Assets'] })
    const { clock } = makeFakeClock()
    await expect(
      grantEdgeLogin(contextOf(device), 'phone', clock)
    ).rejects.toThrow(
      'it last showed no grant button, showing: Warning! | Assets'
    )
  })
})

describe('denyEdgeLogin', () => {
  it('taps Deny', async () => {
    const device = makeFakeDevice({ screen: [EDGE_LOGIN_WARNING, DENY] })
    await denyEdgeLogin(contextOf(device), 'phone')
    expect(device.steps()).toEqual([`tapOn ${DENY}`, 'waitForAnimationToEnd'])
  })
})
