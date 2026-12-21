@file:Suppress("DEPRECATION") // React Native reads android.preference, not androidx

package co.edgesecure.app

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.preference.PreferenceManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = android.app.Application::class)
class DebugServerHostTest {
  private companion object {
    const val KEY = DebugServerHost.PREFS_DEBUG_SERVER_HOST_KEY
  }

  private lateinit var context: Context
  private lateinit var preferences: SharedPreferences

  @Before
  fun setUp() {
    context = RuntimeEnvironment.getApplication()
    preferences = PreferenceManager.getDefaultSharedPreferences(context)
    preferences.edit().clear().commit()
  }

  private fun launch(location: String?): Intent {
    val intent = Intent(Intent.ACTION_MAIN)
    if (location != null) intent.putExtra(DebugServerHost.EXTRA_JS_LOCATION, location)
    return intent
  }

  private fun seed(location: String) {
    preferences.edit().putString(KEY, location).commit()
  }

  private fun host(): String? = preferences.getString(KEY, null)

  @Test
  fun debugLaunchWritesTheMetroAddress() {
    DebugServerHost.applyFromIntent(context, launch("10.0.2.2:18123"), isDebug = true)
    assertEquals("10.0.2.2:18123", host())

    // A later launch overwrites the previous address:
    DebugServerHost.applyFromIntent(context, launch("10.0.2.2:18200"), isDebug = true)
    assertEquals("10.0.2.2:18200", host())
  }

  @Test
  fun emptyExtraRemovesTheAddress() {
    seed("10.0.2.2:18123")
    DebugServerHost.applyFromIntent(context, launch(""), isDebug = true)
    assertFalse(preferences.contains(KEY))
  }

  @Test
  fun launchWithoutExtraLeavesTheAddress() {
    seed("10.0.2.2:18123")
    DebugServerHost.applyFromIntent(context, launch(null), isDebug = true)
    assertEquals("10.0.2.2:18123", host())
    DebugServerHost.applyFromIntent(context, null, isDebug = true)
    assertEquals("10.0.2.2:18123", host())
  }

  @Test
  fun nonStringExtraLeavesTheAddress() {
    seed("10.0.2.2:18123")
    val intent = Intent(Intent.ACTION_MAIN)
    intent.putExtra(DebugServerHost.EXTRA_JS_LOCATION, 42)
    DebugServerHost.applyFromIntent(context, intent, isDebug = true)
    assertEquals("10.0.2.2:18123", host())
  }

  @Test
  fun linkLeavesTheAddress() {
    // A web page or another app can add extras to a link the app opens:
    val view = launch("192.0.2.1:8081").setAction(Intent.ACTION_VIEW)
    DebugServerHost.applyFromIntent(context, view, isDebug = true)
    assertFalse(preferences.contains(KEY))

    val browsable = launch("192.0.2.1:8081").addCategory(Intent.CATEGORY_BROWSABLE)
    DebugServerHost.applyFromIntent(context, browsable, isDebug = true)
    assertFalse(preferences.contains(KEY))

    seed("10.0.2.2:18123")
    val clear = launch("").setAction(Intent.ACTION_VIEW)
    DebugServerHost.applyFromIntent(context, clear, isDebug = true)
    assertEquals("10.0.2.2:18123", host())
  }

  @Test
  fun releaseBuildWritesNothing() {
    DebugServerHost.applyFromIntent(context, launch("10.0.2.2:18123"), isDebug = false)
    assertFalse(preferences.contains(KEY))

    seed("10.0.2.2:18123")
    DebugServerHost.applyFromIntent(context, launch(""), isDebug = false)
    assertEquals("10.0.2.2:18123", host())
  }

  @Test
  fun defaultDebugFlagIsTheBuildType() {
    DebugServerHost.applyFromIntent(context, launch("10.0.2.2:18123"))
    assertEquals(if (BuildConfig.DEBUG) "10.0.2.2:18123" else null, host())
  }
}
