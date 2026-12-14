import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import {
  getDeepLinkReadiness,
  launchDeepLink
} from '../../actions/DeepLinkingActions'
import { Airship } from '../../components/services/AirshipInstance'
import { saveE2eStackFromLink } from '../../util/e2eStack'

jest.mock('../../util/e2eStack', () => ({
  ...jest.requireActual<Record<string, unknown>>('../../util/e2eStack'),
  saveE2eStackFromLink: jest.fn(async () => ({
    title: 'the title',
    message: 'the message'
  }))
}))

const save = jest.mocked(saveE2eStackFromLink)
const showSpy = jest.spyOn(Airship, 'show')

/** The app's state: an account logged in or not, and the device's saved logins. */
function makeState(loggedIn: boolean | undefined, localUsers: number): any {
  return {
    core: {
      // Logged out, the core reducer's placeholder account has no `loggedIn`:
      account: {
        ...(loggedIn == null ? {} : { loggedIn }),
        currencyWallets: {},
        watch: () => () => {}
      },
      context: {
        clientId: '1111111111111111',
        localUsers: Array.from({ length: localUsers }, (_, i) => ({
          loginId: `login${i}`,
          username: `user${i}`
        }))
      },
      disklet: { the: 'disklet' }
    },
    ui: { settings: { defaultIsoFiat: 'iso:USD' } }
  }
}

describe('launchDeepLink e2eStack', () => {
  beforeEach(() => {
    save.mockClear()
    showSpy.mockReset()
    showSpy.mockImplementation(async () => 'ok')
  })

  it('hands the stack link what the app holds, and shows the answer', async () => {
    for (const [loggedIn, users, expected] of [
      [undefined, 0, { loggedIn: false, localUsers: 0 }],
      [false, 2, { loggedIn: false, localUsers: 2 }],
      [true, 1, { loggedIn: true, localUsers: 1 }]
    ] as const) {
      save.mockClear()
      const state = makeState(loggedIn, users)
      const followed = await launchDeepLink({} as any, {
        type: 'e2eStack',
        name: 'p07'
      })(jest.fn() as any, () => state)
      expect(followed).toBe(true)
      expect(save).toHaveBeenCalledWith('p07', state.core.disklet, expected)
    }
    const modal: any = (showSpy.mock.calls[0][0] as any)({})
    expect(modal.props.title).toBe('the title')
    expect(modal.props.message).toBe('the message')
  })

  it('follows the stack link on the welcome screen, before any login', () => {
    expect(getDeepLinkReadiness({ type: 'e2eStack', name: 'p07' })).toBe(
      'loggedOut'
    )
  })
})
