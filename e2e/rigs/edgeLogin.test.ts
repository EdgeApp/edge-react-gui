import { describe, expect, it } from '@jest/globals'

import type { HierarchyNode } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { inTurn, makeFakeClock } from '../test/fakeClock'
import {
  commandFailure,
  type FakeDevice,
  makeFakeDevice,
  stepResult
} from '../test/fakeDevice'
import {
  DENY,
  denyEdgeLogin,
  EDGE_LOGIN_SUCCESS,
  EDGE_LOGIN_WARNING,
  GRANT_FULL_ACCESS,
  GRANT_PATTERN,
  GRANT_POLL_MS,
  GRANT_READY_MS,
  grantEdgeLogin
} from './edgeLogin'
import { SCROLLS_TO_END } from './navigation'

/**
 * The Edge Login scene, whose grant button reads each of `labels` in turn,
 * then the last, at each look at the hierarchy. A tap on the grant button
 * matches its pattern against part of the label shown last, as a phone does.
 */
function edgeLoginScene(labels: string[]): FakeDevice {
  const device = makeFakeDevice({
    // What the other taps and the asserts find:
    screen: [EDGE_LOGIN_WARNING, EDGE_LOGIN_SUCCESS, '^OK$']
  })
  const next = inTurn(labels)
  let shown = ''
  device.hierarchy = async () => {
    device.log.push({ command: 'hierarchy' })
    shown = next()
    const tree: HierarchyNode = {
      children: [EDGE_LOGIN_WARNING, shown, DENY].map(text => ({ text }))
    }
    return tree
  }
  const tapOn = device.tapOn
  device.tapOn = async (params, opts) => {
    if (typeof params !== 'object' || params.text !== GRANT_PATTERN)
      return await tapOn(params, opts)
    device.log.push({ command: 'tapOn', params })
    if (!new RegExp(GRANT_PATTERN).test(shown))
      throw commandFailure(`${GRANT_PATTERN} is not visible`)
    return stepResult('tapOn')
  }
  return device
}

describe('GRANT_PATTERN', () => {
  it('matches the button alone or joined, never its countdown', () => {
    const grant = new RegExp(GRANT_PATTERN)
    expect(grant.test(GRANT_FULL_ACCESS)).toBe(true)
    expect(grant.test(`${GRANT_FULL_ACCESS}, ${DENY}`)).toBe(true)
    expect(grant.test(`${EDGE_LOGIN_WARNING}, ${GRANT_FULL_ACCESS}`)).toBe(true)
    expect(grant.test(`${GRANT_FULL_ACCESS} (3)`)).toBe(false)
    expect(grant.test(`${GRANT_FULL_ACCESS} (3), ${DENY}`)).toBe(false)
  })
})

describe('grantEdgeLogin', () => {
  it('scrolls to the end, waits out the countdown, grants and answers OK', async () => {
    const device = edgeLoginScene([
      'Grant Full Access (5)',
      'Grant Full Access (1)',
      'Grant Full Access'
    ])
    const { clock, sleeps } = makeFakeClock()
    await grantEdgeLogin(makeDeviceContext(device), 'phone', clock)
    const steps = device.steps()
    expect(steps).toEqual([
      `assertVisible ${EDGE_LOGIN_WARNING}`,
      ...Array(SCROLLS_TO_END).fill('scroll DOWN'),
      'waitForAnimationToEnd',
      'hierarchy',
      'hierarchy',
      'hierarchy',
      `tapOn ${GRANT_PATTERN}`,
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
    await grantEdgeLogin(makeDeviceContext(device), 'phone', clock)
    expect(sleeps).toEqual([])
    expect(device.steps()).toContain(`tapOn ${GRANT_PATTERN}`)
  })

  it('fails at its deadline naming the countdown, without tapping it', async () => {
    const device = edgeLoginScene([
      'Grant Full Access (5)',
      'Grant Full Access (3)'
    ])
    const { clock, sleeps } = makeFakeClock()
    const error = await grantEdgeLogin(
      makeDeviceContext(device),
      'phone',
      clock
    ).catch((error: unknown) => error)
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
      grantEdgeLogin(makeDeviceContext(device), 'phone', clock)
    ).rejects.toThrow(
      'it last showed no grant button, showing: Warning! | Assets'
    )
  })
})

describe('denyEdgeLogin', () => {
  it('taps Deny', async () => {
    const device = makeFakeDevice({ screen: [EDGE_LOGIN_WARNING, DENY] })
    await denyEdgeLogin(makeDeviceContext(device), 'phone')
    expect(device.steps()).toEqual([`tapOn ${DENY}`, 'waitForAnimationToEnd'])
  })
})
