import type { EdgeAccount } from 'edge-core-js'
import type { AirshipBridge } from 'react-native-airship'

import { Airship } from '../components/services/AirshipInstance'
import type { Dispatch } from '../types/reduxTypes'

/**
 * False once the user logs out. A logout closes every sheet, and nothing may
 * open over the login screen after that.
 */
export const isLoggedIn = (account: EdgeAccount, dispatch: Dispatch): boolean =>
  dispatch((_, getState) => getState().core.account === account)

/**
 * Opens one sheet of a sharing flow. Every step before it can wait, such as
 * for the keyboard or the disk, and the user may log out meanwhile. Then this
 * opens nothing and answers undefined, as a sheet that the user closes does.
 */
export async function showShareSheet<T>(
  account: EdgeAccount,
  dispatch: Dispatch,
  render: (bridge: AirshipBridge<T | undefined>) => React.ReactElement
): Promise<T | undefined> {
  if (!isLoggedIn(account, dispatch)) return undefined
  const answer = await Airship.show<T | undefined>(render)
  // The sheet may have answered just before the logout:
  return isLoggedIn(account, dispatch) ? answer : undefined
}
