import type { EdgeE2eContext } from '../core/context'
import { hierarchyTexts } from '../core/device'

/**
 * The swap processing scene's title. It shows for the whole quote search,
 * while the text under it changes from "Searching for the best exchange
 * rate..." to "Locating a swap is taking longer than usual." after 10 s,
 * and no other scene shows it.
 */
export const QUOTE_SEARCH_TITLE = 'Hang tight'

/**
 * How long the quote search may take: two of the GUI's searches. Each ends
 * within the `noResponseMs` the swap scene passes to `fetchSwapQuotes`
 * (60 s, `src/hooks/swap/useSwapRequestOptions.ts`), and a "to" request no
 * plugin could route is searched again as a "from" one
 * (`SwapProcessingScene`'s fallback). A longer `noResponseMs` needs a
 * longer wait here.
 */
export const QUOTE_SEARCH_MS = 120000

/** The error card's title for every swap failure but insufficient funds. */
export const EXCHANGE_ERROR = 'Exchange Error'

/**
 * Waits for the swap processing scene's quote search to end, then reads
 * the screen once. Answers the "Exchange Error" card's texts, its title and
 * the message under it (the provider's own, for a provider's failure), when
 * the search ended on one, and undefined when it ended anywhere else: on a
 * quote, or on another card. A device error comes through as it is.
 */
export async function endQuoteSearch(
  ctx: EdgeE2eContext,
  role?: string
): Promise<string[] | undefined> {
  const device = ctx.device(role)
  await device.assertNotVisible({
    text: QUOTE_SEARCH_TITLE,
    timeout: QUOTE_SEARCH_MS
  })
  await device.waitForAnimationToEnd({})
  // One read sees a card already on screen, however long the snapshot
  // takes. An iPhone may join the card's title and message in one label:
  const texts = hierarchyTexts(await device.hierarchy())
  const at = texts.findIndex(text => text.includes(EXCHANGE_ERROR))
  return at < 0 ? undefined : texts.slice(at, at + 2)
}
