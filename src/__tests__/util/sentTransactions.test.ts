import { describe, expect, it, jest } from '@jest/globals'

import { emptyTransaction } from '../../util/migrationFees'
import { saveSentTransaction } from '../../util/sentTransactions'

const mockShowError = jest.fn<(error: unknown) => void>()
jest.mock('../../components/services/AirshipInstance', () => ({
  showError: (error: unknown) => {
    mockShowError(error)
  }
}))

describe('saveSentTransaction', () => {
  it('shows a failure without throwing it', async () => {
    const error = new Error('Disk full')
    await saveSentTransaction(
      {
        saveTx: async () => {
          throw error
        }
      },
      emptyTransaction
    )
    expect(mockShowError).toHaveBeenCalledWith(error)
  })
})
