import type { EdgeE2eContext } from '../core/context'
import { tapFirm } from './tap'
import { waitGone } from './waitGone'
import { buttonNamed } from './walletMenu'

/** The sort modal's title and its rows, by the app's own words. */
const SORT_TITLE = 'Sort Wallets'
const SORT_ROWS = {
  manual: 'Manual sort',
  name: 'Sort by name',
  currencyCode: 'Sort by currency code',
  currencyName: 'Sort by currency name'
}

/** Opens the sort modal from the wallet list's header and takes one of its rows. */
export async function chooseSort(
  ctx: EdgeE2eContext,
  sort: keyof typeof SORT_ROWS,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: 'sortButton' })
  // The rows start with the same words, so a phone is given the whole label:
  await tapFirm(device, buttonNamed(ctx, SORT_ROWS[sort], role))
  await waitGone(ctx, { text: SORT_TITLE }, role)
  await device.waitForAnimationToEnd({})
}
