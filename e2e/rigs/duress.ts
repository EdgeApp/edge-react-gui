import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { typeHiddenPin } from './securitySettings'
import { tapFirm } from './tap'

/**
 * The toast Set Duress PIN raises for a PIN equal to the account's own
 * (`duress_mode_pin_match_rule_message`).
 */
export const DURESS_PIN_RULE = "PIN must be different from your account's PIN."

/** The toast once the duress PIN is set (`duress_mode_set_pin_success`). */
export const DURESS_PIN_SET = 'Duress PIN set successfully.'

/**
 * `DigitInput`'s touchable on Set Duress PIN, whose tap refocuses the hidden
 * input (`handleRefocus`).
 */
export const PIN_INPUT_ID = 'pinInput'

/** Set Duress PIN's button (`string_done_cap`). */
const DONE = 'Done'

/** What a duress PIN's submission must end in. */
export type DuressPinOutcome = 'refused' | 'set'

/**
 * On Set Duress PIN, enters `pin` and taps `Done`, then asserts the toast of
 * `outcome` right after the tap: a toast hides itself within 3 s, so a
 * checkpoint's look could miss it. A full entry blurs the hidden input
 * (`DuressPinScene.handleChangePin` dismisses the keyboard at four digits),
 * and a refused PIN stays in it, so the rig first taps the input's touchable,
 * which refocuses it, and clears what it holds.
 */
export async function submitDuressPin(
  ctx: EdgeE2eContext,
  pin: string,
  outcome: DuressPinOutcome,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: PIN_INPUT_ID })
  await device.eraseText({ characters: pin.length })
  await typeHiddenPin(ctx, pin, DONE, role)
  await device.assertVisible({
    text: outcome === 'refused' ? DURESS_PIN_RULE : DURESS_PIN_SET,
    timeout: ELEMENT_TIMEOUT_MS
  })
}
