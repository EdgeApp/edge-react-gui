package co.edgesecure.app

import android.content.pm.ActivityInfo
import android.os.Build
import android.os.Bundle
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.zoontek.rnbootsplash.RNBootSplash
import expo.modules.ReactActivityDelegateWrapper

class MainActivity : ReactActivity() {
  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "edge"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled].
   * The Expo wrapper forwards activity lifecycle events (onCreate intent capture, onNewIntent)
   * to expo modules; expo-quick-actions needs it to deliver shortcut taps on cold start.
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
    ReactActivityDelegateWrapper(
      this,
      BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
    )

  // Edge addition
  override fun onCreate(savedInstanceState: Bundle?) {
    // Keep the splash screen around until we are ready to hide it:
    RNBootSplash.init(this, R.style.BootTheme)
    super.onCreate(null)

    // Hide app contents in the background:
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      setRecentsScreenshotEnabled(false)
    }

    // Lock the app to portrait mode:
    if (resources.getBoolean(R.bool.portrait_only)) {
      requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
    }

    probeMicrophone()
  }

  // Throwaway probe: asks the keyboard for no microphone, one way a field.
  private fun probeMicrophone() {
    val requests =
      mapOf(
        "micVoiceInput" to "disableVoiceInput=true",
        "micVoice" to "disableVoice=true",
        "micNm" to "nm",
        "micGoogle" to "com.google.android.inputmethod.latin.noMicrophoneKey",
        "micAll" to
          "disableVoiceInput=true;disableVoice=true;nm," +
          "com.google.android.inputmethod.latin.noMicrophoneKey",
        "micPlain" to "disableVoiceInput=true"
      )
    window.decorView.viewTreeObserver.addOnGlobalFocusChangeListener { _, view ->
      if (view !is EditText) return@addOnGlobalFocusChangeListener
      val testId = view.getTag(com.facebook.react.R.id.react_test_id) as? String
      val id = testId?.removeSuffix(".textInput") ?: return@addOnGlobalFocusChangeListener
      if (!id.startsWith("mic")) return@addOnGlobalFocusChangeListener
      requests[id]?.let { view.privateImeOptions = it }
      if (id == "micNoLearn" || id == "micAll") {
        view.imeOptions =
          view.imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
      }
      val manager = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager
      manager.restartInput(view)
      android.util.Log.i(
        "EdgeMicProbe",
        "$id private=${view.privateImeOptions} ime=${view.imeOptions} type=${view.inputType}"
      )
    }
  }

  // Edge addition
  override fun invokeDefaultOnBackPressed() {
    moveTaskToBack(true)
  }
}
