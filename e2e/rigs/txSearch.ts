import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { elementsIn, fieldSaid, isTyped, readScreen } from './readHierarchy'
import { tapCenter, tapUnquoted } from './tap'
import { txRowId, txRowsIn } from './txDetails'

/**
 * The search fields of the two scenes that list a wallet's transactions: the
 * wallet's own, with its newest ones, and the whole list behind "See All".
 */
export const WALLET_SEARCH = 'TransactionListScene-SearchFooter'
export const ALL_SEARCH = 'TransactionListScene2-SearchFooter'

/** What a search that finds nothing says. */
export const NO_RESULT = 'Search returned no results'

/** What is known of the rows without saying a word of what they hold. */
interface SeenRows {
  total: number
  hasOwn: boolean
}

export interface TxSearch {
  /** The search field's own id. */
  field: string
  /** The payee the scenario wrote, whose one row is all the search may find; none when it may find nothing. */
  payee?: string
}

/**
 * Waits until the search field in front holds a search and the scene shows what
 * it should find. A failure counts the rows and quotes none, since a standing
 * wallet's rows name its real counterparties.
 */
export async function waitForFound(
  ctx: EdgeE2eContext,
  search: string,
  { field, payee }: TxSearch,
  role?: string
): Promise<void> {
  let held: string | undefined
  let rows: SeenRows = { total: 0, hasOwn: false }
  let saysNone = false
  const passed = await readScreen(
    ctx.device(role),
    screen => {
      const elements = elementsIn(screen)
      const input = elements.find(({ id }) => id === `${field}.textInput`)
      held = input == null ? undefined : input.text ?? ''
      const ids = new Set(txRowsIn(screen))
      rows = {
        total: ids.size,
        hasOwn: payee != null && ids.has(txRowId(payee))
      }
      saysNone = elements.some(({ text }) => text?.includes(NO_RESULT) === true)
      if (!isTyped(held, search)) return undefined
      const found =
        payee == null
          ? rows.total === 0 && saysNone
          : rows.hasOwn && rows.total === 1
      return found ? true : undefined
    },
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (passed == null) {
    throw new CheckpointFailure(
      `The search for "${search}" shows ${rows.total} payees, ${
        payee == null
          ? `and ${saysNone ? '' : 'not '}"${NO_RESULT}"`
          : `the one of "${payee}" ${rows.hasOwn ? '' : 'not '}among them`
      }; ${fieldSaid(held, search)}`
    )
  }
}

/** Empties the search field if it holds a text, types a search, and waits for what it finds. */
export async function searchTransactions(
  ctx: EdgeE2eContext,
  search: string,
  options: TxSearch,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const { field } = options
  const elements = elementsIn(await device.hierarchy())
  const input = elements.find(({ id }) => id === `${field}.textInput`)
  const clear = elements.find(({ id }) => id === `${field}.clearIcon`)?.bounds
  // An empty field gives its placeholder for its text on some phones, and a
  // tap that clears an empty field does no harm:
  if ((input?.text ?? '') !== '' && clear != null) {
    await tapCenter(device, { bounds: clear })
  }
  await tapUnquoted(device, { id: `${field}.textInput` }, 'the search field')
  await device.inputText({ text: search })
  await waitForFound(ctx, search, options, role)
}

/**
 * Opens the whole list from the wallet's own scene, with the search that is
 * typed there. The keyboard can lie over the button, so its own key closes it.
 * The whole list opens it again and its search field moves up with it, so this
 * waits until that is done: the next step taps by one read.
 */
export async function openWholeList(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.pressKey({ key: 'Enter' })
  await device.waitForAnimationToEnd({})
  await tapUnquoted(device, { text: '^See All$' }, '"See All"')
  let onWallet = false
  const opened = await readScreen(
    device,
    screen => {
      const ids = elementsIn(screen).map(({ id }) => id)
      onWallet = ids.includes(`${WALLET_SEARCH}.textInput`)
      return ids.includes(`${ALL_SEARCH}.textInput`) ? true : undefined
    },
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (opened == null) {
    throw new CheckpointFailure(
      `"See All" did not open the whole list with its search field: ${
        onWallet ? "the wallet's own scene" : 'neither scene'
      } shows one`
    )
  }
  await device.waitForAnimationToEnd({})
}

/** Waits until the list has more payees than one again, as it does with no search. */
export async function waitForWholeList(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  let total = 0
  const passed = await readScreen(
    ctx.device(role),
    screen => {
      total = new Set(txRowsIn(screen)).size
      return total > 1 ? true : undefined
    },
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (passed == null) {
    throw new CheckpointFailure(
      `The transaction list still shows ${total} payees once its search is closed`
    )
  }
}
