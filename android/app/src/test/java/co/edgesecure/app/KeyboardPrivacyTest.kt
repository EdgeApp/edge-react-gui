package co.edgesecure.app

import android.text.InputType
import org.junit.Assert.assertEquals
import org.junit.Test

private const val TEXT = InputType.TYPE_CLASS_TEXT
private const val NUMBER = InputType.TYPE_CLASS_NUMBER
private const val PASSWORD = InputType.TYPE_TEXT_VARIATION_PASSWORD
private const val VISIBLE = InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
private const val FLAGS =
  InputType.TYPE_TEXT_FLAG_AUTO_CORRECT or
    InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or
    InputType.TYPE_TEXT_FLAG_MULTI_LINE
private const val NO_SUGGESTIONS = InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS

private class Case(
  val name: String,
  val type: Int,
  val hidden: Boolean,
  val refuses: Boolean,
  val secret: Int
)

class KeyboardPrivacyTest {
  private val cases =
    listOf(
      Case("ordinary text", TEXT, false, false, TEXT or VISIBLE),
      Case("text with flags", TEXT or FLAGS, false, false, TEXT or FLAGS or VISIBLE),
      Case("hidden text", TEXT or PASSWORD, true, true, TEXT or PASSWORD),
      Case(
        "hidden text with flags",
        TEXT or PASSWORD or NO_SUGGESTIONS,
        true,
        true,
        TEXT or PASSWORD or NO_SUGGESTIONS
      ),
      Case("hidden, no class", PASSWORD, true, true, TEXT or PASSWORD),
      Case("visible password", TEXT or VISIBLE, false, true, TEXT or VISIBLE),
      Case("visible password, no class", VISIBLE, false, true, TEXT or VISIBLE),
      Case("nothing", 0, false, true, TEXT or VISIBLE),
      Case("flags, no class", NO_SUGGESTIONS, false, true, TEXT or NO_SUGGESTIONS or VISIBLE),
      Case(
        "hidden number",
        NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD,
        true,
        true,
        NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
      ),
      Case("number", NUMBER, false, false, NUMBER),
      Case(
        "decimal",
        NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL,
        false,
        false,
        NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
      ),
      Case("phone", InputType.TYPE_CLASS_PHONE, false, false, InputType.TYPE_CLASS_PHONE),
      Case(
        "email",
        TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,
        false,
        false,
        TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
      ),
      Case(
        "web address",
        TEXT or InputType.TYPE_TEXT_VARIATION_URI,
        false,
        false,
        TEXT or InputType.TYPE_TEXT_VARIATION_URI
      )
    )

  @Test
  fun knowsAHiddenField() {
    for (case in cases) assertEquals(case.name, case.hidden, isHidden(case.type))
  }

  @Test
  fun refusesDictationInProtectedFields() {
    for (case in cases) assertEquals(case.name, case.refuses, refusesDictation(case.type))
  }

  @Test
  fun keepsASecretOffTheOrdinaryKeyboard() {
    for (case in cases) assertEquals(case.name, case.secret, secretType(case.type))
  }
}
