import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  hierarchyTexts,
  isCommandFailure
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import { goBack } from './navigation'
import { typeHiddenPin } from './securitySettings'
import { tapFirm } from './tap'

/**
 * The toast Set Duress PIN raises for a PIN equal to the account's own
 * (`duress_mode_pin_match_rule_message`).
 */
export const DURESS_PIN_RULE = "PIN must be different from your account's PIN."

/** The toast once the duress PIN is set (`duress_mode_set_pin_success`). */
export const DURESS_PIN_SET = 'Duress PIN set successfully.'

/** Duress Mode's button that opens Set Duress PIN before a PIN is set. */
export const ENABLE_DURESS = 'Enable Duress Mode'

/** The title of the scene that takes the duress PIN (`title_set_duress_pin`). */
export const SET_DURESS_PIN = 'Set Duress PIN'

/** Set Duress PIN's button (`string_done_cap`). */
const DONE = 'Done'

/** What a duress PIN's submission must end in. */
export type DuressPinOutcome = 'refused' | 'set'

/**
 * From Duress Mode, opens Set Duress PIN, whose hidden input takes focus
 * as the scene opens (`DigitInput`'s `autoFocus`). A tap that lands while
 * Duress Mode is still settling after a Back can be lost (a Samsung phone
 * loses it), so when Set Duress PIN does not come the rig looks once: a
 * title that came late is enough, and only while Duress Mode's button still
 * shows is it tapped once more (it navigates, and a second navigate to the
 * open scene does nothing). Fails naming what the phone shows.
 */
export async function openSetDuressPin(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const button = { text: `^${ENABLE_DURESS}$` }
  const titleShows = async (): Promise<boolean> => {
    try {
      await device.assertVisible({
        text: SET_DURESS_PIN,
        timeout: ELEMENT_TIMEOUT_MS
      })
      return true
    } catch (error: unknown) {
      if (!isCommandFailure(error)) throw error
      return false
    }
  }
  await tapFirm(device, button)
  if (await titleShows()) return
  const texts = hierarchyTexts(await device.hierarchy())
  if (texts.some(text => text.includes(SET_DURESS_PIN))) return
  const tappedAgain = texts.some(text => text.includes(ENABLE_DURESS))
  if (tappedAgain) {
    await tapFirm(device, button)
    if (await titleShows()) return
  }
  const shown = tappedAgain ? hierarchyTexts(await device.hierarchy()) : texts
  throw new CheckpointFailure(
    `${SET_DURESS_PIN} did not open on ${
      tappedAgain ? 'a second' : 'the'
    } tap of ${ENABLE_DURESS}${
      tappedAgain ? '' : `, whose button has gone`
    }, showing: ${shown.join(' | ')}`
  )
}

/**
 * From a Set Duress PIN that refused a PIN, opens a fresh one: the refused
 * PIN stays in the old scene's hidden input, which a full entry blurred
 * (`DuressPinScene.handleChangePin` dismisses the keyboard at four
 * digits), and an Android phone does not reliably clear it there.
 */
export async function reopenSetDuressPin(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await goBack(ctx, role)
  await openSetDuressPin(ctx, role)
}

/**
 * On a freshly opened Set Duress PIN, enters `pin` and taps `Done`, then
 * asserts the toast of `outcome` right after the tap: a toast hides itself
 * within 3 s, so a checkpoint's look could miss it.
 */
export async function submitDuressPin(
  ctx: EdgeE2eContext,
  pin: string,
  outcome: DuressPinOutcome,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await typeHiddenPin(ctx, pin, DONE, role)
  await device.assertVisible({
    text: outcome === 'refused' ? DURESS_PIN_RULE : DURESS_PIN_SET,
    timeout: ELEMENT_TIMEOUT_MS
  })
}
