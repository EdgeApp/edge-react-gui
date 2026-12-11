import { asArray, asJSON, asObject, asOptional, asString } from 'cleaners'

import type { ThunkAction } from '../types/reduxTypes'
import type { DeviceReferral } from '../types/ReferralTypes'
import {
  asCurrencyCode,
  asMessageTweak,
  asPluginTweak
} from '../types/TweakTypes'
import { cacheFitsStack, cacheStackTag, loadE2eStack } from '../util/e2eStack'
import { fetchReferral } from '../util/network'
import { logEvent } from '../util/tracking'

const DEVICE_REFERRAL_FILE = 'utilityServer.json'

/**
 * Call this early in the app startup to see if we were installed
 * from an affiliate link or coin-specific link.
 */
export function loadDeviceReferral(): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const state = getState()
    const { context, disklet } = state.core

    const hasLogins = context.localUsers.length > 0

    // First try the disk. A saved reason from other servers than this
    // launch's is fetched again while the device can still be affiliated:
    // an e2e build fetches it on the launch that saves a test stack, before
    // the stack is in use, so the stack's launches before any login ask the
    // stack's referral server. After a login the saved reason is kept, as it
    // always has been:
    await loadE2eStack()
    const saved = await disklet
      .getText(DEVICE_REFERRAL_FILE)
      .then(asDeviceReferralFile)
      .catch(() => undefined)
    if (saved != null && (hasLogins || cacheFitsStack(saved.stack))) {
      dispatch({
        type: 'DEVICE_REFERRAL_LOADED',
        data: unpackDeviceReferral(saved)
      })
      return
    }

    // Do not affiliate this device if we have already logged in:
    if (hasLogins) return

    // Now try the network:
    try {
      console.log('Fetching app install reason')
      const reply = await fetchReferral('ref')
      if (!reply.ok) {
        throw new Error(`Util server returned status code ${reply.status}`)
      }
      const deviceReferral = unpackDeviceReferral(
        asDiskDeviceReferral(await reply.json())
      )
      dispatch({ type: 'DEVICE_REFERRAL_LOADED', data: deviceReferral })
      await disklet.setText(
        DEVICE_REFERRAL_FILE,
        JSON.stringify({ ...deviceReferral, stack: cacheStackTag() })
      )
    } catch (error: any) {
      // If all else fails, we just don't have a reason:
      console.log('Failed to load install reason', error)
      dispatch(logEvent('Load_Install_Reason_Fail', { error: String(error) }))
    }
  }
}

/**
 * Turns the cleaned on-disk data into an DeviceReferral structure.
 */
function unpackDeviceReferral(clean: DiskDeviceReferral): DeviceReferral {
  const out: DeviceReferral = {
    installerId: clean.installerId,
    currencyCodes: clean.currencyCodes,
    messages: clean.messages,
    plugins: clean.plugins
  }

  // Upgrade legacy fields:
  if (out.currencyCodes == null && clean.currencyCode != null) {
    out.currencyCodes = [clean.currencyCode]
  }
  return out
}

/**
 * Why was this app installed on the phone?
 * As it exists on disk, and also as sent from the util server.
 */
const asDiskDeviceReferral = asObject({
  installerId: asOptional(asString),
  currencyCodes: asOptional(asArray(asCurrencyCode)),
  messages: asOptional(asArray(asMessageTweak), () => []),
  plugins: asOptional(asArray(asPluginTweak), () => []),

  // The e2e test stack whose referral server gave this reason, or missing
  // for the other servers. See `cacheFitsStack` in `e2eStack.ts`:
  stack: asOptional(asString),

  // Legacy fields:
  currencyCode: asOptional(asString)
})

type DiskDeviceReferral = ReturnType<typeof asDiskDeviceReferral>
const asDeviceReferralFile = asJSON(asDiskDeviceReferral)
