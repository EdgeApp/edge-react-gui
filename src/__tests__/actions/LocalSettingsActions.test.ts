import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { type Disklet, makeMemoryDisklet } from 'disklet'
import type { EdgeAccount } from 'edge-core-js'

import {
  getLocalAccountSettings,
  LOCAL_SETTINGS_FILENAME,
  resetLocalAccountSettingsCache,
  setDeveloperModeOn,
  setPasswordReminder,
  setSpamFilterOn,
  toggleAccountBalanceVisibility,
  updateLocalAccountSettings,
  writeAccountNotifInfo,
  writeCameraScamWarningShown,
  writeContactsPermissionShown,
  writeNymWarningShown,
  writeSpendingLimits,
  writeTokenWarningsShown
} from '../../actions/LocalSettingsActions'
import {
  showDevError,
  showError
} from '../../components/services/AirshipInstance'
import { updateNotificationInfo } from '../../components/services/NotificationService'
import type { RootState } from '../../reducers/RootReducer'
import type { Dispatch } from '../../types/reduxTypes'
import { asLocalAccountSettings } from '../../types/types'

jest.mock('../../components/services/AirshipInstance', () => ({
  showDevError: jest.fn(),
  showError: jest.fn(),
  showToast: jest.fn()
}))

const makeAccount = (localDisklet: Disklet): EdgeAccount =>
  ({ username: 'user', localDisklet } as unknown as EdgeAccount)

const readFile = async (
  disklet: Disklet
): Promise<ReturnType<typeof asLocalAccountSettings>> =>
  asLocalAccountSettings(
    JSON.parse(await disklet.getText(LOCAL_SETTINGS_FILENAME))
  )

let disklet = makeMemoryDisklet()
let account = makeAccount(disklet)

describe('LocalSettingsActions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    resetLocalAccountSettingsCache(account)
    disklet = makeMemoryDisklet()
    account = makeAccount(disklet)
  })

  it('keeps every setting that changes at the same time', async () => {
    const spendingLimits = { transaction: { amount: 5, isEnabled: true } }
    await Promise.all([
      writeAccountNotifInfo(account, 'pwReminder', { isPriority: true }),
      writeAccountNotifInfo(account, 'otpReminder', { isBannerHidden: true }),
      writeCameraScamWarningShown(account),
      writeContactsPermissionShown(account, true),
      writeNymWarningShown(account),
      writeSpendingLimits(account, spendingLimits),
      writeTokenWarningsShown(account, 'ethereum'),
      writeTokenWarningsShown(account, 'polygon'),
      writeTokenWarningsShown(account, 'ethereum')
    ])

    const expected = {
      cameraScamWarningShown: true,
      contactsPermissionShown: true,
      isNymWarningShown: true,
      notifState: {
        pwReminder: { isPriority: true },
        otpReminder: { isBannerHidden: true }
      },
      spendingLimits,
      tokenWarningsShown: ['ethereum', 'polygon']
    }
    expect(await getLocalAccountSettings(account)).toMatchObject(expected)
    expect(await readFile(disklet)).toMatchObject(expected)
  })

  it('saves a reminder each time its condition changes', async () => {
    const saved: Array<boolean | undefined> = []
    for (const isActive of [true, false, true]) {
      await updateNotificationInfo(account, 'pwReminder', isActive)
      const { notifState } = await readFile(disklet)
      saved.push(notifState.pwReminder?.isCompleted)
    }
    expect(saved).toEqual([false, true, false])
  })

  it('keeps settings the user changes together', async () => {
    const dispatch = jest.fn() as unknown as Dispatch
    const getState = (): RootState =>
      ({
        core: { account },
        ui: { settings: { isAccountBalanceVisible: true } }
      } as unknown as RootState)
    const { passwordReminder } = await getLocalAccountSettings(account)
    const actions = [
      setDeveloperModeOn(true),
      setPasswordReminder({ ...passwordReminder, needsPasswordCheck: true }),
      setSpamFilterOn(false),
      toggleAccountBalanceVisibility()
    ]
    await Promise.all(
      actions.map(async action => {
        await action(dispatch, getState)
      })
    )

    expect(await readFile(disklet)).toMatchObject({
      developerModeOn: true,
      isAccountBalanceVisible: false,
      passwordReminder: { needsPasswordCheck: true },
      spamFilterOn: false
    })
  })

  it('runs later changes after one fails', async () => {
    const failed = updateLocalAccountSettings(account, () => {
      throw new Error('bad change')
    })
    const saved = writeNymWarningShown(account)

    await expect(failed).rejects.toThrow('bad change')
    expect((await saved).isNymWarningShown).toBe(true)
  })

  it('saves a change that finishes after logout for its own account only', async () => {
    let finishChange: () => void = () => {}
    const lateChange = updateLocalAccountSettings(
      account,
      async () =>
        await new Promise(resolve => {
          finishChange = () => {
            resolve({ developerModeOn: true })
          }
        })
    )

    resetLocalAccountSettingsCache(account)
    const nextAccount = makeAccount(makeMemoryDisklet())
    await writeNymWarningShown(nextAccount)
    const queuedChange = writeContactsPermissionShown(account, true)
    finishChange()
    await Promise.all([lateChange, queuedChange])

    expect(await getLocalAccountSettings(nextAccount)).toMatchObject({
      contactsPermissionShown: false,
      developerModeOn: false,
      isNymWarningShown: true
    })
    expect(await readFile(disklet)).toMatchObject({
      contactsPermissionShown: true,
      developerModeOn: true,
      isNymWarningShown: false
    })
  })

  it('keeps the saved settings when the disk cannot be read', async () => {
    const saved = JSON.stringify({ developerModeOn: true })
    await disklet.setText(LOCAL_SETTINGS_FILENAME, saved)
    jest
      .spyOn(disklet, 'getText')
      .mockRejectedValueOnce(new Error('locked'))
      .mockRejectedValueOnce(new Error('locked'))
    for (let i = 0; i < 2; ++i) {
      expect(await getLocalAccountSettings(account)).toMatchObject({
        developerModeOn: false
      })
    }
    expect(jest.mocked(showError).mock.calls).toEqual([[new Error('locked')]])

    jest.spyOn(disklet, 'getText').mockRejectedValueOnce(new Error('locked'))
    await expect(writeNymWarningShown(account)).rejects.toThrow('locked')
    expect(await disklet.getText(LOCAL_SETTINGS_FILENAME)).toBe(saved)

    expect(await writeNymWarningShown(account)).toMatchObject({
      developerModeOn: true,
      isNymWarningShown: true
    })
  })

  it('replaces a settings file that is not JSON', async () => {
    await disklet.setText(LOCAL_SETTINGS_FILENAME, '{"developer')
    await writeNymWarningShown(account)
    expect((await readFile(disklet)).isNymWarningShown).toBe(true)
    expect(showDevError).toHaveBeenCalledTimes(1)
  })

  it('recovers the settings from a write that was cut short', async () => {
    await writeNymWarningShown(account)
    await disklet.setText(LOCAL_SETTINGS_FILENAME, '{"isNymWarn')

    const nextLogin = makeAccount(disklet)
    resetLocalAccountSettingsCache(account)
    expect(await writeContactsPermissionShown(nextLogin, true)).toMatchObject({
      contactsPermissionShown: true,
      isNymWarningShown: true
    })
    expect(showDevError).toHaveBeenCalledTimes(1)
  })

  it('repairs a damaged file before the next save', async () => {
    await writeNymWarningShown(account)
    await disklet.setText(LOCAL_SETTINGS_FILENAME, '{"isNymWarn')
    resetLocalAccountSettingsCache(account)
    await getLocalAccountSettings(makeAccount(disklet))
    expect((await readFile(disklet)).isNymWarningShown).toBe(true)
  })

  it('writes nothing when a change keeps the same values', async () => {
    await writeNymWarningShown(account)
    const setText = jest.spyOn(disklet, 'setText')
    await writeNymWarningShown(account)
    expect(setText).not.toHaveBeenCalled()
  })

  it('leaves the settings alone when a change cannot be saved', async () => {
    await writeNymWarningShown(account)
    jest.spyOn(disklet, 'setText').mockRejectedValueOnce(new Error('disk full'))
    await expect(writeContactsPermissionShown(account, true)).rejects.toThrow(
      'disk full'
    )

    const expected = { contactsPermissionShown: false, isNymWarningShown: true }
    expect(await getLocalAccountSettings(account)).toMatchObject(expected)
    expect(await readFile(disklet)).toMatchObject(expected)
  })

  it('does not give a closed account the settings of the next one', async () => {
    await writeNymWarningShown(account)
    resetLocalAccountSettingsCache(account)
    await writeContactsPermissionShown(makeAccount(makeMemoryDisklet()), true)

    expect(await getLocalAccountSettings(account)).toMatchObject({
      contactsPermissionShown: false,
      isNymWarningShown: true
    })
  })

  it('keeps a read that finishes after logout from the next account', async () => {
    await disklet.setText(
      LOCAL_SETTINGS_FILENAME,
      JSON.stringify({ developerModeOn: true })
    )
    const lateRead = getLocalAccountSettings(account)
    resetLocalAccountSettingsCache(account)
    await lateRead

    const nextAccount = makeAccount(makeMemoryDisklet())
    const settings = await getLocalAccountSettings(nextAccount)
    expect(settings.developerModeOn).toBe(false)
  })
})
