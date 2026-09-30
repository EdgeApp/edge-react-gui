import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeAccount } from 'edge-core-js'

import { approveTokenTerms } from '../../actions/TokenTermsActions'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'

const mockShowModal = jest.fn()
const mockWriteWarnings = jest.fn()

jest.mock('../../components/services/AirshipInstance', () => ({
  Airship: {
    show: async () => {
      mockShowModal()
      return false
    }
  }
}))
jest.mock('../../components/modals/ConfirmContinueModal', () => ({
  ConfirmContinueModal: () => null
}))
jest.mock('../../actions/LocalSettingsActions', () => ({
  getLocalAccountSettings: async () => ({ tokenWarningsShown: [] }),
  writeTokenWarningsShown: async (_account: EdgeAccount, pluginId: string) => {
    mockWriteWarnings(pluginId)
  }
}))

const fakeAccount: Pick<EdgeAccount, 'currencyConfig'> = {
  currencyConfig: {
    ethereum: makeFakeCurrencyConfig(btcCurrencyInfo),
    hypercore: makeFakeCurrencyConfig(btcCurrencyInfo)
  }
}
const account = fakeAccount as EdgeAccount

describe('approveTokenTerms', () => {
  beforeEach(() => {
    mockShowModal.mockClear()
    mockWriteWarnings.mockClear()
  })

  it('skips the warning when token sends need no parent currency', async () => {
    expect(await approveTokenTerms(account, 'hypercore', 'US')).toBe(true)
    expect(mockShowModal).not.toHaveBeenCalled()
    expect(mockWriteWarnings).not.toHaveBeenCalled()
  })

  it('warns on other chains and returns the answer', async () => {
    expect(await approveTokenTerms(account, 'ethereum', 'US')).toBe(false)
    expect(mockShowModal).toHaveBeenCalledTimes(1)
    expect(mockWriteWarnings).toHaveBeenCalledWith('ethereum')
  })
})
