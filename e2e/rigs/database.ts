import { type DatabaseDamage, databaseLinkOf } from '../core/appLinks'
import type { EdgeE2eContext, WorldAccount } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  type HierarchyNode,
  hierarchyTexts
} from '../core/device'
import { CheckpointFailure } from '../core/result'
import {
  cliRequirePlugins,
  cliSettledTransactions,
  PHONE_SYNC_MS
} from './edgeCli'
import { isClearOfTabs } from './home'
import { launchCleared } from './launch'
import { openAppLink } from './links'
import { signInWithPassword } from './login'
import { dismissModals } from './modals'
import { goBack, openAssets } from './navigation'
import {
  type Bounds,
  elementsIn,
  fieldSaid,
  type ReadElement,
  readScreen,
  type ReadTiming,
  screenOf
} from './readHierarchy'
import { relaunchToPin, typePin } from './savedAccounts'
import { logOutToPin } from './securitySettings'
import { setSwitch } from './settings'
import { openSettings, openSideMenu } from './sideMenu'
import { tapCenter, tapFirm } from './tap'
import { editTxNotes, openTxDetails, readTxDetails, txRowId } from './txDetails'
import { waitGone } from './waitGone'
import { type NamedWallet, walletRowId } from './walletList'
import {
  buttonNamed,
  CARD_PREFIX,
  chooseInMenu,
  openWallet,
  openWalletMenu,
  waitForRows
} from './walletMenu'

/**
 * How long a phone has to list a standing wallet's whole history, which its
 * engine reads from the chain's own servers: as long as the standing-keys
 * scenario gives it.
 */
const HISTORY_MS = 2 * PHONE_SYNC_MS

/** How long a relaunched app has to list what it already holds. */
export const RELAUNCHED_MS = 2 * ELEMENT_TIMEOUT_MS

/** The note the scenarios write, and later find again. */
export const DATABASE_NOTE = 'Database note'

/** The Settings row that hides small receives, on by default. */
const HIDE_SPAM = 'Hide spam transactions'
/** The header of a wallet's newest transactions, which has the link at its end. */
const RECENT = 'Recent Transactions'
const SEE_ALL = 'See All'
/** The search field over the foot of the wallet's own scene. */
const WALLET_SEARCH = 'TransactionListScene-SearchFooter'
/**
 * Where on the screen, from its top, a stroke down the wallet's scene starts
 * and ends, and how long it takes: short and slow, so that the scene cannot
 * run past the header between two reads.
 */
const STROKE_SHARES = [0.6, 0.35]
const STROKE_MS = 800
/**
 * Where it runs, from the screen's left side: in the margin beside the cards,
 * since the price chart takes a touch and stops the scene from scrolling.
 */
const STROKE_SIDE = 0.04
/** How many strokes may leave the header covered before that is a failure. */
const HEADER_STROKES = 12
const RESYNC = 'Resync'
/** A balance of nothing, or one not known yet. */
const NO_BALANCE = /^[0.,]+$/
/** The search field at the foot of the whole transaction list. */
const SEARCH = 'TransactionListScene2-SearchFooter'
const NO_RESULT = 'Search returned no results'
/** The database link's notice: its title, what it says, and its button. */
const NOTICE_TITLE = 'Database test'
const DATABASE_ANSWER = /Database files: (\d+), damaged: (\d+)/
/** What the core answers while a logout has not closed the database yet. */
const NOT_CLOSED = 'An account database is still open'
/** The title of the notice over an error of the core's, such as that one. */
const FAILED_TITLE = 'Database test failed'
/** How often a link is opened while the core answers that; each takes seconds. */
const LINK_TRIES = 8
const OK = 'OK'

/**
 * A chain whose stored wallet a scenario reads. A stack has no partner keys, so
 * the chain must list its history without one, which Etherscan's chains do not.
 * The wallet's history must fit on one screen of the phone (`waitForRowCount`):
 * once it has outgrown that, store another key.
 */
export interface StandingChain {
  walletType: string
  pluginId: string
  /** The code the wallet's row shows. */
  code: string
  /** The sign before the row's balance. */
  symbol: string
}
export const STANDING_BITCOIN: StandingChain = {
  walletType: 'wallet:bitcoin',
  pluginId: 'bitcoin',
  code: 'BTC',
  symbol: '₿'
}
/** Account-based, with a history its own explorer answers without a key. */
export const STANDING_ZKSYNC: StandingChain = {
  walletType: 'wallet:zksync',
  pluginId: 'zksync',
  code: 'ETH',
  symbol: 'Ξ'
}

/** An account the rig signs in to by password, then by PIN. */
type Account = Pick<WorldAccount, 'username' | 'password'> & { pin: string }

/** A stored wallet in a fresh account, and how many transactions it has. */
export interface StandingHistory {
  account: Account
  wallet: NamedWallet
  walletId: string
  rows: number
}

/** Makes the account, which the CLI stays signed in to, and counts with it. */
export async function standingHistory(
  ctx: EdgeE2eContext,
  chain: StandingChain
): Promise<StandingHistory> {
  const account = await ctx.freshAccount()
  await cliRequirePlugins(ctx, [chain.pluginId])
  const { name, transactions, walletId } = await ctx.standingKeys(
    chain.walletType
  )
  const rows = await cliSettledTransactions(ctx, walletId, transactions)
  return { account, wallet: { name, code: chain.code }, walletId, rows }
}

/**
 * The places of the transaction rows one read lists, from the top. An iPhone
 * can list a row twice, as an element and its own child, so rows at one
 * height are one. No caller may quote a row's id: it names the wallet's real
 * counterparty.
 */
export function txRowPlaces(elements: ReadElement[]): Bounds[] {
  const places: Bounds[] = []
  for (const { id, bounds } of elements) {
    if (bounds == null || id?.startsWith(txRowId('')) !== true) continue
    if (!places.some(place => place.y === bounds.y)) places.push(bounds)
  }
  return places.sort((a, b) => a.y - b.y)
}

/**
 * Signs in to the account on an emptied app and shows every transaction,
 * since the app hides small receives by default. It ends on the wallet list.
 */
export async function signInShowingAll(
  ctx: EdgeE2eContext,
  account: Account,
  wallet: NamedWallet,
  role?: string
): Promise<void> {
  await launchCleared(ctx, role)
  await signInWithPassword(ctx, account, role)
  await dismissModals(ctx, role)
  await openSideMenu(ctx, role)
  await openSettings(ctx, role)
  await setSwitch(ctx.device(role), HIDE_SPAM, false)
  await goBack(ctx, role)
  await toWalletList(ctx, wallet, role)
}

/** Opens the wallet list, and waits for the wallet's row. */
export async function toWalletList(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  role?: string
): Promise<void> {
  await openAssets(ctx, role)
  await waitForRows(ctx, { listed: [wallet] }, role, { waitMs: PHONE_SYNC_MS })
}

/** Whether an element lies over the foot of the wallet's own scene. */
const coversFoot = (id: string): boolean =>
  id === WALLET_SEARCH || id.startsWith(CARD_PREFIX)

/**
 * Whether the header of the newest transactions is clear of the scene's foot.
 * The link at its end shows once the wallet has listed a transaction, and the
 * header always.
 */
const isHeaderClear = (screen: HierarchyNode): boolean =>
  (isClearOfTabs(screen, SEE_ALL, coversFoot) ??
    isClearOfTabs(screen, RECENT, coversFoot)) === true

/** Whether a read lists the tabs, without which nothing is told clear of them. */
const showsTabs = (screen: HierarchyNode): boolean =>
  findInHierarchy(screen, { text: 'Home' }) != null

/**
 * Goes down the wallet's own scene until that header is clear, and no further,
 * and answers the read that shows so. While no tabs show, as under a system
 * prompt, it waits up to the limit and makes no stroke.
 */
async function goToHeader(
  device: EdgeDevice,
  limits: ReadTiming & { limitMs: number }
): Promise<HierarchyNode> {
  const { width, height } = await screenOf(device)
  const [startY, endY] = STROKE_SHARES.map(share => Math.round(height * share))
  const x = Math.round(width * STROKE_SIDE)
  for (let strokes = 0; ; ++strokes) {
    const screen = await readScreen(
      device,
      screen => (showsTabs(screen) ? screen : undefined),
      limits
    )
    if (screen == null) {
      throw new CheckpointFailure(
        `No tabs showed under the wallet's scene for ${
          limits.limitMs / 1000
        } s: the app left the scene, or something covers it`
      )
    }
    if (isHeaderClear(screen)) return screen
    if (strokes >= HEADER_STROKES) break
    await device.swipe({
      startX: x,
      startY,
      endX: x,
      endY,
      duration: STROKE_MS
    })
    await device.waitForAnimationToEnd({})
  }
  throw new CheckpointFailure(
    `The wallet's "${RECENT}" did not come clear of the foot of its scene in ${HEADER_STROKES} strokes`
  )
}

/**
 * From the wallet list, opens the wallet and then its whole transaction list.
 * The wallet's own scene shows only the newest five, under its cards. The
 * limit is for its first transaction to show, once their header is in view, and
 * for each wait for tabs that do not show.
 */
export async function openHistory(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  role?: string,
  opts: ReadTiming & { limitMs?: number } = {}
): Promise<void> {
  const { limitMs = HISTORY_MS, ...timing } = opts
  const device = ctx.device(role)
  await openWallet(ctx, wallet, role)
  await goToHeader(device, { ...timing, limitMs })
  const listed = await readScreen(
    device,
    async screen => {
      // A card that loads late above the header can push it down again:
      if (!showsTabs(screen) || !isHeaderClear(screen)) {
        screen = await goToHeader(device, { ...timing, limitMs })
      }
      return isClearOfTabs(screen, SEE_ALL, coversFoot)
    },
    { ...timing, limitMs }
  )
  if (listed == null) {
    throw new CheckpointFailure(
      `The wallet listed no transaction within ${limitMs / 1000} s`
    )
  }
  await tapFirm(device, buttonNamed(ctx, SEE_ALL, role))
  // The wallet's scene has the same rows, but not this field:
  const opened = await readScreen(
    device,
    screen =>
      findInHierarchy(screen, { id: `${SEARCH}.textInput` }) != null
        ? true
        : undefined,
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (opened == null) {
    throw new CheckpointFailure(
      `The whole transaction list did not open after a tap on "${SEE_ALL}"`
    )
  }
  await device.waitForAnimationToEnd({})
}

/** From the whole list, back to the wallet list. */
export async function leaveHistory(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await goBack(ctx, role)
  await goBack(ctx, role)
}

/**
 * Waits until the whole list shows exactly `count` rows. It never scrolls, and
 * Android lists no row below the fold, so they must fit on one screen. A
 * failure gives the last count, and says when the rows filled the screen.
 */
export async function waitForRowCount(
  ctx: EdgeE2eContext,
  count: number,
  role?: string,
  opts: ReadTiming & { limitMs?: number } = {}
): Promise<void> {
  const { limitMs = HISTORY_MS, ...timing } = opts
  let last = 0
  let isFull = false
  const found = await readScreen(
    ctx.device(role),
    screen => {
      const places = txRowPlaces(elementsIn(screen))
      last = places.length
      const foot = findInHierarchy(screen, { id: `${SEARCH}.textInput` })
      const lowest = places[last - 1]
      isFull =
        foot?.bounds != null &&
        lowest != null &&
        lowest.y + 2 * lowest.height > foot.bounds.y
      return last === count ? true : undefined
    },
    { ...timing, limitMs }
  )
  if (found != null) return
  throw new CheckpointFailure(
    `The transaction list showed ${last} rows after ${Math.round(
      limitMs / 1000
    )} s, not ${count}${
      isFull && last < count
        ? '. They fill the screen, so the wallet may have outgrown it'
        : ''
    }`
  )
}

/**
 * The balance a wallet's row says, without its sign, or undefined when the row
 * is not on the screen or says none. An iPhone joins the row's texts into one.
 */
export function balanceIn(
  screen: HierarchyNode,
  wallet: NamedWallet,
  { symbol }: Pick<StandingChain, 'symbol'>
): string | undefined {
  const row = findInHierarchy(screen, {
    id: walletRowId(wallet.name, wallet.code)
  })
  if (row == null) return undefined
  for (const text of hierarchyTexts(row)) {
    const [, after] = text.split(symbol)
    const amount = /^\d+(?:[.,]\d+)*/.exec(after?.trim() ?? '')
    if (amount != null) return amount[0]
  }
}

/**
 * Reads the wallet's balance from its row on the wallet list, once two reads
 * in a row agree. The row says 0 until the engine reports a balance, so a zero
 * counts only once the time is up. It is the wallet's real one: compare it,
 * and never quote it.
 */
export async function readBalance(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  chain: StandingChain,
  role?: string,
  timing: ReadTiming = {}
): Promise<string> {
  let last: string | undefined
  const balance = await readScreen(
    ctx.device(role),
    screen => {
      const shown = balanceIn(screen, wallet, chain)
      const settled = shown != null && shown === last && !NO_BALANCE.test(shown)
      last = shown
      return settled ? shown : undefined
    },
    { ...timing, limitMs: PHONE_SYNC_MS }
  )
  if (balance != null) return balance
  if (last == null || !NO_BALANCE.test(last))
    throw new CheckpointFailure("The wallet's row showed no settled balance")
  // Then the comparison proves little, which the run should say:
  ctx.log('The standing wallet holds nothing')
  return last
}

/** Waits until the wallet's row says `balance`. A failure quotes neither. */
export async function requireBalance(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  chain: StandingChain,
  balance: string,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  let shown: string | undefined
  const found = await readScreen(
    ctx.device(role),
    screen => {
      shown = balanceIn(screen, wallet, chain)
      return shown === balance ? true : undefined
    },
    { ...timing, limitMs: HISTORY_MS }
  )
  if (found == null)
    throw new CheckpointFailure(
      shown == null
        ? "The wallet's row shows no balance"
        : "The wallet's row shows another balance than before"
    )
}

/** Opens the newest transaction's details from the whole list. */
async function openNewest(ctx: EdgeE2eContext, role?: string): Promise<void> {
  const device = ctx.device(role)
  const bounds = await readScreen(
    device,
    screen => txRowPlaces(elementsIn(screen))[0],
    { limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (bounds == null)
    throw new CheckpointFailure('The transaction list showed no row to open')
  await openTxDetails(
    ctx,
    async () => {
      await tapCenter(device, { bounds })
    },
    role
  )
}

/** Writes the note on the newest transaction, and goes back to the list. */
export async function noteNewest(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await openNewest(ctx, role)
  await editTxNotes(ctx, DATABASE_NOTE, role, { startsEmpty: true })
  await goBack(ctx, role)
}

/** Checks that the newest transaction has the note, and goes back to the list. */
export async function requireNote(
  ctx: EdgeE2eContext,
  when: string,
  role?: string
): Promise<void> {
  await openNewest(ctx, role)
  const { notes } = await readTxDetails(ctx, role, {
    want: { notes: DATABASE_NOTE }
  })
  if (notes !== DATABASE_NOTE) {
    // Whatever it shows instead is the wallet's own, so it goes unquoted:
    throw new CheckpointFailure(
      `The newest transaction does not show the note "${DATABASE_NOTE}" ${when}`
    )
  }
  await goBack(ctx, role)
}

/** Searches the whole list for the note, which one transaction has, and leaves the search. */
export async function searchForNote(
  ctx: EdgeE2eContext,
  rows: number,
  role?: string,
  timing: ReadTiming = {}
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { id: `${SEARCH}.textInput` })
  // Android's search field loses letters typed faster than a person types them
  // (EdgeApp/edge-react-gui#6396), so they go in one at a time there, a space
  // with the letter after it:
  const parts =
    ctx.platform(role) === 'android'
      ? DATABASE_NOTE.match(/ ?\S/g) ?? []
      : [DATABASE_NOTE]
  for (const text of parts) await device.inputText({ text })
  try {
    await waitForRowCount(ctx, 1, role, {
      ...timing,
      limitMs: 2 * ELEMENT_TIMEOUT_MS
    })
  } catch (error: unknown) {
    if (!(error instanceof CheckpointFailure)) throw error
    // The scenario's own text and the app's own words, never a row's:
    const screen = await device.hierarchy()
    const held = findInHierarchy(screen, { id: `${SEARCH}.textInput` })?.text
    const none = findInHierarchy(screen, { text: NO_RESULT }) != null
    throw new CheckpointFailure(
      `${error.message}: ${fieldSaid(held, DATABASE_NOTE)}, and the app ${
        none ? 'says' : 'does not say'
      } "${NO_RESULT}"`
    )
  }
  // An iPhone's search ends with Cancel, and Android's with a back arrow:
  const leave = ctx.platform(role) === 'ios' ? 'cancelButton' : 'doneButton'
  await tapFirm(device, { id: `${SEARCH}.${leave}` })
  await waitForRowCount(ctx, rows, role, {
    ...timing,
    limitMs: 2 * ELEMENT_TIMEOUT_MS
  })
}

/** Stops the app, starts it and signs in by PIN, up to the wallet list. */
export async function relaunchAndSignIn(
  ctx: EdgeE2eContext,
  account: Account,
  wallet: NamedWallet,
  role?: string
): Promise<void> {
  await relaunchToPin(ctx, account.username, role)
  await signInByPin(ctx, account, wallet, role)
}

/** From the PIN login screen, signs in and opens the wallet list. */
export async function signInByPin(
  ctx: EdgeE2eContext,
  account: Account,
  wallet: NamedWallet,
  role?: string
): Promise<void> {
  await typePin(ctx, account.pin, role)
  await dismissModals(ctx, role)
  await toWalletList(ctx, wallet, role)
}

/** From the wallet list, resyncs the wallet by its menu. */
export async function resyncWallet(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await openWalletMenu(ctx, wallet.name, wallet.code, role)
  await chooseInMenu(ctx, 'resync', role)
  await device.assertVisible({
    text: 'Are you sure you want to resync',
    timeout: ELEMENT_TIMEOUT_MS
  })
  await tapFirm(device, buttonNamed(ctx, RESYNC, role))
  await device.waitForAnimationToEnd({})
}

/** What to keep of the notice that answers a database link. */
interface NoticeProof {
  /** The checkpoint taken while the notice is up. */
  checkpoint?: string
  /** The video of the notice coming and going. */
  video?: string
}

/**
 * Logs out, and has the app damage its account databases, or only `check`
 * them. Fails unless it finds one account file, `marked` or not. A logout
 * closes the database in the background, so while the core refuses for one
 * still open, the link is opened again. It ends on the PIN login screen, once
 * the notice has gone.
 */
export async function visitDatabaseLink(
  ctx: EdgeE2eContext,
  account: Account,
  damage: DatabaseDamage,
  marked: number,
  role?: string,
  proof: NoticeProof = {}
): Promise<void> {
  // Before the recording, which must show no wallet:
  await logOutToPin(ctx, account.username, role)

  const visit = async (): Promise<void> => {
    const device = ctx.device(role)
    const closeNotice = async (title: string): Promise<void> => {
      await tapFirm(device, buttonNamed(ctx, OK, role))
      await waitGone(ctx, { text: title }, role)
    }
    let texts: string[] = []
    let answer: RegExpExecArray | undefined
    for (let tries = 1; ; ++tries) {
      await openAppLink(ctx, databaseLinkOf(damage), NOTICE_TITLE, role)
      const said = await readScreen(
        device,
        screen => {
          texts = hierarchyTexts(screen)
          return (
            texts.map(text => DATABASE_ANSWER.exec(text)).find(Boolean) ??
            texts.find(text => text.includes(NOT_CLOSED))
          )
        },
        { limitMs: 2 * ELEMENT_TIMEOUT_MS }
      )
      if (typeof said !== 'string') {
        answer = said
        break
      }
      if (tries >= LINK_TRIES) break
      await closeNotice(FAILED_TITLE)
    }
    if (answer == null) {
      // The login screen holds nothing of the wallet's, so it may be quoted:
      throw new CheckpointFailure(
        `The database link "${damage}" gave no answer; the screen showed ${texts.join(
          ' | '
        )}`
      )
    }
    if (Number(answer[1]) !== 1 || Number(answer[2]) !== marked) {
      throw new CheckpointFailure(
        `The database link "${damage}" answered "${answer[0]}", not 1 file and ${marked} damaged`
      )
    }
    if (proof.checkpoint != null) {
      await ctx.checkpoint(proof.checkpoint, { on: role })
    }
    await closeNotice(NOTICE_TITLE)
  }

  if (proof.video == null) await visit()
  else await ctx.recordScreen(role ?? 'phone', proof.video, visit)
}
