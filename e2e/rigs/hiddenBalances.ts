import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  type HierarchyNode,
  hierarchyTexts
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import { middle, nodesWhere, readScreen } from './readHierarchy'
import { tapFirm } from './tap'

/** What the app draws in place of an amount while balances are hidden. */
const DOT = '●'
const HIDDEN_AMOUNT = DOT.repeat(4)

/** The balance card of Home and Assets, and its title in each state. */
const CARD = { id: 'balanceCardToggle' }
export const CARD_SHOWN = 'Total Balance'
export const CARD_HIDDEN = 'Unhide Balance'

/** What the card of an empty account says in either state until its rates are there. */
const CARD_LOADING = 'Loading…'
/** How long that may take, which is the wallets' and the rates' time and not the setting's. */
const CARD_LOADS_MS = 60000

/**
 * How the scenes write the balance of an empty wallet: "0 BTC" on the wallet's
 * own scene, and "₿ 0" on a row or a fiat zero, which one pattern covers. A
 * rate has other digits, a price change has a percent sign and the phone's
 * clock has digits before its last, so none is taken for one.
 */
const EMPTY_BALANCES = [
  /^0 [A-Za-z]{2,6}$/,
  /^[^\s\d]{0,3} ?0([.,]00)?( [A-Z]{3})?$/
]

/** Every text of a read, with an iPhone's joined labels taken apart. */
const partsOf = (tree: HierarchyNode): string[] =>
  hierarchyTexts(tree)
    .flatMap(text => text.split(', '))
    .map(text => text.trim())

/** The balances of empty wallets that a read shows. */
const balancesIn = (parts: string[], patterns: RegExp[]): string[] =>
  parts.filter(part => patterns.some(pattern => pattern.test(part)))

/** An element of a screen, by a text it starts with or by its id. */
type Shown = { text: string } | { id: string }

export interface BalanceCheck {
  /** What says, all of it together, that the screen meant is the one that shows. */
  shows: Shown[]
  /** An element of the scene before this one, which may still be fading out. */
  gone?: { id: string }
  /** At least how many hidden amounts the screen has; none for one that leaves them out. */
  hidden?: number
  /** What the screen draws in place of a hidden amount, where that is not dots. */
  mark?: string
  /** Where to look, by an element's id; the whole screen without it. */
  within?: string
  /** How this screen writes a balance, where it has other zeros too. */
  balancePatterns?: RegExp[]
}

/**
 * Waits until a screen is up and shows no balance of the account's empty
 * wallets, and at least as many hidden amounts as it should. A screen in
 * front of another is read with it, on an iPhone, so those behind must hide
 * theirs too.
 */
export async function requireHidden(
  ctx: EdgeE2eContext,
  screen: string,
  {
    shows,
    gone,
    hidden = 0,
    mark = HIDDEN_AMOUNT,
    within,
    balancePatterns = EMPTY_BALANCES
  }: BalanceCheck,
  role?: string
): Promise<void> {
  let wrong = 'it never came up'
  const passed = await readScreen(
    ctx.device(role),
    tree => {
      const all = partsOf(tree)
      const isUp =
        shows.every(shown =>
          'id' in shown
            ? findInHierarchy(tree, shown) != null
            : all.some(part => part.startsWith(shown.text))
        ) &&
        (gone == null || findInHierarchy(tree, gone) == null)
      const part = within == null ? tree : findInHierarchy(tree, { id: within })
      if (!isUp || part == null) return undefined
      const parts = partsOf(part)
      const balances = balancesIn(parts, balancePatterns)
      const marks = parts.filter(text => text.includes(mark)).length
      wrong =
        balances.length > 0
          ? `it shows "${balances.join('", "')}"`
          : `it has ${marks} hidden amounts, fewer than ${hidden}`
      return balances.length === 0 && marks >= hidden ? true : undefined
    },
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (passed == null) {
    throw new CheckpointFailure(
      `${screen} does not keep the balances hidden: ${wrong}`
    )
  }
}

/**
 * Waits until the balance card says that balances are hidden, or shown. It
 * draws each character by itself, and each digit as all ten of them, so no
 * read can tell its amount, only whether it is one.
 */
export async function waitForCard(
  ctx: EdgeE2eContext,
  screen: string,
  isHidden: boolean,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const title = isHidden ? CARD_HIDDEN : CARD_SHOWN
  let said = 'nothing'
  /** Whether the card is as it should be; undefined while it has no balance to show or hide. */
  const judge = (tree: HierarchyNode): boolean | undefined => {
    const bounds = findInHierarchy(tree, CARD)?.bounds
    if (bounds == null) return undefined
    const texts = nodesWhere(
      tree,
      node =>
        middle(node.bounds) > bounds.y &&
        middle(node.bounds) < bounds.y + bounds.height
    ).flatMap(({ text }) => (text == null ? [] : [text]))
    const titled = texts.find(text => text.includes('Balance'))
    const loading = texts.some(text => text.includes(CARD_LOADING))
    const dotted = texts.some(text => text.includes(DOT))
    said = `"${titled ?? ''}" ${
      loading
        ? `over "${CARD_LOADING}", as its wallets or their rates have not loaded`
        : dotted
        ? 'over dots'
        : 'with no dots'
    }`
    if (loading) return undefined
    return titled?.includes(title) === true && dotted === isHidden
  }
  const loaded = await readScreen(device, judge, { limitMs: CARD_LOADS_MS })
  // A toggle may take a moment more to show on a card that has loaded:
  const passed =
    loaded === false
      ? await readScreen(
          device,
          tree => (judge(tree) === true ? true : undefined),
          { limitMs: ELEMENT_TIMEOUT_MS }
        )
      : loaded
  if (passed == null) {
    throw new CheckpointFailure(
      `The balance card of ${screen} says ${said}, not "${title}" ${
        isHidden ? 'over dots' : 'with no dots'
      }`
    )
  }
}

/** Taps the balance card, and waits until it shows the other state. */
export async function toggleCard(
  ctx: EdgeE2eContext,
  screen: string,
  isHidden: boolean,
  role?: string
): Promise<void> {
  await tapFirm(ctx.device(role), CARD)
  await waitForCard(ctx, screen, isHidden, role)
}

/** The label of the wallet's balance in the amount editor of Send. */
const EDITOR_BALANCE = 'Balance'

/** What can stand for a balance: an amount, or the dots in its place. */
const BALANCE_OR_DOTS = /\d|●/

/**
 * Reads what the open amount editor says beside "Balance": the amount or the
 * dots to the right of that label, or what follows it where an iPhone joins the
 * editor's texts into one. The fee is written the same way, and Send itself is
 * read behind the editor, so only what comes after the last such label counts.
 */
export async function readEditorBalance(
  ctx: EdgeE2eContext,
  role?: string
): Promise<string> {
  let seen: string[] = []
  const said = await readScreen(
    ctx.device(role),
    tree => {
      seen = partsOf(tree).filter(part => /balance|^0|●/i.test(part))
      const joined = hierarchyTexts(tree)
        .map(text => text.split(', '))
        .find(parts => parts.slice(0, -1).includes(EDITOR_BALANCE))
      if (joined != null) {
        const next = joined[joined.indexOf(EDITOR_BALANCE) + 1]
        return BALANCE_OR_DOTS.test(next) ? next : undefined
      }
      const nodes = nodesWhere(tree, ({ text = '' }) => text !== '')
      const at = nodes.map(({ text }) => text).lastIndexOf(EDITOR_BALANCE)
      if (at < 0) return undefined
      const label = nodes[at].bounds
      return nodes
        .slice(at + 1)
        .find(
          ({ bounds, text = '' }) =>
            BALANCE_OR_DOTS.test(text) &&
            bounds.x > label.x &&
            middle(bounds) > label.y &&
            middle(bounds) < label.y + label.height
        )?.text
    },
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (said == null) {
    throw new CheckpointFailure(
      `The amount editor did not come up with its "${EDITOR_BALANCE}"; near it, it shows: ${seen.join(
        ' | '
      )}`
    )
  }
  return said
}

/** Whether what stands for a balance gives an amount away. */
export const tellsAmount = (said: string): boolean => /\d/.test(said)
