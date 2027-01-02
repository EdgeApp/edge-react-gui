import type { KeyboardVisibleResult } from '@edge.app/mason-types/testing'
import {
  asBoolean,
  asObject,
  asOptional,
  asValue,
  type Cleaner
} from 'cleaners'

import {
  TEXT_INPUT_SECTIONS,
  TEXT_INPUTS_FIXTURE
} from '../../src/testing/textInputs'
import type { EdgeE2eContext } from '../core/context'
import { findInHierarchy, findNode, type HierarchyNode } from '../core/device'
import { decodePng, type Image } from '../core/imageMask'
import {
  type KeyboardOffer,
  type KeyboardReading,
  readKeyboard
} from '../core/keyboards'
import { CheckpointFailure, HarnessError } from '../core/result'
import { dragScreen, launchComponent } from './component'
import { pollUntil, type WaitClock } from './pollUntil'
import { nodesWhere } from './readHierarchy'
import { tapFirm } from './tap'

/**
 * Made-up words, to type in any field. The capital is there because an
 * ordinary field makes the first letter one by itself.
 */
export const WORDS = 'Hello there'
/** An ordinary field of the `text-inputs` fixture. */
const ORDINARY = 'appSimple'

/** What an ordinary field gets, and what a protected one does. */
export const OFFERS_ALL: KeyboardOffer = { microphone: true, suggestions: true }
export const OFFERS_NONE: KeyboardOffer = {
  microphone: false,
  suggestions: false
}

/** How long the keyboard may take to open, close or change its layout. */
const KEYBOARD_MS = 15000
/** Longer than the keyboard takes to redraw itself for another field. */
const LOOK_MS = 700

const describe = ({ microphone, suggestions }: KeyboardOffer): string =>
  `${microphone ? 'a' : 'no'} microphone and ${
    suggestions ? 'its' : 'no'
  } suggestions`

const asKeyboardVisible: Cleaner<
  Pick<KeyboardVisibleResult, 'visible' | 'state'>
> = asObject({
  visible: asBoolean,
  state: asOptional(asValue('shown', 'hidden', 'animating'))
})

/** Whether the keyboard is open. Throws on an answer that does not tell. */
const isKeyboardOpen = async (
  ctx: EdgeE2eContext,
  role?: string
): Promise<boolean> => {
  const { data } = await ctx.device(role).keyboardVisible()
  const { visible, state } = asKeyboardVisible(data)
  // Mason's answer for an open keyboard whose place Android does not give:
  if (!visible && state === 'shown') {
    throw new HarnessError('Mason cannot tell where the open keyboard is')
  }
  return visible
}

/** Gives a look's own fault as what it saw, so that a wait can look again. */
async function orFault<T>(look: () => Promise<T>): Promise<T | HarnessError> {
  try {
    return await look()
  } catch (error: unknown) {
    if (error instanceof HarnessError) return error
    throw error
  }
}

/** Waits until the keyboard is open, or closed. */
async function waitForKeyboard(
  ctx: EdgeE2eContext,
  open: boolean,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  await pollUntil(
    async () => await orFault(async () => await isKeyboardOpen(ctx, role)),
    isOpen => (isOpen === open ? true : undefined),
    {
      timeoutMs: KEYBOARD_MS,
      intervalMs: 300,
      failure: last => {
        if (last instanceof HarnessError) throw last
        return `The keyboard did not ${open ? 'open' : 'close'}`
      },
      clock
    }
  )
}

/**
 * Closes an open keyboard with the phone's Back, which does no more than that
 * while one is open. Mason's `hideKeyboard` leaves Samsung Keyboard up.
 */
export async function closeKeyboard(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  if (!(await isKeyboardOpen(ctx, role))) return
  await ctx.device(role).back()
  await waitForKeyboard(ctx, false, role, clock)
}

/**
 * The field with this `testID` that has the focus. Fields of one scene can
 * share an id: the import scene names none of its own.
 */
const focusedField = (
  screen: HierarchyNode,
  id: string
): HierarchyNode | undefined =>
  findNode(
    screen,
    node => node.id === `${id}.textInput` && node.focused === true
  )

const noFocus = (id: string): string => `${id} does not have the focus`

/** Fails unless the field has the focus and the keyboard is open. */
async function requireFocus(
  ctx: EdgeE2eContext,
  id: string,
  role?: string
): Promise<void> {
  if (focusedField(await ctx.device(role).hierarchy(), id) == null) {
    throw new CheckpointFailure(noFocus(id))
  }
  if (!(await isKeyboardOpen(ctx, role))) {
    throw new CheckpointFailure(`The keyboard closed while ${id} had the focus`)
  }
}

/** Taps a field and waits for its keyboard. */
export async function focusField(
  ctx: EdgeE2eContext,
  id: string,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  await focusNthField(ctx, id, 0, role, clock)
}

/** Taps one of the fields that share an id, counted from the top. */
export async function focusNthField(
  ctx: EdgeE2eContext,
  id: string,
  index: number,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  await tapFirm(ctx.device(role), {
    id: `${id}.textInput`,
    ...(index === 0 ? {} : { index: String(index) })
  })
  await waitForKeyboard(ctx, true, role, clock)
  await requireFocus(ctx, id, role)
}

/**
 * Types by key events, as a person does, and waits until the field holds the
 * whole text. A hidden field must show something else instead.
 */
export async function typeInField(
  ctx: EdgeE2eContext,
  id: string,
  text: string,
  opts: { hidden?: boolean } = {},
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const { hidden = false } = opts
  const device = ctx.device(role)
  await device.inputText({ text, keyPress: true })
  await waitForText(ctx, id, text, hidden, role, clock)
}

/** Waits until the focused field shows exactly this text, or hides it. */
async function waitForText(
  ctx: EdgeE2eContext,
  id: string,
  text: string,
  hidden: boolean,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const device = ctx.device(role)
  await pollUntil(
    async () => {
      const field = focusedField(await device.hierarchy(), id)
      return field == null ? undefined : field.text ?? ''
    },
    shown =>
      shown != null &&
      (hidden ? shown.length === text.length && shown !== text : shown === text)
        ? true
        : undefined,
    {
      timeoutMs: KEYBOARD_MS,
      intervalMs: 300,
      failure: shown => {
        if (shown == null) return noFocus(id)
        if (hidden && shown === text) {
          return `${id} does not hide its text of ${text.length} letters`
        }
        // Dots, or whatever else the phone hides a letter with:
        const isMasked =
          shown.length === text.length && new Set(shown).size === 1
        return !hidden && isMasked
          ? `${id} still hides its text of ${text.length} letters`
          : `${id} shows ${shown.length} letters that are not the ${text.length} typed`
      },
      clock
    }
  )
}

/**
 * What the keyboard offers for the focused field, once two looks in a row
 * agree: it redraws itself a moment after a field changes. On a keyboard that
 * needs a picture, the picture is read and let go, never saved. A spec that
 * calls this where a real key or transaction shows still declares
 * `showsKeys: true`, so that Mason saves nothing of a step that fails there.
 */
export async function readKeyboardOffer(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<KeyboardReading> {
  const device = ctx.device(role)
  let before: KeyboardReading | undefined
  return await pollUntil(
    async () => {
      const nodes = nodesWhere(await device.hierarchy(), () => true)
      const picture = async (): Promise<Image> =>
        decodePng(await device.screenshot())
      return await orFault(async () => await readKeyboard({ nodes, picture }))
    },
    seen => {
      const now = seen instanceof HarnessError ? undefined : seen
      const isSame =
        now != null &&
        now.microphone === before?.microphone &&
        now.suggestions === before.suggestions
      before = now
      return isSame ? now : undefined
    },
    {
      timeoutMs: KEYBOARD_MS,
      intervalMs: LOOK_MS,
      failure: last => {
        // Not the app's failure: the keyboard could not be read.
        throw last instanceof HarnessError
          ? last
          : new HarnessError('The keyboard never came to rest')
      },
      clock
    }
  )
}

/**
 * What the keyboard offers for this field. A field that lost the focus or its
 * keyboard leaves nothing to read, and that is the app's failure.
 */
async function readOfferFor(
  ctx: EdgeE2eContext,
  id: string,
  role?: string,
  clock?: WaitClock
): Promise<KeyboardReading> {
  try {
    return await readKeyboardOffer(ctx, role, clock)
  } catch (error: unknown) {
    if (error instanceof HarnessError) await requireFocus(ctx, id, role)
    throw error
  }
}

/**
 * Fails unless the keyboard offers for the focused field exactly what it
 * should, with the field still in focus and its keyboard still open.
 */
export async function expectOffer(
  ctx: EdgeE2eContext,
  id: string,
  expected: KeyboardOffer,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const seen = await readOfferFor(ctx, id, role, clock)
  ctx.log(`${id}: ${seen.keyboard} offers ${describe(seen)}`)
  await requireFocus(ctx, id, role)
  if (
    seen.microphone !== expected.microphone ||
    seen.suggestions !== expected.suggestions
  ) {
    throw new CheckpointFailure(
      `${id}: ${seen.keyboard} offers ${describe(seen)}, not ${describe(
        expected
      )}`
    )
  }
}

/**
 * Proves on an ordinary field, with a text in it, that this phone's keyboard
 * does offer dictation and suggestions. Without that, a field that gets
 * neither says nothing: the phone's own settings may have turned both off.
 */
export async function requireOffers(
  ctx: EdgeE2eContext,
  id: string,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const seen = await readOfferFor(ctx, id, role, clock)
  if (seen.microphone && seen.suggestions) return
  await requireFocus(ctx, id, role)
  throw new HarnessError(
    `${seen.keyboard} offers ${describe(seen)} in the ordinary field ${id}, ` +
      'so this phone cannot tell a protected field from its own settings'
  )
}

/** Shares of the screen's height between which a section's field must be. */
const FIELD_TOP = 0.1
const FIELD_FOOT = 0.42
const DRAG_LOW = 0.8
const DRAG_HIGH = 0.3
/** Where a field may stay when the screen ends under it. */
const LAST_FOOT = 0.8

/**
 * Drags the `text-inputs` fixture until a section's field is in the upper part
 * of the screen, clear of the keyboard, or as far up as the last ones go.
 */
export async function bringField(
  ctx: EdgeE2eContext,
  id: string,
  role?: string
): Promise<void> {
  const place = TEXT_INPUT_SECTIONS.findIndex(section => section.id === id)
  if (place < 0) {
    throw new HarnessError(`The text-inputs fixture has no section ${id}`)
  }
  let before: number | undefined
  await dragScreen(ctx, {
    role,
    missing: () => `the field ${id}`,
    rest: async () => await ctx.device(role).waitForAnimationToEnd({}),
    next(screen, { height }) {
      const shareOf = (section: string): number | undefined => {
        const y = findInHierarchy(screen, { id: `${section}.textInput` })
          ?.bounds?.y
        return y == null ? undefined : y / height
      }
      const share = shareOf(id)
      const isStuck = share != null && share === before && share < LAST_FOOT
      before = share
      if (share == null) {
        const onScreen = TEXT_INPUT_SECTIONS.flatMap((section, i) =>
          shareOf(section.id) == null ? [] : [i]
        )
        const isAbove = onScreen.length > 0 && onScreen[0] > place
        return {
          from: isAbove ? DRAG_HIGH : DRAG_LOW,
          to: isAbove ? DRAG_LOW : DRAG_HIGH,
          isLost: onScreen.length === 0
        }
      }
      if (isStuck || (share >= FIELD_TOP && share <= FIELD_FOOT)) return
      return share > FIELD_FOOT
        ? {
            from: DRAG_LOW,
            to: DRAG_LOW - Math.min(DRAG_LOW - DRAG_HIGH, share - 0.25),
            isLost: false
          }
        : { from: DRAG_HIGH, to: DRAG_HIGH + 0.2, isLost: false }
    }
  })
}

/**
 * Opens the `text-inputs` fixture and proves on its ordinary field that this
 * phone's keyboard offers something a protected field can go without.
 */
export async function openProvenFixture(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await launchComponent(ctx, TEXT_INPUTS_FIXTURE, role)
  await bringField(ctx, ORDINARY, role)
  await focusField(ctx, ORDINARY, role)
  await typeInField(ctx, ORDINARY, WORDS, {}, role)
  await requireOffers(ctx, ORDINARY, role)
  await closeKeyboard(ctx, role)
}

/**
 * Types a made-up password in a field and turns its eye twice. In each state
 * the keyboard offers nothing, and the field shows its text or hides it.
 * `check` runs in each, for a checkpoint.
 */
export async function checkPasswordField(
  ctx: EdgeE2eContext,
  id: string,
  check: (state: string) => Promise<void>,
  role?: string
): Promise<void> {
  const password = 'vopadimu'
  const device = ctx.device(role)
  await focusField(ctx, id, role)
  await typeInField(ctx, id, password, { hidden: true }, role)
  for (const state of ['hidden', 'shown', 'hidden-again']) {
    if (state !== 'hidden') {
      await tapFirm(device, { id: `${id}.eyeIcon` })
      // Until the text has turned, the keyboard may be the one from before:
      await waitForText(ctx, id, password, state !== 'shown', role)
    }
    await expectOffer(ctx, id, OFFERS_NONE, role)
    await check(state)
  }
}
