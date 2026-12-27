/**
 * IMPORTANT: Changes in this file MUST be synced between edge-react-gui and
 * edge-login-ui-rn! The two differ only in the "disable animations" setting,
 * which the login UI does not have.
 */

import { ReduceMotion, type WithTimingConfig } from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { DEFAULT_ANIMATION_DURATION_MS } from '../common/EdgeAnim'

/**
 * How the text fields' parts move and fade. The motion is small, so it plays
 * under the system's Reduce Motion too. The app's own "disable animations"
 * setting still ends it at once.
 */
export function getTextInputTiming(): WithTimingConfig {
  const { disableAnimations } = getDeviceSettings()
  return {
    duration: DEFAULT_ANIMATION_DURATION_MS,
    reduceMotion: disableAnimations ? ReduceMotion.Always : ReduceMotion.Never
  }
}
