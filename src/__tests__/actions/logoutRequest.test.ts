import { describe, expect, it, jest } from '@jest/globals'

import {
  getLocalAccountSettings,
  updateLocalAccountSettings
} from '../../actions/LocalSettingsActions'
import { logoutRequest } from '../../actions/LoginActions'
import { makeFakeDiskletAccount } from '../../util/fake/fakeDisklet'

describe('logoutRequest', () => {
  it("ends the leaving account's settings session", async () => {
    // Work still holding the old account finishes after the logout. Its
    // settings must reach its own file and stay out of the cache, which the
    // next account reads.
    const localFiles = new Map([['Settings.json', '{}']])
    const account = makeFakeDiskletAccount({ localFiles })
    await getLocalAccountSettings(account)

    const navigation: any = { getParent: () => undefined, replace: jest.fn() }
    const getState: any = () => ({ core: { account } })
    await logoutRequest(navigation)(jest.fn() as any, getState)
    expect(navigation.replace).toHaveBeenCalledWith('login', expect.anything())

    await updateLocalAccountSettings(account, settings => ({
      ...settings,
      developerModeOn: true
    }))
    expect(JSON.parse(localFiles.get('Settings.json') ?? '')).toMatchObject({
      developerModeOn: true
    })
    const next = await getLocalAccountSettings(
      makeFakeDiskletAccount({ rootLoginId: 'root456' })
    )
    expect(next.developerModeOn).toBe(false)
  })
})
