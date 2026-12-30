import { describe, expect, it, jest } from '@jest/globals'

import en from '../../../../src/locales/en_US'
import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import { outlast } from '../../../rigs/outlast'
import { FRESH_ACCOUNT } from '../../../test/fakePeer'
import spec from './ecashWarning.e2e'

jest.mock('../../../rigs/edgeCli', () => ({
  cliWalletChanges: () => ({ create: jest.fn() })
}))
jest.mock('../../../rigs/launch', () => ({ launchCleared: jest.fn() }))
jest.mock('../../../rigs/login', () => ({ signInWithPassword: jest.fn() }))
jest.mock('../../../rigs/modals', () => ({ dismissModals: jest.fn() }))
jest.mock('../../../rigs/navigation', () => ({ openAssets: jest.fn() }))
jest.mock('../../../rigs/outlast', () => ({ outlast: jest.fn() }))
jest.mock('../../../rigs/walletMenu', () => ({
  chooseInMenu: jest.fn(),
  openWallet: jest.fn(),
  openWalletMenu: jest.fn()
}))

/** A phone whose step with this text fails, if one is given. */
function bench(failsAt?: string): {
  ctx: EdgeE2eContext
  steps: string[]
  expects: Record<string, CheckpointOptions['expect']>
} {
  const steps: string[] = []
  const expects: Record<string, CheckpointOptions['expect']> = {}
  jest.mocked(outlast).mockImplementation(async (_ctx, { text }, ms) => {
    steps.push(`stays ${ms} ms: ${text}`)
  })
  const step =
    (what: string) =>
    async ({ text, id }: { text?: string; id?: string }) => {
      steps.push(`${what} ${id ?? text}`)
      if (failsAt != null && text === failsAt) throw new Error(`no ${text}`)
    }
  const device = {
    assertVisible: step('see'),
    assertNotVisible: async (opts: { text?: string; timeout?: number }) => {
      await step(`gone within ${opts.timeout} ms:`)(opts)
    },
    tapOn: step('tap'),
    waitForAnimationToEnd: async () => {}
  }
  const ctx = {
    device: () => device,
    log: () => {},
    network: () => ({
      delay: async (ms: number) => {
        steps.push(`delay ${ms}`)
      },
      restore: async () => {
        steps.push('restore')
      }
    }),
    freshAccount: async () => FRESH_ACCOUNT,
    checkpoint: async (name: string, options: CheckpointOptions) => {
      steps.push(`checkpoint ${name}`)
      expects[name] = options.expect
    }
  } as unknown as EdgeE2eContext
  return { ctx, steps, expects }
}

describe('wallets/split/ecashWarning', () => {
  it('splits under the delay, and looks for the card before and after it', async () => {
    const { ctx, steps, expects } = bench()
    const card = en.ecash_split_pending_title
    await spec.scenarios.cardWhilePending(ctx)
    expect(steps).toEqual([
      'tap eCash',
      'tap ^Next$',
      'tap splitWalletConfirmButton',
      'see This creates an eCash',
      'delay 4000',
      'tap ^Split Wallet$',
      'see Search Wallets',
      'checkpoint split-pending',
      `stays 10000 ms: ${card}`,
      'restore',
      `gone within 60000 ms: ${card}`,
      'checkpoint split-synced'
    ])
    expect(expects['split-pending']).toEqual([{ text: card }])
    expect(expects['split-synced']).toContainEqual({ text: card, absent: true })
  })

  it('restores the network when the split fails', async () => {
    const { ctx, steps } = bench('Search Wallets')
    await expect(spec.scenarios.cardWhilePending(ctx)).rejects.toThrow(
      'no Search Wallets'
    )
    expect(steps.slice(-1)).toEqual(['restore'])
  })
})
