import { walletConnectLinkOf } from '../core/appLinks'
import type { EdgeE2eContext } from '../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  hierarchyTexts
} from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'
import { accessLines, appRequests } from '../core/serverChecks'
import { newPairingLink } from './dapp'
import { launchCleared, WELCOME_TEXT } from './launch'
import { closeErrorDropdown, openAppLink } from './links'
import { outlast } from './outlast'
import { pollUntil, type WaitClock } from './pollUntil'
import { noBounds, notInHierarchy, tapFirm, tapOneOf } from './tap'

/** The secret of the testing project that holds the app's WalletConnect project id. */
export const PROJECT_ID_SECRET = 'WALLETCONNECT_PROJECT_ID'

/** The stack's document of the keys its info server hands the app. */
const KEYS_DB = 'info_keys'
const KEYS_DOC = 'edge'

/** The issue the first pairing fails on, once the app has been open a while. */
export const FIRST_PAIRING_ISSUE = 'edge-react-gui issue 6422'

/** What the app says when no proposal comes (`initSession`'s 20 s). */
const PAIRING_TIMEOUT = 'Timeout of 20000ms exceeded'

/** The app gives a pairing 20 s, plus 5 for the picker or the error to show. */
export const PICKER_MS = 25000

/** The request the app fetches its keys with, signed or not. */
const KEYS_PATH = '/v1/infoRollup/edge'

/** How long a launch may take to ask for its keys: it first asks to be attested. */
const KEYS_MS = 30000

/** How long after its answer the keys are surely on the phone's disk. */
const KEYS_SAVE_MS = 5000

/** How long the rig tries to take the project id out again, and how often. */
const FORGET_ID_MS = 180000
const FORGET_ID_PAUSE_MS = 5000

const LOOK_MS = 1000

/** The title of the wallet picker (`select_wallet`), which the scenes under it lack. */
export const PICKER_TITLE = 'Select Wallet'

/** How long a confirming slide takes: slow, as a finger's. */
const SLIDE_MS = 1200

const SLIDER = 'confirmSliderThumb'

interface KeysDoc {
  _id: string
  layers?: Array<{ keys?: Record<string, unknown> }>
  [field: string]: unknown
}

/** A fresh read of the app's keys. */
async function readKeys(
  ctx: EdgeE2eContext
): Promise<KeysDoc & Required<Pick<KeysDoc, 'layers'>>> {
  const docs = (await ctx.stack.control.find(KEYS_DB, {
    _id: KEYS_DOC
  })) as KeysDoc[]
  const doc = docs.find(({ _id }) => _id === KEYS_DOC)
  if (doc?.layers == null)
    throw new HarnessError(`The stack has no ${KEYS_DB} for the app`)
  return { ...doc, layers: doc.layers }
}

/** Changes the keys in every layer of what `readKeys` answered. */
async function editKeys(
  ctx: EdgeE2eContext,
  doc: Awaited<ReturnType<typeof readKeys>>,
  edit: (keys: Record<string, unknown>) => Record<string, unknown>
): Promise<void> {
  const layers = doc.layers.map(layer => ({
    ...layer,
    keys: edit({ ...layer.keys })
  }))
  await ctx.stack.control.putDocs(KEYS_DB, [{ ...doc, layers }])
}

/**
 * Takes the project id out of a fresh read of the app's keys. It tries again
 * for a while, since a runner that lost its network can get it back. Answers
 * why it could not, if it never could.
 */
async function removeProjectId(
  ctx: EdgeE2eContext,
  clock: WaitClock
): Promise<string | undefined> {
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock
  const deadline = now() + FORGET_ID_MS
  for (let tries = 1; ; ++tries) {
    try {
      await editKeys(
        ctx,
        await readKeys(ctx),
        ({ [PROJECT_ID_SECRET]: _id, ...keys }) => keys
      )
      if (tries > 1)
        ctx.log(`took ${PROJECT_ID_SECRET} out of the stack's keys`)
      return
    } catch (error: unknown) {
      if (now() >= deadline) return messageOf(error)
      if (tries === 1)
        ctx.log(
          `could not take ${PROJECT_ID_SECRET} out of the stack's keys, trying again: ${messageOf(
            error
          )}`
        )
    }
    await sleep(FORGET_ID_PAUSE_MS)
  }
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Runs `fn` with the app's WalletConnect project id among the keys the stack
 * serves, which has none by itself, and takes it out again, however `fn` ends:
 * a stack may go on for other runs, and the id is a secret. When it cannot, the
 * run is a harness error that says the id is still there, and how `fn` ended.
 */
export async function withProjectId(
  ctx: EdgeE2eContext,
  fn: () => Promise<void>,
  clock: WaitClock = {}
): Promise<void> {
  const projectId = ctx.secret(PROJECT_ID_SECRET)
  const doc = await readKeys(ctx)
  let failure: { error: unknown } | undefined
  try {
    // A write whose answer is lost may have landed, so it is undone too:
    await editKeys(ctx, doc, keys => ({
      ...keys,
      [PROJECT_ID_SECRET]: projectId
    }))
    await fn()
  } catch (error: unknown) {
    failure = { error }
  }
  const kept = await removeProjectId(ctx, clock)
  if (kept != null)
    throw new HarnessError(
      `${PROJECT_ID_SECRET} is still in the stack's ${KEYS_DB}, and must be taken out by hand: ${kept}${
        failure == null
          ? ''
          : `. The scenario had failed: ${messageOf(failure.error)}`
      }`
    )
  if (failure != null) throw failure.error
}

/**
 * Launches the app so that it runs on the keys the stack serves now. The app
 * starts on the keys it saved, and saves those it is served for its next
 * launch, so it takes one launch to fetch them and one to use them.
 */
export async function launchOnServedKeys(
  ctx: EdgeE2eContext,
  role?: string,
  clock: WaitClock = {}
): Promise<void> {
  const { now = Date.now } = clock
  const { control, hosts } = ctx.stack
  const { to: since } = await control.serverLog('caddy', 'end')
  await launchCleared(ctx, role)
  await pollUntil(
    async () =>
      appRequests(
        accessLines((await control.serverLog('caddy', since)).text),
        hosts.info,
        'GET',
        KEYS_PATH
      ),
    asked => asked[0],
    {
      timeoutMs: KEYS_MS,
      intervalMs: LOOK_MS,
      failure: () =>
        `The app did not ask the stack for its keys within ${
          KEYS_MS / 1000
        } s of its launch`,
      clock
    }
  )
  // Killed before they are on its disk, the app would lose them:
  await outlast(ctx, { text: WELCOME_TEXT }, KEYS_SAVE_MS, role, now)
  await launchCleared(ctx, role)
}

/**
 * Gets a link from the dapp and opens it on the phone. Answers whether the app
 * came to its wallet picker, which it does once the dapp's proposal is there.
 */
async function pairOnce(
  ctx: EdgeE2eContext,
  walletName: string,
  role: string | undefined,
  clock: WaitClock
): Promise<boolean> {
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock
  const link = await newPairingLink(ctx, clock)
  const opened = await openAppLink(
    ctx,
    walletConnectLinkOf(link),
    PICKER_TITLE,
    role,
    clock
  )
  const deadline = opened + PICKER_MS
  const picker = { id: `walletPickerRow.${walletName}.ETH` }
  for (;;) {
    const tree = await ctx.device(role).hierarchy()
    const texts = hierarchyTexts(tree)
    // The wallet's name alone proves nothing: the scene the link is opened from
    // may list it too.
    if (
      findInHierarchy(tree, picker) != null ||
      texts.some(text => text.includes(PICKER_TITLE))
    )
      return true
    if (texts.some(text => text.includes(PAIRING_TIMEOUT))) return false
    if (now() >= deadline) return false
    await sleep(LOOK_MS)
  }
}

/**
 * Pairs the phone with the dapp, up to the wallet picker, by one link and no
 * more: the first pairing has to work.
 */
export async function pairFirstTime(
  ctx: EdgeE2eContext,
  walletName: string,
  role?: string,
  clock: WaitClock = {}
): Promise<void> {
  if (await pairOnce(ctx, walletName, role, clock)) return
  throw new CheckpointFailure(
    `The first WalletConnect pairing brought no wallet picker within ${
      PICKER_MS / 1000
    } s (${FIRST_PAIRING_ISSUE})`
  )
}

/**
 * Pairs the phone with the dapp, up to the wallet picker, with a second link
 * if the first brings nothing. The first pairing of an app that has been open
 * for more than about 10 s fails today (`FIRST_PAIRING_ISSUE`), which
 * `pairFirstTime` tests on its own. Once that is fixed, this can be one link too.
 */
export async function pairWithRetry(
  ctx: EdgeE2eContext,
  walletName: string,
  role?: string,
  clock: WaitClock = {}
): Promise<void> {
  if (await pairOnce(ctx, walletName, role, clock)) return
  ctx.log(`the first pairing failed (${FIRST_PAIRING_ISSUE}); a second link`)
  await closeErrorDropdown(ctx, PAIRING_TIMEOUT, role)
  if (await pairOnce(ctx, walletName, role, clock)) return
  throw new CheckpointFailure(
    'The second WalletConnect pairing brought no wallet picker either'
  )
}

/** Picks the wallet the dapp gets, in the picker the pairing opens. */
export async function pickWallet(
  ctx: EdgeE2eContext,
  walletName: string,
  role?: string
): Promise<void> {
  // The wallet list behind the picker has a row of the same name:
  await tapOneOf(ctx.device(role), [
    { id: `walletPickerRow.${walletName}.ETH` },
    { text: walletName, below: { id: 'walletPickerSearch' } }
  ])
}

/** The rows a request to move money would have, and a message has not. */
export const MONEY_ROWS = ['Amount', 'Network Fee', 'Max Total']

/**
 * Confirms the request on the app's "Smart Contract Call" sheet, which also
 * shows a message to sign, by its slider. A request with an amount or a fee is
 * a transaction, which no scenario here ever confirms.
 */
export async function confirmMessage(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await device.assertVisible({
    text: 'Smart Contract Call',
    timeout: ELEMENT_TIMEOUT_MS * 2
  })
  await device.waitForAnimationToEnd({})
  const tree = await device.hierarchy()
  const money = MONEY_ROWS.find(row =>
    hierarchyTexts(tree).some(text => text.split(', ').includes(row))
  )
  if (money != null)
    throw new HarnessError(
      `The dapp asks for more than a signed message: the sheet shows "${money}"`
    )
  const thumb = findInHierarchy(tree, { id: SLIDER })
  if (thumb == null) throw notInHierarchy('confirming slider')
  const screen = await device.screenSize()
  if (thumb.bounds == null || screen == null) throw noBounds('the slider')
  const { x, y, width, height } = thumb.bounds
  const percent = (part: number, all: number): number =>
    Math.round((part / all) * 100)
  const across = percent(y + height / 2, screen.height)
  await device.swipe({
    start: `${percent(x + width / 2, screen.width)}%, ${across}%`,
    end: `2%, ${across}%`,
    duration: SLIDE_MS
  })
}

/** Ends the dapp's session from the app's WalletConnect scene, which shows. */
export async function disconnectDapp(
  ctx: EdgeE2eContext,
  dappName: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: dappName })
  await device.assertVisible({
    text: 'Connected Wallet',
    timeout: ELEMENT_TIMEOUT_MS
  })
  await tapFirm(device, { text: '^Disconnect$' })
}
