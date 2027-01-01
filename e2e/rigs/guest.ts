import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  type HierarchyNode,
  hierarchyTexts
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import { READ_PAUSE_MS } from './readHierarchy'
import { readUntil } from './readUntil'
import { tapFirm } from './tap'
import { waitGone } from './waitGone'

/** What the app calls an account with no username: its login id's end. */
const GUEST_NAME = /Guest Account \([^()\s]{3}\)/

/** The card that reminds a guest to back up. */
export const BACKUP_CARD = 'notifBackup'
export const BACKUP_CARD_TEXT = 'Create Username & Password'

/** The title of both modals that ask a guest to back up. */
export const FULL_ACCOUNT_TITLE = 'Create Full Account'
/** The buttons of the one the card and Settings open. */
export const BACK_UP = '^Back Up Account$'
export const STAY_GUEST = 'Continue with Guest Account'
export const LEARN_MORE = '^Learn More$'
/** What only the modal of an action a guest may not take says. */
export const BEFORE_ACTION_TEXT = 'Create a username and password to continue.'

/** The guest's name in a screen, from a label that may join other texts. */
function guestNameIn(tree: HierarchyNode): string | undefined {
  for (const text of hierarchyTexts(tree)) {
    const name = GUEST_NAME.exec(text)?.[0]
    if (name != null) return name
  }
}

/**
 * Reads the guest account's name off a screen that comes to show it. The app makes
 * it from the login id, which nothing outside the app knows.
 */
export async function readGuestName(
  ctx: EdgeE2eContext,
  role?: string
): Promise<string> {
  const name = await readUntil(
    ctx.device(role),
    ELEMENT_TIMEOUT_MS,
    guestNameIn,
    READ_PAUSE_MS
  )
  if (name == null) {
    throw new CheckpointFailure(
      'The screen shows no "Guest Account" with three characters of its id'
    )
  }
  return name
}

/** Closes the modal that asks to back up, by its offer to stay a guest. */
export async function stayGuest(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  // A tap while the modal still slides in is lost:
  await device.waitForAnimationToEnd({})
  await tapFirm(device, { text: STAY_GUEST })
  await waitGone(ctx, { text: FULL_ACCOUNT_TITLE }, role)
  await device.waitForAnimationToEnd({})
}

/** Closes the modal that keeps a guest from an action, by its X. */
export async function dropAction(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: 'modal-close-button' })
  await waitGone(ctx, { text: BEFORE_ACTION_TEXT }, role)
  await device.waitForAnimationToEnd({})
}
