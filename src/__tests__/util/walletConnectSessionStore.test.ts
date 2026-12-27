import { describe, expect, it, jest } from '@jest/globals'
import { makeMemoryDisklet } from 'disklet'
import type { EdgeAccount } from 'edge-core-js'

import { showDevError } from '../../components/services/AirshipInstance'
import {
  readActiveSessionWallets,
  rememberSessionWallet
} from '../../util/walletConnectSessionStore'

jest.mock('../../components/services/AirshipInstance', () => ({
  showDevError: jest.fn()
}))

describe('walletConnectSessionStore', () => {
  it('keeps sessions approved at the same time', async () => {
    const localDisklet = makeMemoryDisklet()
    const account = { localDisklet } as unknown as EdgeAccount
    await Promise.all([
      rememberSessionWallet(account, 'topic1', 'wallet1'),
      rememberSessionWallet(account, 'topic2', 'wallet2'),
      rememberSessionWallet(account, 'expired', 'wallet3')
    ])
    const active = { topic1: 'wallet1', topic2: 'wallet2' }
    expect(
      await readActiveSessionWallets(account, () => ['topic1', 'topic2'])
    ).toEqual(active)
  })

  it('recovers the sessions from a write that was cut short', async () => {
    const localDisklet = makeMemoryDisklet()
    const account = { localDisklet } as unknown as EdgeAccount
    await rememberSessionWallet(account, 'topic1', 'wallet1')
    await localDisklet.setText('walletConnectSessions.json', '{"topic1')
    expect(await readActiveSessionWallets(account, () => ['topic1'])).toEqual({
      topic1: 'wallet1'
    })

    await localDisklet.setText('walletConnectSessions.json', '{')
    await localDisklet.setText('walletConnectSessions.backup.json', '{')
    expect(await readActiveSessionWallets(account, () => ['topic1'])).toEqual(
      {}
    )
  })

  it('recovers the sessions from a first write that was cut short', async () => {
    const localDisklet = makeMemoryDisklet()
    const account = { localDisklet } as unknown as EdgeAccount
    await localDisklet.setText(
      'walletConnectSessions.backup.json',
      JSON.stringify({ topic1: 'wallet1' })
    )
    expect(await readActiveSessionWallets(account, () => ['topic1'])).toEqual({
      topic1: 'wallet1'
    })
    expect(
      JSON.parse(await localDisklet.getText('walletConnectSessions.json'))
    ).toEqual({ topic1: 'wallet1' })
  })

  it('keeps the saved sessions when a new one cannot read them', async () => {
    const localDisklet = makeMemoryDisklet()
    const account = { localDisklet } as unknown as EdgeAccount
    await rememberSessionWallet(account, 'topic1', 'wallet1')
    jest
      .spyOn(localDisklet, 'getText')
      .mockRejectedValueOnce(new Error('locked'))
    await expect(
      rememberSessionWallet(account, 'topic2', 'wallet2')
    ).rejects.toThrow('locked')
    expect(await readActiveSessionWallets(account, () => ['topic1'])).toEqual({
      topic1: 'wallet1'
    })
  })

  it('reports a damaged file once', async () => {
    const localDisklet = makeMemoryDisklet()
    const account = { localDisklet } as unknown as EdgeAccount
    await localDisklet.setText('walletConnectSessions.json', '{"topic')
    jest.mocked(showDevError).mockClear()
    await readActiveSessionWallets(account, () => [])
    await readActiveSessionWallets(account, () => [])
    expect(showDevError).toHaveBeenCalledTimes(1)
  })

  it('lists no sessions when the disk cannot be read', async () => {
    const localDisklet = makeMemoryDisklet()
    const account = { localDisklet } as unknown as EdgeAccount
    await rememberSessionWallet(account, 'topic1', 'wallet1')
    jest
      .spyOn(localDisklet, 'getText')
      .mockRejectedValueOnce(new Error('locked'))
    expect(await readActiveSessionWallets(account, () => ['topic1'])).toEqual(
      {}
    )
  })

  it('lists the sessions when a file cannot be repaired or pruned', async () => {
    const localDisklet = makeMemoryDisklet()
    const account = { localDisklet } as unknown as EdgeAccount
    await rememberSessionWallet(account, 'topic1', 'wallet1')
    await rememberSessionWallet(account, 'expired', 'wallet2')
    await localDisklet.setText('walletConnectSessions.json', '{"topic')
    jest.mocked(showDevError).mockClear()
    jest
      .spyOn(localDisklet, 'setText')
      .mockRejectedValue(new Error('disk full'))
    expect(await readActiveSessionWallets(account, () => ['topic1'])).toEqual({
      topic1: 'wallet1'
    })
    expect(showDevError).toHaveBeenCalledWith(new Error('disk full'))
  })
})
