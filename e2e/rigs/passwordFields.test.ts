import { describe, expect, it } from '@jest/globals'

import type { EdgeE2eContext } from '../core/context'
import { CheckpointFailure } from '../core/result'
import { onFakeClock, type Outcome, runOnEdge } from '../test/scenarioOnEdge'
import { expectNoPasswords, pickUsername, typePasswords } from './credentials'
import { launchCleared } from './launch'
import { elementsIn } from './readHierarchy'
import { openSignUp } from './signUp'
import { tapFirm } from './tap'

/** The password scene of a new account, on the fake Edge. */
async function openPasswords(ctx: EdgeE2eContext): Promise<void> {
  await launchCleared(ctx, 'phone')
  await openSignUp(ctx, 'phone')
  await pickUsername(ctx, 'e2e-new-user', 'phone')
}

const passwordsOn = async ({ ctx }: Outcome): Promise<unknown[]> =>
  elementsIn(await ctx.device('phone').hierarchy())
    .filter(({ id }) => id === 'undefined.textInput')
    .map(({ text }) => text)

/** As the product fails, and with these words. */
function expectFailure(error: unknown, message: string): void {
  expect(error).toBeInstanceOf(CheckpointFailure)
  expect((error as Error).message).toBe(message)
}

describe('typePasswords', () => {
  onFakeClock()

  it('types over what the fields hold', async () => {
    const run = await runOnEdge(async ctx => {
      await openPasswords(ctx)
      await typePasswords(ctx, 'first', 'another', 'phone')
      await typePasswords(ctx, 'second', 'third', 'phone')
    })
    expect(run.error).toBeUndefined()
    expect(await passwordsOn(run)).toEqual(['second', 'third'])
  })
})

describe('expectNoPasswords', () => {
  onFakeClock()

  it('passes on two empty fields', async () => {
    const { error } = await runOnEdge(async ctx => {
      await openPasswords(ctx)
      await expectNoPasswords(ctx, 'phone')
    })
    expect(error).toBeUndefined()
  })

  it('counts the filled ones, and never quotes them', async () => {
    const { error } = await runOnEdge(async ctx => {
      await openPasswords(ctx)
      await tapFirm(ctx.device('phone'), {
        id: 'undefined.textInput',
        index: '1'
      })
      await ctx.device('phone').inputText({ text: 'a-secret' })
      await expectNoPasswords(ctx, 'phone')
    })
    expectFailure(error, '1 of the 2 password fields still hold text')
  })

  it('does not take another scene for a kept password', async () => {
    const { error } = await runOnEdge(async ctx => {
      await launchCleared(ctx, 'phone')
      await expectNoPasswords(ctx, 'phone')
    })
    expectFailure(
      error,
      "The password scene's 2 fields are not on screen, but 0"
    )
  })
})
