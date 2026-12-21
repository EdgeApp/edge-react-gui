@file:Suppress("DEPRECATION") // React Native reads android.preference, not androidx

package co.edgesecure.app

import android.content.Context
import android.content.Intent
import android.preference.PreferenceManager

/**
 * Points a debug build at the Metro server named by its launch arguments.
 *
 * A launch with the string extra `RCT_jsLocation` (`host:port`) writes it to the
 * `debug_http_host` preference React Native's `PackagerConnectionSettings` reads
 * the Metro address from, so an agent's Metro is reached through whatever
 * address the device sees it at. An empty value removes the preference, which
 * restores React Native's default address. A release build ignores the extra.
 *
 * Called from [MainActivity.onCreate] before the React host reads the address.
 */
object DebugServerHost {
  const val EXTRA_JS_LOCATION = "RCT_jsLocation"
  const val PREFS_DEBUG_SERVER_HOST_KEY = "debug_http_host"

  fun applyFromIntent(
    context: Context,
    intent: Intent?,
    isDebug: Boolean = BuildConfig.DEBUG,
  ) {
    if (!isDebug || intent == null || !intent.hasExtra(EXTRA_JS_LOCATION)) return
    val location = intent.getStringExtra(EXTRA_JS_LOCATION) ?: return
    val preferences = PreferenceManager.getDefaultSharedPreferences(context)
    if (location.isEmpty()) {
      preferences.edit().remove(PREFS_DEBUG_SERVER_HOST_KEY).apply()
    } else {
      preferences.edit().putString(PREFS_DEBUG_SERVER_HOST_KEY, location).apply()
    }
  }
}
