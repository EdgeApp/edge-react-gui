package co.edgesecure.app

import android.text.InputType
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import com.facebook.react.ReactPackage
import com.facebook.react.ViewManagerOnDemandReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.views.textinput.ReactEditText
import com.facebook.react.views.textinput.ReactTextInputManager

/**
 * Asks the keyboard for no microphone: Samsung's option first, which ends with
 * a semicolon, then the two that Google's keyboards read, which split the
 * options at commas. None of them is an official interface. A keyboard that
 * does not know them ignores them.
 *
 * The `visible-password` type is not enough by itself: Samsung Keyboard leaves
 * its microphone on for it.
 */
private const val NO_MICROPHONE =
  "disableVoiceInput=true;,nm,com.google.android.inputmethod.latin.noMicrophoneKey"

/** React Native's text field, which also keeps the keyboard's microphone off secrets. */
class EdgeEditText(context: ThemedReactContext) : ReactEditText(context) {
  // A field that was hidden once holds a secret for as long as it lives,
  // whatever its type becomes when the user shows the text:
  private var isSecret = false

  override fun setInputType(type: Int) {
    if (isHidden(type)) isSecret = true
    val wanted = if (isSecret) secretType(type) else type
    if (isSecret && wanted == inputType) {
      // Setting the same type again would restart the keyboard, so `super` is
      // not called. React Native compares the staged type with the real one
      // after each update, and `super` is what keeps the two equal:
      stagedInputType = wanted
    } else {
      super.setInputType(wanted)
    }
  }

  // Android calls this again each time the input type changes:
  override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
    val connection = super.onCreateInputConnection(outAttrs)
    if (refusesDictation(inputType, isSecret)) outAttrs.privateImeOptions = NO_MICROPHONE
    return connection
  }
}

class EdgeTextInputManager : ReactTextInputManager() {
  // This repeats the set-up in `ReactTextInputManager.createViewInstance`,
  // which cannot be given another class. Check it when React Native changes:
  override fun createViewInstance(context: ThemedReactContext): ReactEditText {
    val editText = EdgeEditText(context)
    editText.inputType = editText.inputType and InputType.TYPE_TEXT_FLAG_MULTI_LINE.inv()
    editText.returnKeyType = "done"
    editText.layoutParams =
      ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
    return editText
  }
}

/**
 * Replaces React Native's text field with `EdgeEditText` everywhere in the app.
 * React Native asks only on-demand packages for a view it already has, and
 * takes the first that offers one, so this has to stand first in the list.
 */
class EdgeTextInputPackage : ReactPackage, ViewManagerOnDemandReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    emptyList()

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    listOf(EdgeTextInputManager())

  override fun getViewManagerNames(reactContext: ReactApplicationContext): Collection<String> =
    listOf(ReactTextInputManager.REACT_CLASS)

  override fun createViewManager(
    reactContext: ReactApplicationContext,
    viewManagerName: String
  ): ViewManager<in Nothing, in Nothing>? =
    if (viewManagerName == ReactTextInputManager.REACT_CLASS) EdgeTextInputManager() else null
}
