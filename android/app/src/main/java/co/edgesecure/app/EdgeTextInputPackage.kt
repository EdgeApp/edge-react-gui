package co.edgesecure.app

import android.text.InputType
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import com.facebook.react.ViewManagerOnDemandReactPackage
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.views.textinput.ReactEditText
import com.facebook.react.views.textinput.ReactTextInputManager

private const val NO_MICROPHONE =
  "disableVoiceInput=true;nm,com.google.android.inputmethod.latin.noMicrophoneKey"

private fun refusesDictation(inputType: Int): Boolean {
  val kind = inputType and InputType.TYPE_MASK_CLASS
  val variation = inputType and InputType.TYPE_MASK_VARIATION
  return when (kind) {
    InputType.TYPE_CLASS_TEXT ->
      variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
        variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
    InputType.TYPE_CLASS_NUMBER ->
      variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
    // React Native sends `visible-password` with no class at all:
    0 -> true
    else -> false
  }
}

private fun isHidden(inputType: Int): Boolean {
  val kind = inputType and InputType.TYPE_MASK_CLASS
  val variation = inputType and InputType.TYPE_MASK_VARIATION
  return if (kind == InputType.TYPE_CLASS_NUMBER) {
    variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
  } else {
    variation == InputType.TYPE_TEXT_VARIATION_PASSWORD
  }
}

/**
 * What a field that has held a hidden secret uses for a type asked of it. It
 * always keeps a class: Android hides nothing in a password type without one.
 */
private fun secretType(inputType: Int): Int {
  val kind = inputType and InputType.TYPE_MASK_CLASS
  if (kind != 0 && kind != InputType.TYPE_CLASS_TEXT) return inputType
  val text = inputType or InputType.TYPE_CLASS_TEXT
  return if (inputType and InputType.TYPE_MASK_VARIATION == 0) {
    text or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
  } else {
    text
  }
}

class EdgeEditText(context: ThemedReactContext) : ReactEditText(context) {
  // Once hidden, a field holds a secret for as long as it lives:
  private var isSecret = false

  override fun setInputType(type: Int) {
    if (isHidden(type)) isSecret = true
    val wanted = if (isSecret) secretType(type) else type
    // The same type again would only restart the keyboard:
    if (isSecret && wanted == inputType) stagedInputType = wanted
    else super.setInputType(wanted)
  }

  override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
    val connection = super.onCreateInputConnection(outAttrs)
    if (isSecret || refusesDictation(inputType)) outAttrs.privateImeOptions = NO_MICROPHONE
    return connection
  }
}

class EdgeTextInputManager : ReactTextInputManager() {
  override fun createViewInstance(context: ThemedReactContext): ReactEditText {
    val view = EdgeEditText(context)
    view.inputType = view.inputType and InputType.TYPE_TEXT_FLAG_MULTI_LINE.inv()
    view.returnKeyType = "done"
    view.layoutParams =
      ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
    return view
  }
}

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
