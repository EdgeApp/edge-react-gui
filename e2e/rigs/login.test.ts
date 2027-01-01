import { describe, expect, it } from '@jest/globals'

import type { EdgeE2eContext } from '../core/context'
import { CheckpointFailure } from '../core/result'
import { inTurn, makeFakeClock } from '../test/fakeClock'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import { onFakeClock, runOnEdge } from '../test/scenarioOnEdge'
import { launchCleared } from './launch'
import {
  APPROVE_LOGIN_SCROLL_MS,
  APPROVE_LOGIN_TEXT,
  ENTER_2FA_TEXT,
  enterBackupCode,
  expectUsername,
  LOCK_ID_POLL_MS,
  LOGIN_ACCEPTED_MS,
  NEW_LOCK_ID_MS,
  openPasswordSignIn,
  readLockId,
  typeSignIn,
  USERNAME_INPUT,
  waitForLoginAccepted,
  waitForNewLockId
} from './login'
import { tapFirm } from './tap'

const CODE_FIELD = 'otpCodeFormField.textInput'

const contextOf = (device: FakeDevice): EdgeE2eContext =>
  ({ device: () => device } as unknown as EdgeE2eContext)

/**
 * Checks a step fails as the product does. By class too, which `toThrow`
 * does not compare: any other error is the harness's failure.
 */
async function expectFailure(
  step: Promise<unknown>,
  message: string
): Promise<void> {
  const error = await step.catch((error: unknown) => error)
  expect(error).toBeInstanceOf(CheckpointFailure)
  expect((error as Error).message).toBe(message)
}

describe('readLockId', () => {
  // A phone finds the bare text inside a longer one; the fake matches whole
  // texts, so its screen lists the bare one too.
  const SUPPORT = 'Contact Support'

  it('scrolls to the foot by the button above the Lock ID, then reads it', async () => {
    const device = makeFakeDevice({ screen: [SUPPORT, 'Lock ID: 1a2b4c5e'] })
    expect(await readLockId(contextOf(device), 'phone')).toBe('1a2b4c5e')
    expect(device.steps()).toEqual([
      'scroll DOWN',
      `scrollUntilVisible ${SUPPORT}`,
      'scroll DOWN',
      'scroll DOWN',
      'waitForAnimationToEnd',
      'hierarchy'
    ])
    expect(device.log[1].params).toMatchObject({
      direction: 'DOWN',
      timeout: APPROVE_LOGIN_SCROLL_MS
    })
  })

  it('reads one the navigation bar covers, which no scroll or assert finds', async () => {
    const device = makeFakeDevice({
      screen: [SUPPORT],
      elements: [{ text: 'Lock ID: 1a2b4c5e' }]
    })
    await expect(
      device.assertVisible({ text: 'Lock ID: 1a2b4c5e' })
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
    expect(await readLockId(contextOf(device))).toBe('1a2b4c5e')
  })

  it('reads one inside a label that joins several texts', async () => {
    const device = makeFakeDevice({
      screen: [SUPPORT, 'Stuck? Contact Support, Lock ID: 00ff00ff, Back']
    })
    expect(await readLockId(contextOf(device))).toBe('00ff00ff')
  })

  it('fails on one that is not 8 hex digits', async () => {
    for (const malformed of ['1a2b', '1a2b4c5e6f', 'GitMXn8=']) {
      const device = makeFakeDevice({
        screen: [SUPPORT, `Lock ID: ${malformed}`]
      })
      await expectFailure(
        readLockId(contextOf(device)),
        `Approve Login shows no Lock ID of 8 hex digits, showing: ${SUPPORT} | Lock ID: ${malformed}`
      )
    }
  })
})

describe('waitForNewLockId', () => {
  const OLD = 'Lock ID: 1a2b4c5e'
  const NEW = 'Lock ID: 00ff00ff'

  /** A phone whose hierarchy shows each list of texts in turn, then the last. */
  function phoneShowing(...looks: string[][]): FakeDevice {
    const device = makeFakeDevice()
    const next = inTurn(looks)
    device.hierarchy = async () => ({
      children: next().map(text => ({ text }))
    })
    return device
  }

  it('waits until the rejected one has gone and another shows', async () => {
    // Still there, gone with none in its place, then both at once:
    const device = phoneShowing([OLD], ['Approve Login'], [OLD, NEW], [NEW])
    const { clock, sleeps } = makeFakeClock()
    expect(
      await waitForNewLockId(contextOf(device), '1a2b4c5e', 'phone', clock)
    ).toBe('00ff00ff')
    expect(sleeps).toEqual([LOCK_ID_POLL_MS, LOCK_ID_POLL_MS, LOCK_ID_POLL_MS])
  })

  it('fails at its deadline while the rejected one still shows', async () => {
    const { clock, sleeps } = makeFakeClock()
    await expectFailure(
      waitForNewLockId(
        contextOf(phoneShowing([OLD])),
        '1a2b4c5e',
        'phone',
        clock
      ),
      'Approve Login shows no new Lock ID within 30 s of the rejection of 1a2b4c5e: it last showed 1a2b4c5e'
    )
    expect(sleeps).toHaveLength(NEW_LOCK_ID_MS / LOCK_ID_POLL_MS)
  })

  it('does not take a screen with no Lock ID for a new one, and says what it shows', async () => {
    const { clock } = makeFakeClock()
    await expectFailure(
      waitForNewLockId(
        contextOf(phoneShowing(['Approve Login'], ['Assets', 'Buy', 'Sell'])),
        '1a2b4c5e',
        'phone',
        clock
      ),
      'Approve Login shows no new Lock ID within 30 s of the rejection of 1a2b4c5e: it last showed none, showing: Assets | Buy | Sell'
    )
  })
})

describe('enterBackupCode', () => {
  it('scrolls up, types the code into its input only and submits it', async () => {
    const device = makeFakeDevice({
      screen: [ENTER_2FA_TEXT],
      elements: [{ id: CODE_FIELD }]
    })
    await enterBackupCode(contextOf(device), 'NOT-A-REAL-CODE', 'phone')
    expect(device.steps()).toEqual([
      `scrollUntilVisible ${ENTER_2FA_TEXT}`,
      'waitForAnimationToEnd',
      `tapOn ${CODE_FIELD}`,
      'inputText NOT-A-REAL-CODE',
      'pressKey Enter'
    ])
    expect(device.log[0].params).toMatchObject({
      direction: 'UP',
      timeout: APPROVE_LOGIN_SCROLL_MS
    })
    expect(device.inputs).toEqual([
      { field: CODE_FIELD, text: 'NOT-A-REAL-CODE' }
    ])
  })

  it('types nothing when the screen has no code field', async () => {
    const device = makeFakeDevice({ screen: [ENTER_2FA_TEXT] })
    await expect(
      enterBackupCode(contextOf(device), 'NOT-A-REAL-CODE')
    ).rejects.toMatchObject({ code: 'COMMAND_FAILED' })
    expect(device.inputs).toEqual([])
  })
})

describe('waitForLoginAccepted', () => {
  it('returns once Approve Login has left', async () => {
    const device = makeFakeDevice({ screen: ['Assets'] })
    await waitForLoginAccepted(contextOf(device), 'phone')
    expect(device.log).toEqual([
      {
        command: 'assertNotVisible',
        params: { text: APPROVE_LOGIN_TEXT, timeout: LOGIN_ACCEPTED_MS }
      }
    ])
  })

  it('fails at its deadline, saying what the screen shows', async () => {
    const device = makeFakeDevice({
      screen: [APPROVE_LOGIN_TEXT, '2FA code was incorrect']
    })
    await expectFailure(
      waitForLoginAccepted(contextOf(device)),
      'the phone is still at Approve Login after 60 s, showing: Approve Login | 2FA code was incorrect'
    )
  })

  it('does not quote the code, in its field or in a joined label', async () => {
    const device = makeFakeDevice({
      screen: [APPROVE_LOGIN_TEXT, 'Code, NOT-A-REAL-CODE'],
      elements: [{ id: CODE_FIELD, text: 'NOT-A-REAL-CODE' }]
    })
    await expectFailure(
      waitForLoginAccepted(contextOf(device)),
      'the phone is still at Approve Login after 60 s, showing: Approve Login | Code, '
    )
  })

  it('still says so when the screen cannot be read', async () => {
    const device = makeFakeDevice({
      screen: [APPROVE_LOGIN_TEXT],
      faults: { hierarchy: 'DEVICE_ERROR' }
    })
    await expectFailure(
      waitForLoginAccepted(contextOf(device)),
      'the phone is still at Approve Login after 60 s'
    )
  })

  it("passes on an error that is the device's", async () => {
    const device = makeFakeDevice({
      faults: { assertNotVisible: 'DEVICE_ERROR' }
    })
    await expect(waitForLoginAccepted(contextOf(device))).rejects.toMatchObject(
      { code: 'DEVICE_ERROR' }
    )
  })
})

describe('expectUsername', () => {
  onFakeClock()

  it.each([
    ['ann', undefined],
    ['bob', 'The username field holds "ann" and not "bob"']
  ])('reads the field that holds ann for %s', async (wanted, message) => {
    const { error } = await runOnEdge(async ctx => {
      await launchCleared(ctx, 'phone')
      await openPasswordSignIn(ctx, 'phone')
      await typeSignIn(ctx, { username: 'ann', password: 'x' }, 'phone')
      await expectUsername(ctx, wanted, 'phone')
    })
    if (message == null) expect(error).toBeUndefined()
    else await expectFailure(Promise.reject(error), message)
  })

  it('tells an empty field from none', async () => {
    const empty = await runOnEdge(async ctx => {
      await launchCleared(ctx, 'phone')
      await openPasswordSignIn(ctx, 'phone')
      await tapFirm(ctx.device('phone'), { id: USERNAME_INPUT })
      await expectUsername(ctx, 'ann', 'phone')
    })
    await expectFailure(
      Promise.reject(empty.error),
      'The username field is empty'
    )
    const none = await runOnEdge(async ctx => {
      await launchCleared(ctx, 'phone')
      await expectUsername(ctx, 'ann', 'phone')
    })
    await expectFailure(
      Promise.reject(none.error),
      'The username field is not on screen'
    )
  })
})
