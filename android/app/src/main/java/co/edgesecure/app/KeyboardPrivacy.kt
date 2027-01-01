package co.edgesecure.app

import android.text.InputType

/** What Android keyboards may do in a text field, decided by its input type. */

private const val VISIBLE_PASSWORD = InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD

private fun classOf(inputType: Int): Int = inputType and InputType.TYPE_MASK_CLASS

private fun variationOf(inputType: Int): Int = inputType and InputType.TYPE_MASK_VARIATION

/**
 * Whether a field of this type hides its text. The class comes first, since a
 * web address and a hidden number have the same variation. The variations have
 * to be compared whole, since `visible-password` has the bit of a hidden
 * password.
 */
fun isHidden(inputType: Int): Boolean =
  when (classOf(inputType)) {
    // React Native can ask for a hidden password before it gives a class:
    0,
    InputType.TYPE_CLASS_TEXT ->
      variationOf(inputType) == InputType.TYPE_TEXT_VARIATION_PASSWORD
    InputType.TYPE_CLASS_NUMBER ->
      variationOf(inputType) == InputType.TYPE_NUMBER_VARIATION_PASSWORD
    else -> false
  }

/**
 * Whether the keyboard should offer no microphone in a field of this type.
 * React Native sends `visible-password` with no class, so a field with none is
 * taken for a protected one. A field that `isSecret` was hidden once, and stays
 * protected whatever its type is now: a shown number has an ordinary type.
 */
fun refusesDictation(inputType: Int, isSecret: Boolean): Boolean =
  isSecret ||
    classOf(inputType) == 0 ||
    isHidden(inputType) ||
    (classOf(inputType) == InputType.TYPE_CLASS_TEXT && variationOf(inputType) == VISIBLE_PASSWORD)

/**
 * The type to use for one that is asked of a field that has held a hidden
 * secret. Plain text becomes a visible password, so the keyboard never sees an
 * ordinary field. The type always has a class, since Android does not hide a
 * password type without one.
 */
fun secretType(inputType: Int): Int =
  when (classOf(inputType)) {
    0,
    InputType.TYPE_CLASS_TEXT -> {
      val text = inputType or InputType.TYPE_CLASS_TEXT
      if (variationOf(inputType) == 0) text or VISIBLE_PASSWORD else text
    }
    else -> inputType
  }
