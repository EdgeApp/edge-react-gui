import { describe, expect, it } from '@jest/globals'
import { type Disklet, makeMemoryDisklet } from 'disklet'
import type { EdgeAccount } from 'edge-core-js'

import {
  readSyncedSettingsToUpdate,
  SYNCED_ACCOUNT_DEFAULTS
} from '../../actions/SettingsActions'

const makeAccount = (disklet: Disklet): EdgeAccount => {
  const account: Partial<EdgeAccount> = { disklet }
  return account as EdgeAccount
}

describe('readSyncedSettingsToUpdate', () => {
  it('starts from the defaults when nothing is saved', async () => {
    const settings = await readSyncedSettingsToUpdate(
      makeAccount(makeMemoryDisklet())
    )
    expect(settings).toEqual(SYNCED_ACCOUNT_DEFAULTS)
  })

  it('reads the saved settings', async () => {
    const disklet = makeMemoryDisklet({
      '/Settings.json': JSON.stringify({ defaultFiat: 'EUR' })
    })
    const settings = await readSyncedSettingsToUpdate(makeAccount(disklet))
    expect(settings).toEqual({ ...SYNCED_ACCOUNT_DEFAULTS, defaultFiat: 'EUR' })
  })

  it('fails when the saved settings are damaged', async () => {
    const disklet = makeMemoryDisklet({ '/Settings.json': '{"defaultFiat":' })
    await expect(
      readSyncedSettingsToUpdate(makeAccount(disklet))
    ).rejects.toThrow('JSON')
  })

  it('fails when the saved settings cannot be read', async () => {
    const disklet: Disklet = {
      ...makeMemoryDisklet({ '/Settings.json': '{}' }),
      getText: async () => {
        throw new Error('Disk error')
      }
    }
    await expect(
      readSyncedSettingsToUpdate(makeAccount(disklet))
    ).rejects.toThrow('Disk error')
  })
})
