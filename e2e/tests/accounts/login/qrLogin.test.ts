import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { edgeLoginLinkOf } from '../../../core/appLinks'
import { CheckpointFailure } from '../../../core/result'
import { PEER_SYNC_MS } from '../../../rigs/edgeCli'
import { FRESH_ACCOUNT } from '../../../test/fakePeer'
import { runWalletSpec, type WalletRun } from '../../../test/fakeWalletRun'
import type * as Mocks from '../../../test/walletSpecMocks'
import {
  specSteps as mockSteps,
  startEachAfresh
} from '../../../test/walletSpecMocks'
import spec from './qrLogin.e2e'

/** The peer: its lobbies, and what a grant on the phone gives it. */
const mockPeer = {
  lobbies: 0,
  session: undefined as string | undefined,
  /** What the phone's grant does. */
  grant: (): void => {}
}
jest.mock('../../../rigs/launch', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').launch()
)
jest.mock('../../../rigs/login', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').login()
)
jest.mock('../../../rigs/modals', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').modals()
)
jest.mock('../../../rigs/navigation', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').navigation()
)
jest.mock('../../../rigs/scan', () => ({
  openScanner: jest.fn(async () => {
    mockSteps.push('open scanner')
  }),
  scanPhoto: jest.fn(async (_ctx: unknown, image: { mark: string }) => {
    mockSteps.push(`scan ${image.mark}`)
  }),
  scanText: jest.fn(async (_ctx: unknown, text: string) => {
    mockSteps.push(`type ${text}`)
  })
}))
jest.mock('../../../rigs/edgeLogin', () => ({
  ...jest.requireActual<object>('../../../rigs/edgeLogin'),
  grantEdgeLogin: jest.fn(async () => {
    mockSteps.push('grant')
    mockPeer.grant()
  })
}))

startEachAfresh()
beforeEach(() => {
  mockPeer.lobbies = 0
  mockPeer.session = 'password'
  mockPeer.grant = () => {
    mockPeer.session = 'edge'
  }
})

const accountInfo = (loginMethod: string): object => ({
  username: FRESH_ACCOUNT.username,
  loginMethod,
  isDuressAccount: false,
  canDuressLogin: false,
  recoveryKey: null
})

const session = (): object => ({
  sessionId: 'sess_2',
  username: FRESH_ACCOUNT.username,
  rootLoginId: 'root',
  loginMethod: 'edge',
  autoLogoutSeconds: 3600,
  autoLogoutRead: true,
  expiresAt: null,
  lastActivityAt: '2026-12-24T00:00:00.000Z',
  createdAt: '2026-12-24T00:00:00.000Z'
})

const run = async (
  over: (command: string) => object | undefined = () => undefined
): Promise<WalletRun> =>
  await runWalletSpec(spec.scenarios.photoAndText, {
    steps: mockSteps,
    plugins: [],
    peer: () => ({ loaded: [] }),
    answers: command => {
      const given = over(command)
      if (given != null) return given
      const lobbyId = `lobby${mockPeer.lobbies}`
      const pending = (): object => ({
        objectId: 'pending_1',
        pendingId: 'pending_1',
        kind: 'pendingLogin',
        expiresAt: null,
        lobbyId: `lobby${mockPeer.lobbies}`,
        uri: edgeLoginLinkOf(`lobby${mockPeer.lobbies}`),
        state: mockPeer.session == null ? 'pending' : 'done',
        username: mockPeer.session == null ? null : FRESH_ACCOUNT.username,
        session: mockPeer.session == null ? null : session(),
        error: null
      })
      switch (command) {
        case 'logout':
          mockPeer.session = undefined
          return {}
        case 'engine-sessions':
          return mockPeer.session == null ? [] : [{}]
        case 'request-edge-login':
          mockPeer.lobbies++
          return pending()
        case 'poll-edge-login':
          return pending()
        case 'account-info':
          return accountInfo(mockPeer.session ?? lobbyId)
      }
    }
  })

describe('accounts/login/qrLogin', () => {
  it('approves one request by a photo and another by its text', async () => {
    const { error, steps, logs } = await run()
    expect(error).toBeUndefined()
    const link = (n: number): string => edgeLoginLinkOf(`lobby${n}`)
    expect(steps.filter(step => !step.startsWith('cli '))).toEqual([
      'freshAccount',
      `photo login ${link(1)}`,
      'open scanner',
      'scan mark of login',
      expect.stringMatching(/^checkpoint photo-approval .*Warning!.*Deny/),
      'grant',
      'open scanner',
      `type ${link(2)}`,
      expect.stringMatching(/^checkpoint text-approval .*Warning!.*Deny/),
      'grant'
    ])
    // Each request starts from a peer with no session:
    expect(steps.filter(step => step === 'cli logout')).toHaveLength(2)
    expect(logs.map(line => line.split(':')[0])).toEqual([
      'signed in',
      'photo-approval',
      'text-approval'
    ])
  })

  it('fails when a login is never granted', async () => {
    mockPeer.grant = () => {}
    const { error } = await run()
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(String(error)).toContain(`not done within ${PEER_SYNC_MS / 1000} s`)
  })

  it('fails when the session is not an Edge login, or one was left', async () => {
    const wrong = await run(command =>
      command === 'account-info' ? accountInfo('password') : undefined
    )
    expect(String(wrong.error)).toContain(
      "session after photo-approval is e2e fresh's by password login"
    )
    const left = await run(command =>
      command === 'engine-sessions' ? [{}] : undefined
    )
    expect(String(left.error)).toContain('holds 1 sessions once signed out')
  })
})
