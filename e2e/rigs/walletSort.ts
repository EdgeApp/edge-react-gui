import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  type HierarchyNode
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import { type Bounds, elementsIn, middle, readScreen } from './readHierarchy'
import { tapFirm } from './tap'
import { waitGone } from './waitGone'
import { buttonNamed, ROW_PREFIX } from './walletMenu'

/** The sort modal's title and its rows, by the app's own words. */
const SORT_TITLE = 'Sort Wallets'
const SORT_ROWS = {
  manual: 'Manual sort',
  name: 'Sort by name',
  currencyCode: 'Sort by currency code',
  currencyName: 'Sort by currency name'
}

/** Leaves the list that is sorted by hand. */
const DONE = 'Done'

/**
 * Where a row's drag handle is, as a share of the way from the screen's edge to
 * the row's texts: the handle, which has neither a text nor an id, is the first
 * of the two icons there (`WalletListSortableRow`).
 */
const HANDLE_SHARE = 0.3
/** How long the handle is held before it moves, and how long the move takes. */
const HOLD_MS = 500
const DRAG_MS = 1500
/** How far past the other row's middle the finger goes, in row heights. */
const PAST_ROW = 0.25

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

/** A wallet's name on the list that is sorted by hand, and where it is. */
interface NamedPlace {
  name: string
  bounds: Bounds
}

/** The names that one read has, with their places, from the top. */
function placesIn(tree: HierarchyNode, names: string[]): NamedPlace[] {
  return names
    .flatMap(name => {
      const bounds = findInHierarchy(tree, { text: name })?.bounds
      return bounds == null ? [] : [{ name, bounds }]
    })
    .sort((a, b) => middle(a.bounds) - middle(b.bounds))
}

const namesOf = (places: NamedPlace[]): string =>
  places.length === 0 ? 'no wallet' : places.map(({ name }) => name).join(', ')

/**
 * On the list that is sorted by hand, drags the wallet named first below the
 * one after it, waits until the list has them so, and leaves it. `names` are
 * the account's wallets from the top.
 *
 * "Done" shows while the list before is still fading out, with the same names
 * in its own order, so the drag is placed only by a read with none of its rows.
 */
export async function dragFirstBelowSecond(
  ctx: EdgeE2eContext,
  names: string[],
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    ...buttonNamed(ctx, DONE, role),
    timeout: ELEMENT_TIMEOUT_MS
  })
  let places: NamedPlace[] = []
  let fading = false
  const standing = await readScreen(
    device,
    screen => {
      places = placesIn(screen, names)
      fading = elementsIn(screen).some(({ id = '' }) =>
        id.startsWith(ROW_PREFIX)
      )
      return !fading && namesOf(places) === names.join(', ')
        ? places
        : undefined
    },
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (standing == null) {
    throw new CheckpointFailure(
      `The list that is sorted by hand did not come up with ${names.join(
        ', '
      )}: it has ${namesOf(places)}${
        fading ? ', and the rows of the list before it' : ''
      }`
    )
  }
  const [{ bounds: first }, { bounds: second }] = standing
  const x = Math.round(first.x * HANDLE_SHARE)
  const height = middle(second) - middle(first)
  await device.dragAndDrop({
    from: { point: `${x}, ${Math.round(middle(first))}` },
    to: { point: `${x}, ${Math.round(middle(second) + height * PAST_ROW)}` },
    holdDuration: HOLD_MS,
    duration: DRAG_MS
  })
  const wanted = [names[1], names[0], ...names.slice(2)].join(', ')
  const passed = await readScreen(
    device,
    screen => {
      places = placesIn(screen, names)
      return namesOf(places) === wanted ? true : undefined
    },
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (passed == null) {
    throw new CheckpointFailure(
      `After ${names[0]} was dragged below ${
        names[1]
      }, the list that is sorted by hand has ${namesOf(places)}`
    )
  }
  await tapFirm(device, buttonNamed(ctx, DONE, role))
  await device.waitForAnimationToEnd({})
}
