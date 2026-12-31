/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals'

import {
  type ContextParts,
  type EdgeE2eContext,
  type FundedKey,
  makeContext,
  type ScenarioFunds,
  STANDING_WALLET
} from './context'
import { HarnessError } from './result'
import { validateSpec } from './validate'

const KEY: FundedKey = {
  wif: 'made up wif',
  address: 'Laddress',
  swept: async () => {}
}

/** A context with funds, and what reached the runner's side. */
function withFunds(change: Partial<ContextParts> = {}): {
  ctx: EdgeE2eContext
  asked: unknown[][]
  ran: string[]
} {
  const asked: unknown[][] = []
  const ran: string[] = []
  const funds: ScenarioFunds = {
    fund: async (...args) => {
      asked.push(['fund', ...args])
      return { walletId: 'w', address: 'a', txid: 't' }
    },
    lease: async (...args) => {
      asked.push(['lease', ...args])
      return { walletId: 'w', address: 'a' }
    },
    release: async () => {
      asked.push(['release'])
    },
    oneRunKey: async (...args) => {
      asked.push(['oneRunKey', ...args])
      return KEY
    }
  }
  const ctx = makeContext({
    devices: {},
    apps: {},
    accounts: [],
    stack: {
      name: 'p01',
      hosts: { login: 'l', sync: 's', info: 'i', control: 'c' },
      control: {} as any
    },
    declaredSecrets: [],
    secrets: {},
    cli: {
      run: async args => {
        ran.push(args[0])
        return { code: 0, stdout: '', stderr: '' }
      }
    },
    declaresFunds: true,
    showsKeys: true,
    funds,
    standingKeys: async () => ({
      walletId: 's',
      name: STANDING_WALLET,
      transactions: 1
    }),
    checkpoint: async () => {},
    recordScreen: async () => {},
    streamScreen: async () => {},
    runDir: '/run',
    log: () => {},
    ...change
  })
  return { ctx, asked, ran }
}

type Name = 'fund' | 'lease' | 'release' | 'oneRunKey'
const CALLS: Array<[Name, (ctx: EdgeE2eContext) => Promise<unknown>]> = [
  ['fund', async ctx => await ctx.fund('litecoin', '1', KEY)],
  [
    'lease',
    async ctx =>
      await ctx.lease('litecoin', { currency: 'litecoin', nativeAmount: '1' })
  ],
  [
    'release',
    async ctx => {
      await ctx.release()
    }
  ],
  ['oneRunKey', async ctx => await ctx.oneRunKey('litecoin')]
]

describe('the funds of a scenario', () => {
  it('pass on what was asked, and answer what the runner answered', async () => {
    const { ctx, asked } = withFunds()
    for (const [, call] of CALLS) await call(ctx)
    expect(asked).toEqual([
      ['fund', 'litecoin', '1', KEY],
      ['lease', 'litecoin', { currency: 'litecoin', nativeAmount: '1' }],
      ['release'],
      ['oneRunKey', 'litecoin']
    ])
    expect(await ctx.oneRunKey('litecoin')).toBe(KEY)
  })

  it.each(CALLS)('ctx.%s needs what the spec declares', async (name, call) => {
    const refusals: Array<[Partial<ContextParts>, string]> = [
      [{ cli: undefined }, `ctx.${name} needs the spec's cli: true`],
      [{ declaresFunds: false }, `ctx.${name} needs the spec's funds: true`],
      [{ funds: undefined }, 'The runner gave no funds']
    ]
    for (const [change, why] of refusals) {
      await expect(call(withFunds(change).ctx)).rejects.toThrow(
        new HarnessError(why)
      )
    }
    const { ctx, asked } = withFunds({ showsKeys: false })
    if (name === 'oneRunKey') {
      await expect(call(ctx)).rejects.toThrow(
        new HarnessError("ctx.oneRunKey needs the spec's showsKeys: true")
      )
      expect(asked).toEqual([])
    } else {
      await call(ctx)
      expect(asked.length).toBe(1)
    }
  })

  it.each(CALLS)('ctx.%s and a standing key never meet', async (name, call) => {
    const before = withFunds()
    await before.ctx.standingKeys('wallet:bitcoin')
    await expect(call(before.ctx)).rejects.toThrow(
      new HarnessError(
        `ctx.${name} is refused after ctx.standingKeys: use another scenario`
      )
    )
    expect(before.asked).toEqual([])

    const after = withFunds()
    await call(after.ctx)
    await expect(after.ctx.standingKeys('wallet:bitcoin')).rejects.toThrow(
      HarnessError
    )
  })

  it('have ctx.cli refuse what ends the session, from the first call on', async () => {
    const { ctx, ran } = withFunds()
    await ctx.cli(['logout'])
    await ctx.fund('litecoin', '1')
    for (const command of ['logout', 'engine-stop', 'delete-remote-account']) {
      await expect(ctx.cli([command])).rejects.toThrow(
        new HarnessError(
          `ctx.cli: ${command} ends the session that reads the funded wallets as the scenario ends`
        )
      )
    }
    await ctx.cli(['spend', '--wallet-id=w'])
    expect(ran).toEqual(['logout', 'spend'])
  })

  it('never go on a secret world', () => {
    const problems = (spec: object): string[] =>
      validateSpec(spec, '/e2e/tests/x/y.e2e.ts', '/e2e').filter(line =>
        line.includes('takes no funds')
      )
    const why =
      "world 'secret' takes no funds: its wallets are shared by every lane"
    expect(problems({ world: 'secret', cli: true, funds: true })).toEqual([why])
    expect(problems({ world: 'secret', cli: true })).toEqual([])
    expect(problems({ world: 'fresh', cli: true, funds: true })).toEqual([])
  })
})
