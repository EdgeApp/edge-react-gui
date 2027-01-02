import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { makeMemoryDisklet } from 'disklet'
import type { EdgeAccount } from 'edge-core-js'
import { Keyboard } from 'react-native'

import { resetLocalAccountSettingsCache } from '../../actions/LocalSettingsActions'
import {
  editWalletShareNickname,
  ensureWalletShareNickname,
  getWalletShareNickname,
  releaseFocus
} from '../../actions/WalletShareNickname'
import { Airship } from '../../components/services/AirshipInstance'

describe('wallet share nickname', () => {
  let account: EdgeAccount
  const dispatch: any = (action: any) =>
    action(dispatch, () => ({ core: { account } }))
  /** What the user enters each time, where undefined closes the prompt. */
  let entries: Array<string | undefined>
  let initialValues: string[]

  beforeEach(() => {
    resetLocalAccountSettingsCache()
    const fakeAccount: any = { localDisklet: makeMemoryDisklet() }
    account = fakeAccount
    entries = []
    initialValues = []
    jest.spyOn(Airship, 'show').mockImplementation(async (render: any) => {
      initialValues.push(render({}).props.initialValue)
      return entries.shift()
    })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('is asked for once, and then remembered', async () => {
    entries = [' Alice ']
    expect(await ensureWalletShareNickname(account, dispatch)).toBe('Alice')
    expect(await ensureWalletShareNickname(account, dispatch)).toBe('Alice')
    expect(await getWalletShareNickname(account)).toBe('Alice')
    expect(initialValues).toEqual([''])
  })

  it('lets go of the text field once the prompt has answered', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss')
    entries = ['Alice', undefined]
    await ensureWalletShareNickname(account, dispatch)
    expect(dismiss).toHaveBeenCalledTimes(1)
    await editWalletShareNickname(account, dispatch, 'Alice')
    expect(dismiss).toHaveBeenCalledTimes(2)
  })

  it('waits for the keyboard to close before the next step', async () => {
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true)
    const remove = jest.fn()
    let hide = (): void => {}
    jest
      .spyOn(Keyboard, 'addListener')
      .mockImplementation((name: string, handler: any) => {
        expect(name).toBe('keyboardDidHide')
        hide = handler
        const subscription: any = { remove }
        return subscription
      })
    const dismiss = jest.spyOn(Keyboard, 'dismiss')

    let done = false
    const release = releaseFocus().then(() => {
      done = true
    })
    expect(dismiss).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(done).toBe(false)
    hide()
    await release
    expect(remove).toHaveBeenCalledTimes(1)

    // The next step comes even if the keyboard never reports back:
    jest.useFakeTimers()
    try {
      const stuck = releaseFocus()
      jest.advanceTimersByTime(1000)
      await stuck
    } finally {
      jest.useRealTimers()
    }
    expect(remove).toHaveBeenCalledTimes(2)
  })

  it('can be edited', async () => {
    entries = ['Alice', 'Alicia']
    await ensureWalletShareNickname(account, dispatch)
    expect(await editWalletShareNickname(account, dispatch, 'Alice')).toBe(
      'Alicia'
    )
    expect(await ensureWalletShareNickname(account, dispatch)).toBe('Alicia')
    expect(initialValues).toEqual(['', 'Alice'])
  })

  it('stays as it was when the user backs out', async () => {
    entries = [undefined, 'Alice', undefined, '  ']
    expect(await ensureWalletShareNickname(account, dispatch)).toBeUndefined()
    expect(await getWalletShareNickname(account)).toBe('')

    await ensureWalletShareNickname(account, dispatch)
    expect(
      await editWalletShareNickname(account, dispatch, 'Alice')
    ).toBeUndefined()
    expect(
      await editWalletShareNickname(account, dispatch, 'Alice')
    ).toBeUndefined()
    expect(await getWalletShareNickname(account)).toBe('Alice')
  })
})
