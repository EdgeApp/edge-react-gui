import type { EdgeE2eContext } from '../core/context'
import type { ControlClient } from '../core/control'
import {
  ELEMENT_TIMEOUT_MS,
  type HierarchyNode,
  isCommandFailure,
  stepPassed
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import { type Bounds, middle, nodesWhere, readScreen } from './readHierarchy'
import { tapCenter, tapFirm, whole } from './tap'

/** Settings' row for the account's promotions. */
export const PROMOTIONS = 'Promotion Settings'

/** How long the app may take to ask for a promotion and save it, with its modal open. */
const PROMOTION_WAIT_MS = 30000

/** An exchange or another plugin a promotion has a say in, as the referral server keeps it. */
export interface PromotedPlugin {
  pluginId: string
  preferredSwap: boolean
  startDate: string
  durationDays: number
}

export interface StackPromotion {
  /** What a user types to get the promotion. */
  code: string
  /** Gives the promotion to the stack's referral server. */
  put: () => Promise<void>
  /** The steps, for `cleanUp`, that take it away again. */
  remove: Array<() => Promise<void>>
}

/** A promotion of the stack's own, under names no other run has. */
export function makePromotion(
  control: ControlClient,
  plugins: PromotedPlugin[] = []
): StackPromotion {
  const id = Math.random().toString(36).slice(2, 10)
  const code = `e2e-code-${id}`
  const promotion = `e2e-promo-${id}`
  return {
    code,
    async put() {
      // The app adds a code only when the server knows its promotion:
      await control.putDocs('referral_promos', [
        { _id: promotion, messages: [], plugins }
      ])
      await control.putDocs('referral_links', [{ _id: code, promotion }])
    },
    remove: [
      async () => {
        await control.removeDocs('referral_links', [code])
      },
      async () => {
        await control.removeDocs('referral_promos', [promotion])
      }
    ]
  }
}

/** A row, by what it says and where it is. */
interface FoundRow {
  says: string
  bounds: Bounds
}

const hasLetters = (text: string = ''): boolean => /\p{L}/u.test(text)

/**
 * The row just under a text, its icons left out of what it says. An iPhone
 * lists the closed side menu too, to the right of the screen, so an item there
 * is no row.
 */
function rowUnder(tree: HierarchyNode, words: string): FoundRow | undefined {
  const named = nodesWhere(tree, ({ text }) => hasLetters(text))
  const over = named.find(({ text = '' }) => text.includes(words))?.bounds
  if (over == null) return undefined
  const [row] = named
    .filter(
      ({ bounds }) =>
        middle(bounds) > over.y + over.height && bounds.x < over.x + over.width
    )
    .sort((a, b) => middle(a.bounds) - middle(b.bounds))
  if (row == null) return undefined
  const { text = '', bounds } = row
  return { says: text.split(', ').filter(hasLetters).join(', '), bounds }
}

/**
 * Fails the app unless the row just under a text has this name, and taps that
 * row. A scene that lists the same name again further down neither passes nor
 * takes the tap by it.
 */
export async function tapRowUnder(
  ctx: EdgeE2eContext,
  words: string,
  name: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  let seen: FoundRow | undefined
  const row = await readScreen(
    device,
    tree => {
      seen = rowUnder(tree, words)
      return seen?.says === name ? seen : undefined
    },
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (row == null) {
    throw new CheckpointFailure(
      `The row under "${words}" says ${
        seen == null ? 'nothing' : `"${seen.says}"`
      }, not "${name}"`
    )
  }
  await tapCenter(device, row)
}

/**
 * On Promotion Settings, adds a promotion by its code, which the server must
 * know, and waits for the code's own row. The modal stays open while the app
 * asks for the promotion and saves it, with the code in its field, and closes
 * on a refusal too, so only the row says that the app took the code.
 */
export async function addPromotionCode(
  ctx: EdgeE2eContext,
  code: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: 'Add promotion code' })
  await tapFirm(device, { id: 'textInputModal.textInput' })
  await device.inputText({ text: code })
  await device.pressKey({ key: 'Enter' })
  try {
    await device.assertNotVisible({
      id: 'textInputModal.textInput',
      timeout: PROMOTION_WAIT_MS
    })
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    throw new CheckpointFailure(
      `The app did not take the promotion's code within ${
        PROMOTION_WAIT_MS / 1000
      } s: its modal is still open`
    )
  }
  const added = await stepPassed(
    async () =>
      await device.assertVisible({
        text: whole(code),
        timeout: ELEMENT_TIMEOUT_MS
      })
  )
  if (!added) {
    throw new CheckpointFailure(
      `The promotion does not show "${code}" once its modal has closed: the server refused the code or did not answer, or the app did not keep it`
    )
  }
}
