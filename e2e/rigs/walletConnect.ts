import { asArray, asObject, asOptional, asString, asUnknown } from 'cleaners'

import { errorMessage } from '../../src/util/errorMessage'
import { FIRST_PAIRING_ISSUE, walletConnectLinkOf } from '../core/appLinks'
import type { EdgeE2eContext } from '../core/context'
import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  hierarchyTexts,
  isCommandFailure
} from '../core/device'
import { dropdownMessages } from '../core/invariants'
import { CheckpointFailure, HarnessError } from '../core/result'
import { accessLines, appRequests } from '../core/serverChecks'
import { newPairingLink } from './dapp'
import { launchCleared, WELCOME_TEXT } from './launch'
import { closeErrorDropdown, openAppLink, WC_SETTLE_MS } from './links'
import { outlast } from './outlast'
import { pollUntil, type WaitClock } from './pollUntil'
import { screenOf } from './readHierarchy'
import { readUntil } from './readUntil'
import { noBounds, notInHierarchy, tapFirm, tapOneOf } from './tap'

/** The secret of the testing project that holds the app's WalletConnect project id. */
export const PROJECT_ID_SECRET = 'WALLETCONNECT_PROJECT_ID'

/** The stack's document of the keys its info server hands the app. */
const KEYS_DB = 'info_keys'
const KEYS_DOC = 'edge'

/** What the app says when no proposal comes (`initSession`'s 20 s). */
const PAIRING_TIMEOUT = 'Timeout of 20000ms exceeded'

/**
 * How much longer an error of the first link is waited for: an app that took
 * the link late starts its 20 s late.
 */
const LATE_ERROR_MS = 10000

/**
 * The request the app fetches its keys with, which it signs. When that fails it
 * asks for the same path unsigned, which brings the public settings and no keys.
 */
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

/** The document, whose other fields go back as they were read. */
const asKeysDoc = asObject({
  _id: asString,
  layers: asArray(
    asObject({ keys: asOptional(asObject(asUnknown), () => ({})) }).withRest
  )
}).withRest
type KeysDoc = ReturnType<typeof asKeysDoc>

/** A fresh read of the app's keys. */
async function readKeys(ctx: EdgeE2eContext): Promise<KeysDoc> {
  const docs = await ctx.stack.control.find(KEYS_DB, { _id: KEYS_DOC })
  const doc = docs.find(({ _id }) => _id === KEYS_DOC)
  if (doc == null)
    throw new HarnessError(`The stack has no ${KEYS_DB} for the app`)
  try {
    return asKeysDoc(doc)
  } catch (error: unknown) {
    throw new HarnessError(
      `The stack's ${KEYS_DB} for the app has an unexpected shape: ${errorMessage(
        error
      )}`
    )
  }
}

/** Changes the keys in every layer of what `readKeys` answered. */
async function editKeys(
  ctx: EdgeE2eContext,
  doc: KeysDoc,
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
      ctx.log(`took ${PROJECT_ID_SECRET} out of the stack's keys`)
      return
    } catch (error: unknown) {
      if (now() >= deadline) return errorMessage(error)
      if (tries === 1)
        ctx.log(
          `could not take ${PROJECT_ID_SECRET} out of the stack's keys, trying again: ${errorMessage(
            error
          )}`
        )
    }
    await sleep(FORGET_ID_PAUSE_MS)
  }
}

/**
 * Runs `fn` with the app's WalletConnect project id among the keys the stack
 * serves, which has none by itself, and takes it out again, however `fn` ends:
 * a stack may go on for other runs, and the id is a secret. When it cannot, the
 * run is a harness error that says the id is still there, and how `fn` ended.
 * A run that a signal or a stray error ends exits without waiting for this, so
 * the log says beforehand what to do about it.
 */
export async function withProjectId(
  ctx: EdgeE2eContext,
  fn: () => Promise<void>,
  clock: WaitClock = {}
): Promise<void> {
  const projectId = ctx.secret(PROJECT_ID_SECRET)
  const doc = await readKeys(ctx)
  let failure: { error: unknown } | undefined
  ctx.log(
    `putting ${PROJECT_ID_SECRET} among the stack's keys (${KEYS_DB}); if this run ends without saying that it took it out, take it out by hand, unless the stack is down`
  )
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
          : `. The scenario had failed: ${errorMessage(failure.error)}`
      }`
    )
  if (failure != null) throw failure.error
}

/**
 * Launches the app so that it runs on the keys the stack serves now. The app
 * starts on the keys it saved, and saves those it is served for its next
 * launch, so it takes one launch to fetch them and one to use them. The app the
 * runner left open is stopped first, since its own request for them would pass
 * for the first launch's.
 */
export async function launchOnServedKeys(
  ctx: EdgeE2eContext,
  role?: string,
  clock: WaitClock = {}
): Promise<void> {
  const { control, hosts } = ctx.stack
  await ctx.device(role).killApp({ appId: ctx.app(role) })
  const { to: since } = await control.serverLog('caddy', 'end')
  await launchCleared(ctx, role)
  await pollUntil(
    async () =>
      appRequests(
        accessLines((await control.serverLog('caddy', since)).text),
        hosts.info,
        'GET',
        KEYS_PATH
      ).filter(({ isSigned, status }) => isSigned === true && status === 200),
    asked => asked[0],
    {
      timeoutMs: KEYS_MS,
      intervalMs: LOOK_MS,
      failure: () =>
        `The app did not get its keys from the stack, by a signed request, within ${
          KEYS_MS / 1000
        } s of its launch`,
      clock
    }
  )
  // Killed before they are on its disk, the app would lose them:
  await outlast(ctx, { text: WELCOME_TEXT }, KEYS_SAVE_MS, role, clock)
  await launchCleared(ctx, role)
}

/** What the phone showed in place of the wallet picker. */
interface NoPicker {
  /** The app's own time limit for a proposal ran out: `FIRST_PAIRING_ISSUE`. */
  isTimeout: boolean
  /** The messages of the error dropdowns up. */
  said: string[]
}

/**
 * Waits for the wallet picker, which the app comes to once the dapp's proposal
 * is there. Answers undefined then, else what showed at the timeout's error or
 * at the end.
 */
async function awaitPicker(
  device: EdgeDevice,
  walletName: string,
  waitMs: number,
  clock: WaitClock
): Promise<NoPicker | undefined> {
  const picker = { id: `walletPickerRow.${walletName}.ETH` }
  let last: NoPicker = { isTimeout: false, said: [] }
  const seen = await readUntil(
    device,
    waitMs,
    tree => {
      const texts = hierarchyTexts(tree)
      // The wallet's name alone proves nothing: the scene the link is opened
      // from may list it too.
      if (
        findInHierarchy(tree, picker) != null ||
        texts.some(text => text.includes(PICKER_TITLE))
      )
        return 'picker'
      last = {
        isTimeout: texts.some(text => text.includes(PAIRING_TIMEOUT)),
        said: dropdownMessages(tree)
      }
      return last.isTimeout ? 'timeout' : undefined
    },
    LOOK_MS,
    clock
  )
  return seen === 'picker' ? undefined : last
}

/** Why there was no picker, for a failure or a log line. */
const whyNoPicker = ({ isTimeout, said }: NoPicker): string =>
  isTimeout
    ? `the app gave up with "${PAIRING_TIMEOUT}" (${FIRST_PAIRING_ISSUE})`
    : said.length > 0
    ? `the app shows ${said.join(' | ')}`
    : 'the app shows no error'

/**
 * Gets a link from the dapp, opens it on the phone, and waits for the picker
 * (`awaitPicker`).
 */
async function pairOnce(
  ctx: EdgeE2eContext,
  walletName: string,
  role: string | undefined,
  clock: WaitClock
): Promise<NoPicker | undefined> {
  const { now = Date.now } = clock
  const link = await newPairingLink(ctx, clock)
  let opened: number
  try {
    opened = await openAppLink(
      ctx,
      walletConnectLinkOf(link),
      PICKER_TITLE,
      role,
      clock
    )
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    // Mason quotes the link it could not open, which holds the pairing's key:
    throw new CheckpointFailure('The phone did not open the pairing link')
  }
  return await awaitPicker(
    ctx.device(role),
    walletName,
    opened + WC_SETTLE_MS - now(),
    clock
  )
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
  const missed = await pairOnce(ctx, walletName, role, clock)
  if (missed == null) return
  throw new CheckpointFailure(
    `The first WalletConnect pairing brought no wallet picker within ${
      WC_SETTLE_MS / 1000
    } s: ${whyNoPicker(missed)}`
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
  let missed = await pairOnce(ctx, walletName, role, clock)
  // The first link's error stays up until it is closed, and would be taken for
  // the second's:
  if (missed?.said.length === 0 && !missed.isTimeout)
    missed = await awaitPicker(
      ctx.device(role),
      walletName,
      LATE_ERROR_MS,
      clock
    )
  if (missed == null) return
  ctx.log(`the first pairing failed: ${whyNoPicker(missed)}; a second link`)
  await closeErrorDropdown(ctx, PAIRING_TIMEOUT, role)
  const again = await pairOnce(ctx, walletName, role, clock)
  if (again == null) return
  throw new CheckpointFailure(
    `The second WalletConnect pairing brought no wallet picker either: ${whyNoPicker(
      again
    )}`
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

/** The rows of a transaction, each of which the sheet leaves out at zero. */
export const MONEY_ROWS = ['Amount', 'Network Fee', 'Max Total']

/**
 * Confirms the request on the app's "Smart Contract Call" sheet, which also
 * shows a message to sign, by its slider. A request with an amount or a fee is
 * a transaction, which no scenario here ever confirms. One without them may
 * still move money, as a signed token permit does. So this is for accounts
 * without funds only, and the lint (`SPEND_RIG`, core/lint.ts) keeps this rig
 * out of specs on secret worlds.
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
  if (thumb.bounds == null) throw noBounds('the slider')
  const screen = await screenOf(device)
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
