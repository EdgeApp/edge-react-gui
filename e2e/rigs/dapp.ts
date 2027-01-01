import { DAPP_URL } from '../core/appLinks'
import type { EdgeE2eContext } from '../core/context'
import { BlockedError, CheckpointFailure } from '../core/result'
import type { WaitClock } from './pollUntil'

/**
 * The dapp the WalletConnect scenarios pair with: thirdweb's playground, on the
 * page that shows Sign-In with Ethereum. It needs no account and no funds, and
 * it only ever asks for a signed message. Its server checks the signature and
 * answers a token that names the address, which the page shows.
 */

/** What the app calls the dapp: a part of the name it gives itself. */
export const DAPP_NAME = 'thirdweb Playground'

/** How long the page may take to come to its next step. */
export const PAGE_MS = 30000

const LOOK_MS = 1000

/** Runs a script, the step `what`, until it answers something, for up to `timeoutMs`. */
async function until<T>(
  ctx: EdgeE2eContext,
  what: string,
  script: string,
  read: (answer: unknown) => T | undefined,
  timeoutMs: number,
  clock: WaitClock
): Promise<T | undefined> {
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock
  const deadline = now() + timeoutMs
  for (;;) {
    const found = read(await ctx.browser.run(script, what))
    if (found != null) return found
    if (now() >= deadline) return undefined
    await sleep(LOOK_MS)
  }
}

const isDone = (answer: unknown): true | undefined =>
  answer === 'done' ? true : undefined

/**
 * Presses the button with this whole label, once it is there. The page may
 * draw it anywhere, or in its dialog alone. A page without it is not the one
 * this rig knows, which blocks.
 */
async function press(
  ctx: EdgeE2eContext,
  label: string,
  where: 'dialog' | 'page',
  clock: WaitClock
): Promise<void> {
  const scope = where === 'dialog' ? '[role=dialog] button' : 'button'
  const pressed = await until(
    ctx,
    `press "${label}"`,
    `const found = [...document.querySelectorAll(${JSON.stringify(scope)})]
      .find(button => button.innerText.trim() === ${JSON.stringify(label)})
    if (found == null) return 'absent'
    found.scrollIntoView({ block: 'center' })
    found.click()
    return 'done'`,
    isDone,
    PAGE_MS,
    clock
  )
  if (pressed == null)
    throw new BlockedError(`The dapp's page shows no "${label}" button`)
}

/** Forgets what the page kept of an earlier session, in this shared browser too. */
const FORGET = `localStorage.clear()
  sessionStorage.clear()
  const stores = await indexedDB.databases()
  for (const { name } of stores) indexedDB.deleteDatabase(name)
  return 'done'`

/**
 * Opens the dapp afresh and answers a new WalletConnect pairing link, from the
 * page's own copy button. The link holds the pairing's key, so it is never
 * logged, and no clipboard is used: the page's copy call is replaced by one
 * that keeps the link in the page.
 */
export async function newPairingLink(
  ctx: EdgeE2eContext,
  clock: WaitClock = {}
): Promise<string> {
  const { browser } = ctx
  await browser.open(DAPP_URL)
  await browser.run(FORGET, "clear the dapp's storage")
  await browser.open(DAPP_URL)
  await press(ctx, 'Connect', 'page', clock)
  await press(ctx, 'Connect a Wallet', 'dialog', clock)
  await browser.tapOn({ text: 'All Wallets' })
  await browser.tapOn({ placeholder: 'Search Wallet' })
  await browser.inputText('WalletConnect')
  await press(ctx, 'WalletConnect', 'dialog', clock)
  // The button is there before the link is, so it is pressed until one comes:
  const link = await until(
    ctx,
    "copy the dapp's pairing link",
    `if (window.e2eLink == null) {
      navigator.clipboard.writeText = async text => { window.e2eLink = text }
      const copy = [...document.querySelectorAll('[role=dialog] button')]
        .find(button => button.innerText.trim() === 'Copy Link')
      if (copy != null) copy.click()
    }
    return window.e2eLink ?? ''`,
    answer =>
      typeof answer === 'string' && answer.startsWith('wc:')
        ? answer
        : undefined,
    PAGE_MS,
    clock
  )
  if (link == null)
    throw new BlockedError("The dapp's page gave no WalletConnect link")
  return link
}

/**
 * Has the page note how its two sign-in requests to the dapp's server end, and
 * which cookies it had before. The first has the wallet's address in a field
 * and gets the message to sign, and the second carries the signature. The page
 * also sends the address by itself, to look whether it is signed in. The notes
 * stay in the page.
 */
const NOTE_SIGN_IN = `const send = window.fetch
  const note = { message: 'not sent', end: 'not sent', cookies: document.cookie }
  window.e2eSignIn = note
  window.fetch = async (...given) => {
    const body = given[1]?.body
    if (typeof body !== 'string') return await send(...given)
    const step = body.includes('"signature":')
      ? 'end'
      : /"address":"0x[0-9a-f]{40}"/i.test(body) ? 'message' : undefined
    if (step == null) return await send(...given)
    const say = word => {
      if (step === 'end' || note.message !== 'answered') note[step] = word
    }
    say('unanswered')
    const answer = await send(...given)
    say(answer.ok ? 'answered' : 'server error')
    return answer
  }
  return 'done'`

/**
 * How the sign-in ended, in a word. The server answers a signature it refuses
 * with success, like one it takes, but only the latter gets a new token, in a
 * cookie. So any other answer (a rate limit, say) is no word on the signature.
 */
const SIGN_IN_END = `const note = window.e2eSignIn
  if (note?.end !== 'answered') return note?.end ?? 'not sent'
  const isAccepted = document.cookie
    .split('; ')
    .map(cookie => cookie.slice(cookie.indexOf('=') + 1))
    .some(value => value.startsWith('ey') &&
      value.split('.').length === 3 && !note.cookies.includes(value))
  return isAccepted ? 'accepted' : 'refused'`

/**
 * Whether the dapp's server gave the page a message to sign: 'answered',
 * 'server error', 'unanswered', or 'not sent' when no request for one was seen.
 */
export async function messageToSign(ctx: EdgeE2eContext): Promise<unknown> {
  return await ctx.browser.run(
    `return window.e2eSignIn?.message ?? 'not sent'`,
    'look whether the dapp has a message to sign'
  )
}

/** Asks the connected wallet for the dapp's sign-in message. */
export async function askForSignature(
  ctx: EdgeE2eContext,
  clock: WaitClock = {}
): Promise<void> {
  await ctx.browser.run(NOTE_SIGN_IN, "watch the dapp's sign-in")
  await press(ctx, 'Sign in', 'dialog', clock)
}

/**
 * Waits until the dapp's server has taken the signature, and checks that the
 * token it answered names this address. A server that fails, or a page that
 * shows no token for a signature it took, blocks. Neither the token nor the
 * address is logged.
 */
export async function requireSignedIn(
  ctx: EdgeE2eContext,
  address: string,
  clock: WaitClock = {}
): Promise<void> {
  const subject = await until(
    ctx,
    "read the dapp's sign-in token",
    `const token = [...document.querySelectorAll('td')]
      .map(cell => cell.innerText.trim())
      .find(text => text.split('.').length === 3 && text.startsWith('ey'))
    if (token == null) return ''
    const body = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    return String(JSON.parse(atob(body)).sub ?? '')`,
    answer =>
      typeof answer === 'string' && answer !== '' ? answer : undefined,
    PAGE_MS,
    clock
  )
  if (subject == null) {
    const end = await ctx.browser.run(
      SIGN_IN_END,
      "look how the dapp's sign-in ended"
    )
    if (end === 'server error' || end === 'unanswered')
      throw new BlockedError("The dapp's server failed at the sign-in")
    if (end === 'accepted')
      throw new BlockedError(
        'The dapp took the signature, but its page shows no sign-in token'
      )
    if (end === 'refused')
      throw new CheckpointFailure('The dapp refused the signature')
    throw new CheckpointFailure(
      `The dapp got no signature from the phone within ${PAGE_MS / 1000} s`
    )
  }
  if (subject.toLowerCase() !== address.toLowerCase())
    throw new CheckpointFailure(
      "The dapp took a signature of another address than the wallet's"
    )
}

/** Waits until the dapp has no wallet, once the phone has ended the session. */
export async function requireDisconnected(
  ctx: EdgeE2eContext,
  clock: WaitClock = {}
): Promise<void> {
  const isGone = await until(
    ctx,
    'look whether the dapp still has the wallet',
    `const labels = [...document.querySelectorAll('button')]
      .map(button => button.innerText.trim())
    return labels.includes('Connect') ? 'done' : 'connected'`,
    isDone,
    PAGE_MS,
    clock
  )
  if (isGone == null)
    throw new CheckpointFailure(
      'The dapp still has the wallet after the phone disconnected it'
    )
}
