import { beforeAll, describe, expect, it } from '@jest/globals'
import type { EdgeAccount, EdgeCurrencyWallet } from 'edge-core-js'

import { makeTronStakePlugin } from '../../plugins/stake-plugins/currency/tronStakePlugin'
import type {
  StakePlugin,
  StakePosition
} from '../../plugins/stake-plugins/types'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'

const DAY = 24 * 60 * 60 * 1000
const { currencyInfo } = makeFakeCurrencyConfig({
  currencyCode: 'TRX',
  pluginId: 'tron'
})

let plugin: StakePlugin

beforeAll(async () => {
  const maybePlugin = await makeTronStakePlugin('tron')
  if (maybePlugin == null) throw new Error('No Tron stake plugin')
  plugin = maybePlugin
})

const fetchPosition = async (
  stakePolicyId: string,
  stakedAmounts: Array<{ type: string; unlockDate?: Date }>
): Promise<StakePosition> => {
  const account: Partial<EdgeAccount> = {}
  const wallet: Partial<EdgeCurrencyWallet> = {
    balanceMap: new Map([[null, '1000000']]),
    currencyInfo,
    stakingStatus: {
      stakedAmounts: stakedAmounts.map(({ type, unlockDate }) => ({
        nativeAmount: '1000000',
        otherParams: { type },
        unlockDate
      }))
    }
  }
  return await plugin.fetchStakePosition({
    account: account as EdgeAccount,
    stakePolicyId,
    wallet: wallet as EdgeCurrencyWallet
  })
}

describe('tronStakePlugin', () => {
  it('sets the unstake lock on Stake 2.0 policies only', () => {
    const lockDays = new Map(
      plugin
        .getPolicies()
        .map(policy => [policy.stakePolicyId, policy.unstakeLockDays])
    )
    expect(lockDays.get('currency:tron:BANDWIDTH_V2')).toBe(14)
    expect(lockDays.get('currency:tron:ENERGY_V2')).toBe(14)
    expect([...lockDays.values()].filter(days => days != null)).toHaveLength(2)
  })

  it('keeps a pending withdrawal locked until its unlock date', async () => {
    const unlockDate = new Date(Date.now() + DAY)
    const position = await fetchPosition('currency:tron:BANDWIDTH_V2', [
      { type: 'WITHDRAWEXPIREUNFREEZE_BANDWIDTH_V2', unlockDate }
    ])
    expect(position.canClaim).toBe(false)
    expect(position.allocations).toMatchObject([
      { allocationType: 'earned', locktime: unlockDate }
    ])
  })

  it('allows a claim once the unlock date passes', async () => {
    const position = await fetchPosition('currency:tron:BANDWIDTH_V2', [
      {
        type: 'WITHDRAWEXPIREUNFREEZE_BANDWIDTH_V2',
        unlockDate: new Date(Date.now() - DAY)
      }
    ])
    expect(position.canClaim).toBe(true)
  })

  it('keeps Energy withdrawals out of the Bandwidth position', async () => {
    const position = await fetchPosition('currency:tron:BANDWIDTH_V2', [
      {
        type: 'WITHDRAWEXPIREUNFREEZE_ENERGY_V2',
        unlockDate: new Date(Date.now() - DAY)
      }
    ])
    expect(position.canClaim).toBe(false)
    expect(position.allocations).toMatchObject([
      { allocationType: 'staked', nativeAmount: '0' }
    ])
  })
})
