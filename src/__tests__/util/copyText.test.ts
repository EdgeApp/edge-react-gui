import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import Clipboard from '@react-native-clipboard/clipboard'

import { showToast } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { copyText } from '../../util/copyText'
import { copySensitiveText } from '../../util/sensitiveClipboard'

jest.mock('../../components/services/AirshipInstance', () => ({
  showToast: jest.fn()
}))
jest.mock('../../util/sensitiveClipboard', () => ({
  copySensitiveText: jest.fn(async () => {})
}))

const mockCopySensitive = jest.mocked(copySensitiveText)
const mockShowToast = jest.mocked(showToast)
const setStringSpy = jest.spyOn(Clipboard, 'setString')

describe('copyText', () => {
  beforeEach(() => {
    mockCopySensitive.mockReset()
    mockShowToast.mockReset()
    setStringSpy.mockClear()
  })

  it('confirms a plain copy', async () => {
    await copyText('address', { sensitive: false })
    expect(setStringSpy.mock.calls).toEqual([['address']])
    expect(mockCopySensitive).not.toHaveBeenCalled()
    expect(mockShowToast.mock.calls).toEqual([[lstrings.fragment_copied]])
  })

  it('says that a sensitive copy will clear', async () => {
    await copyText('zpub', { sensitive: true })
    expect(mockCopySensitive.mock.calls).toEqual([['zpub']])
    expect(setStringSpy).not.toHaveBeenCalled()
    expect(mockShowToast.mock.calls).toEqual([
      [lstrings.fragment_copied_clears]
    ])
  })

  it('does not confirm a copy that failed', async () => {
    mockCopySensitive.mockRejectedValue(new Error('no clipboard'))
    await expect(copyText('zpub', { sensitive: true })).rejects.toThrow(
      'no clipboard'
    )
    expect(mockShowToast).not.toHaveBeenCalled()
  })
})
