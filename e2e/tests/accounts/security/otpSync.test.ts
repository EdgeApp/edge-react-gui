import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import { cliEnable2fa } from '../../../rigs/edgeCli'
import { APPROVE_LOGIN_TEXT } from '../../../rigs/login'
import { readTwoFactorKey } from '../../../rigs/twoFactor'
import { FRESH_ACCOUNT } from '../../../test/fakePeer'
import spec from './otpSync.e2e'

jest.mock('../../../rigs/edgeCli', () => ({ cliEnable2fa: jest.fn() }))
jest.mock('../../../rigs/launch', () => ({ launchCleared: jest.fn() }))
jest.mock('../../../rigs/login', () => ({
  APPROVE_LOGIN_TEXT: 'Approve Login',
  signInWithPassword: jest.fn()
}))
jest.mock('../../../rigs/modals', () => ({ dismissModals: jest.fn() }))
jest.mock('../../../rigs/savedAccounts', () => ({
  exitPin: jest.fn(),
  signInAs: jest.fn()
}))
jest.mock('../../../rigs/securitySettings', () => ({ logOutToPin: jest.fn() }))
jest.mock('../../../rigs/sideMenu', () => ({
  openSettings: jest.fn(),
  openSideMenu: jest.fn()
}))
jest.mock('../../../rigs/twoFactor', () => ({
  readTwoFactorKey: jest.fn(),
  TWO_FACTOR_ON_TEXT: '2FA is enabled',
  unlockSettings: jest.fn()
}))

const KEY = 'ZZZZYYYYXXXXWWWW'

function bench(): {
  ctx: EdgeE2eContext
  steps: string[]
  expects: Record<string, CheckpointOptions['expect']>
} {
  const steps: string[] = []
  const expects: Record<string, CheckpointOptions['expect']> = {}
  const device = {
    assertVisible: async ({ text }: { text: string }) => {
      steps.push(`see ${text}`)
    },
    tapOn: async ({ text }: { text: string }) => {
      steps.push(`tap ${text}`)
    }
  }
  const ctx = {
    device: () => device,
    freshAccount: async () => FRESH_ACCOUNT,
    checkpoint: async (name: string, options: CheckpointOptions) => {
      steps.push(`checkpoint ${name}`)
      expects[name] = options.expect
    }
  } as unknown as EdgeE2eContext
  return { ctx, steps, expects }
}

beforeEach(() => {
  jest.mocked(cliEnable2fa).mockResolvedValue(KEY)
})

describe('accounts/security/otpSync', () => {
  it('waits on the 2FA scene for the key another device made', async () => {
    jest.mocked(readTwoFactorKey).mockResolvedValue(KEY)
    const { ctx, steps, expects } = bench()
    await spec.scenarios.enabledElsewhere(ctx)
    expect(steps).toEqual([
      'tap Set Up 2-Factor Security',
      'see Protect your account with 2FA',
      'see 2FA is enabled',
      'checkpoint enabled-elsewhere',
      'checkpoint signed-in-again'
    ])
    expect(expects).toEqual({
      'enabled-elsewhere': [
        { text: '2FA is enabled' },
        { text: 'Protect your account with 2FA', absent: true },
        { text: 'Two Factor Repair', absent: true }
      ],
      // Neither asked to be approved nor to repair anything:
      'signed-in-again': [
        { text: '^Assets$' },
        { text: APPROVE_LOGIN_TEXT, absent: true },
        { text: 'Two Factor Repair', absent: true }
      ]
    })
  })

  it('fails on another key, quoting neither', async () => {
    jest.mocked(readTwoFactorKey).mockResolvedValue('AAAABBBBCCCCDDDD')
    const { ctx } = bench()
    const error: unknown = await spec.scenarios
      .enabledElsewhere(ctx)
      .catch((error: unknown) => error)
    expect(String(error)).toContain('another 2FA key')
    expect(String(error)).not.toMatch(/ZZZZ|AAAA/)
  })
})
