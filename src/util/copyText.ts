import Clipboard from '@react-native-clipboard/clipboard'

import { showToast } from '../components/services/AirshipInstance'
import { lstrings } from '../locales/strings'
import { copySensitiveText } from './sensitiveClipboard'

/**
 * Copies text and shows a toast to confirm it.
 * Sensitive text leaves the clipboard after a minute, and the toast says that.
 */
export async function copyText(
  text: string,
  opts: { sensitive: boolean }
): Promise<void> {
  if (opts.sensitive) {
    await copySensitiveText(text)
    showToast(lstrings.fragment_copied_clears)
  } else {
    Clipboard.setString(text)
    showToast(lstrings.fragment_copied)
  }
}
