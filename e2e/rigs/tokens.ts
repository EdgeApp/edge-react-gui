import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  hierarchyTexts,
  stepPassed
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import {
  type Bounds,
  elementsIn,
  isTyped,
  MISTYPED,
  type ReadElement,
  readScreen,
  type ReadTiming,
  samePlace
} from './readHierarchy'
import { tapCenter, tapFirm } from './tap'
import { waitGone } from './waitGone'
import type { NamedWallet } from './walletList'
import {
  buttonNamed,
  chooseInMenu,
  literal,
  namedRow,
  openWalletMenu
} from './walletMenu'

/** What the Add / Edit Tokens scene says under the wallet's name. */
export const MANAGE_TOKENS_TEXT = 'Select tokens to display in wallet:'

/** The scene's search, the one field of these scenes the app gives a `testID`. */
const SEARCH_INPUT = 'manageTokensSearch.textInput'
const SEARCH_CLEAR = 'manageTokensSearch.clearIcon'

/** A token's row on the Add / Edit Tokens scene, by its code and its name. */
export const tokenRow = (
  currencyCode: string,
  displayName: string
): ElementSelector => ({
  id: literal(`manageTokensRow.${currencyCode}.${displayName}`)
})

/**
 * Opens a wallet's Add / Edit Tokens scene from its menu on the wallet list.
 * The wallet is the chain's own, such as My Ether, and not one of its tokens.
 */
export async function openManageTokens(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  role?: string
): Promise<void> {
  await openWalletMenu(ctx, wallet.name, wallet.code, role)
  await chooseInMenu(ctx, 'manageTokens', role)
  await ctx.device(role).assertVisible({
    text: MANAGE_TOKENS_TEXT,
    timeout: ELEMENT_TIMEOUT_MS
  })
}

/**
 * Types a search into the Add / Edit Tokens scene, once its field holds it,
 * and puts the keyboard away with the field's own Search key.
 */
export async function searchTokens(
  ctx: EdgeE2eContext,
  search: string,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: SEARCH_INPUT })
  await device.inputText({ text: search })
  let held: string | undefined
  const typed = await readScreen(
    device,
    screen => {
      held = elementsIn(screen).find(({ id }) => id === SEARCH_INPUT)?.text
      return isTyped(held, search) ? true : undefined
    },
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (typed == null) {
    throw new CheckpointFailure(
      held == null
        ? `The token search was not on the screen once "${search}" was typed`
        : `The token search held "${held}", not "${search}": ${MISTYPED}`
    )
  }
  await device.pressKey({ key: 'Enter' })
}

/** Empties the Add / Edit Tokens scene's search, so that it lists every token again. */
export async function clearTokenSearch(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await tapFirm(ctx.device(role), { id: SEARCH_CLEAR })
}

/**
 * Saves the Add / Edit Tokens scene's changes, which takes the app back to
 * the scene it came from.
 */
export async function saveTokens(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await tapFirm(ctx.device(role), buttonNamed(ctx, 'Save', role))
  await waitGone(ctx, { text: MANAGE_TOKENS_TEXT }, role)
}

/** The title of the warning before an account's first token on a chain. */
export const tokenTermsTitle = (currencyCode: string): string =>
  `${currencyCode} Needed to Send Tokens`

/** The warning's agreement, and the button that only comes once it is given. */
const TERMS_AGREE = 'I understand and agree to the terms'
const TERMS_CONFIRM = 'Confirm & Finish'

/**
 * Agrees to that warning, which has no cancel: its agreement, then the
 * button it fades in. The warning is taller than some screens, so each is
 * scrolled to first. The agreement is a toggle, so it is tapped only while
 * it is off, which the button's absence tells.
 */
export async function agreeToTokenTerms(
  ctx: EdgeE2eContext,
  currencyCode: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const title = tokenTermsTitle(currencyCode)
  await device.assertVisible({ text: title, timeout: ELEMENT_TIMEOUT_MS })
  await device.scrollUntilVisible({
    element: { text: TERMS_AGREE },
    direction: 'DOWN'
  })
  const agreed = hierarchyTexts(await device.hierarchy()).some(text =>
    text.includes(TERMS_CONFIRM)
  )
  if (!agreed) await tapFirm(device, { text: TERMS_AGREE })
  await device.scrollUntilVisible({
    element: { text: TERMS_CONFIRM },
    direction: 'DOWN'
  })
  await tapFirm(device, { text: TERMS_CONFIRM })
  await waitGone(ctx, { text: title }, role)
}

/** What the Add Token scene's fields hold, from the top. */
export interface TokenForm {
  contractAddress: string
  currencyCode: string
  displayName: string
  decimals: string
}

const FORM_KEYS: Array<keyof TokenForm> = [
  'contractAddress',
  'currencyCode',
  'displayName',
  'decimals'
]

/** What every text input of the app ends its id with, named or not. */
const INPUT_SUFFIX = '.textInput'
/** What an iPhone's read calls a field of one line. */
const IOS_FIELD = 'TextField'

type Placed = ReadElement & { bounds: Bounds }

/**
 * The Add Token scene's inputs in one read, from the top. The app gives none
 * of them a `testID` (EditTokenScene's `FilledTextInput`s), so nothing names
 * one: they are told apart by their order alone, which the scene fixes, with
 * the contract address first. An iPhone may list such an input with no id at
 * all (see `isField` in `createWallet.ts`). The search of the scene behind is
 * left out, since an iPhone can still list it.
 *
 * This holds for a chain whose token is one contract address, as every EVM
 * chain's is, and stays right once the scene names its fields.
 */
function formFields(platform: string, elements: ReadElement[]): Placed[] {
  return elements
    .filter((element): element is Placed => element.bounds != null)
    .filter(
      ({ id = '', type = '' }) =>
        (id.endsWith(INPUT_SUFFIX) && id !== SEARCH_INPUT) ||
        (platform === 'ios' && id === '' && type === IOS_FIELD)
    )
    .sort((a, b) => a.bounds.y - b.bounds.y)
}

const formOf = (fields: Placed[]): TokenForm => {
  const [contractAddress, currencyCode, displayName, decimals] = fields.map(
    ({ text = '' }) => text
  )
  return { contractAddress, currencyCode, displayName, decimals }
}

/**
 * Waits until the Add Token scene's fields hold what is expected of them,
 * and answers all four. A contract address is compared without its case. A
 * field that is not named may hold anything.
 */
export async function waitForTokenForm(
  ctx: EdgeE2eContext,
  expected: Partial<TokenForm>,
  role?: string,
  opts: ReadTiming & { waitMs?: number } = {}
): Promise<TokenForm> {
  const { waitMs = ELEMENT_TIMEOUT_MS, ...timing } = opts
  const platform = ctx.platform(role)
  let count = 0
  let last: TokenForm | undefined
  const form = await readScreen(
    ctx.device(role),
    screen => {
      const fields = formFields(platform, elementsIn(screen))
      count = fields.length
      if (count !== FORM_KEYS.length) return undefined
      const shown = formOf(fields)
      last = shown
      const fits = FORM_KEYS.every(key => {
        const want = expected[key]
        if (want == null) return true
        return key === 'contractAddress'
          ? isTyped(shown[key], want)
          : shown[key] === want
      })
      return fits ? shown : undefined
    },
    { ...timing, limitMs: waitMs }
  )
  if (form != null) return form
  if (last == null) {
    throw new CheckpointFailure(
      `The Add Token scene showed ${count} text fields, not its ${FORM_KEYS.length}`
    )
  }
  const said = FORM_KEYS.map(key => `${key} "${last?.[key]}"`).join(', ')
  throw new CheckpointFailure(
    `The Add Token scene's fields never held ${JSON.stringify(
      expected
    )}; they held ${said}`
  )
}

/**
 * Types a contract address into the Add Token scene's first field, once the
 * scene has come to rest, and puts the keyboard away once the field holds it.
 * The tap goes to the middle of the input itself, never to its label, which
 * does not move the focus on an iPhone.
 *
 * The last character is typed by itself, so that the app's lookup of the
 * token starts from the whole address and not from one that was still being
 * typed.
 */
export async function typeContractAddress(
  ctx: EdgeE2eContext,
  address: string,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  const platform = ctx.platform(role)
  let seen: Bounds | undefined
  const field = await readScreen(
    device,
    screen => {
      const fields = formFields(platform, elementsIn(screen))
      if (fields.length !== FORM_KEYS.length) return undefined
      const before = seen
      seen = fields[0].bounds
      return before != null && samePlace(before, seen) ? fields[0] : undefined
    },
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (field == null) {
    throw new CheckpointFailure(
      seen == null
        ? `The Add Token scene did not show its ${FORM_KEYS.length} text fields`
        : "The Add Token scene's fields never came to rest, so nothing was typed"
    )
  }
  await tapCenter(device, field)
  await device.inputText({ text: address.slice(0, -1) })
  await device.inputText({ text: address.slice(-1) })
  await waitForTokenForm(ctx, { contractAddress: address }, role, timing)
  await device.pressKey({ key: 'Enter' })
}

/** An option only a token's menu has, where a wallet's has Wallet Settings. */
const TOKEN_MENU_ID = 'walletListMenu.goToParent'
/** How many long presses may open no menu before that is a failure. */
const ROW_PRESSES = 3

/**
 * Opens the menu of a token's row on the wallet list with a long press.
 * `openWalletMenu` cannot: it knows an open menu by Wallet Settings, which a
 * token's menu lacks. A press that opened no menu is logged and made again,
 * as there.
 *
 * It scrolls only until the row is on the screen, so it is for a list short
 * enough that the row then lies clear of the search and the cards on the
 * list's foot.
 */
export async function openTokenMenu(
  ctx: EdgeE2eContext,
  token: NamedWallet,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const row = namedRow(token.name, token.code)
  await device.scrollUntilVisible({
    element: row,
    direction: 'DOWN',
    timeout: ELEMENT_TIMEOUT_MS
  })
  for (let missed = 0; missed < ROW_PRESSES; ) {
    await device.longPressOn({ ...row, timeout: ELEMENT_TIMEOUT_MS })
    const opened = await stepPassed(
      async () =>
        await device.assertVisible({
          id: TOKEN_MENU_ID,
          timeout: ELEMENT_TIMEOUT_MS
        })
    )
    if (opened) return
    ctx.log(`${row.id}: long press ${++missed} opened no token menu`)
  }
  throw new CheckpointFailure(
    `The token menu of ${row.id} did not open after ${ROW_PRESSES} long presses`
  )
}
