import {
  type AddressRequest,
  addressRequestLinkOf,
  unservedUrlOf
} from '../core/appLinks'
import type { EdgeE2eContext } from '../core/context'
import { hierarchyTexts } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { type AccessLine, accessLines } from '../core/serverChecks'
import { openAppLink } from './links'
import { pollUntil, type WaitClock } from './pollUntil'
import { tapFirm, tapOneOf } from './tap'

/** The title of the modal that asks before any address is given. */
export const CONFIRM_REQUEST = 'Confirm request?'

/** What the app says when nothing was picked, a No to the modal included. */
export const NO_WALLETS_SELECTED = 'No wallets selected'

/** What the app says of a `post` address that refuses what it was sent. */
export const POST_REFUSED = 'There was an issue fetching requests'

/** How long the app may take to come to the front with the modal. */
const OPEN_MS = 30000

/** How long the request to the page may take, from the last pick. */
export const REQUEST_MS = 30000

const LOOK_MS = 1000

/** A wallet the scenario gives the address of. */
export interface RequestedWallet {
  /** The asset's own code, which is its chain's too: `BTC`. */
  code: string
  name: string
  address: string
}

/** One request, and the path of the page it names, which is its own. */
export interface OpenRequest {
  path: string
  /** The end of the stack's web log as the link was opened. */
  since: number
}

/**
 * Opens a request on the phone, up to its modal. The page it names is one
 * nothing serves, on the stack's info server, so that the stack's web log
 * shows what the app, or the phone's browser, asks it for.
 */
export async function openAddressRequest(
  ctx: EdgeE2eContext,
  how: 'post' | 'redir',
  request: Pick<AddressRequest, 'codes' | 'payer'>,
  role?: string,
  clock?: WaitClock
): Promise<OpenRequest> {
  const word = Math.random().toString(36).slice(2, 12)
  const path = `/e2e-address-request/${how}-${word}`
  const { control, hosts } = ctx.stack
  const { to: since } = await control.serverLog('caddy', 'end')
  const link = addressRequestLinkOf({
    ...request,
    [how]: unservedUrlOf(hosts.info, path)
  })
  await openAppLink(ctx, link, CONFIRM_REQUEST, role, clock)
  // The link may bring the app back from the phone's browser, whose page has the
  // last request's addresses in its URL. Mason would picture that for a step
  // that failed, so the modal is looked for in the hierarchy:
  const device = ctx.device(role)
  await pollUntil(
    async () => hierarchyTexts(await device.hierarchy()),
    texts => texts.find(text => text.includes(CONFIRM_REQUEST)),
    {
      timeoutMs: OPEN_MS,
      intervalMs: LOOK_MS,
      failure: () =>
        `The app did not ask "${CONFIRM_REQUEST}" within ${
          OPEN_MS / 1000
        } s of the link`,
      clock
    }
  )
  // A tap on a modal that still slides in is lost:
  await device.waitForAnimationToEnd({})
  return { path, since }
}

/** Answers the modal's Yes, and picks each wallet in turn. */
export async function giveAddresses(
  ctx: EdgeE2eContext,
  wallets: RequestedWallet[],
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: '^Yes$' })
  for (const { code, name } of wallets) {
    await tapOneOf(device, [
      { id: `walletPickerRow.${name}.${code}` },
      { text: name, below: { id: 'walletPickerSearch' } }
    ])
    await device.waitForAnimationToEnd({})
  }
}

/** The requests for the page so far, from the phone's app or its browser. */
async function requestsFor(
  ctx: EdgeE2eContext,
  { path, since }: OpenRequest
): Promise<AccessLine[]> {
  const { text } = await ctx.stack.control.serverLog('caddy', since)
  return accessLines(text).filter(({ uri }) => uri.split('?')[0] === path)
}

/** Waits for the first request for the page, which must use this method. */
export async function waitForRequest(
  ctx: EdgeE2eContext,
  request: OpenRequest,
  method: 'GET' | 'POST',
  clock?: WaitClock
): Promise<AccessLine> {
  const line = await pollUntil(
    async () => await requestsFor(ctx, request),
    ([first]) => first,
    {
      timeoutMs: REQUEST_MS,
      intervalMs: LOOK_MS,
      failure: () =>
        `Nothing asked for the request's page within ${
          REQUEST_MS / 1000
        } s of the last pick`,
      clock
    }
  )
  if (line.method !== method)
    throw new CheckpointFailure(
      `The request's page got a ${line.method}, not a ${method}`
    )
  return line
}

/**
 * Checks that the page was asked for with the wallets' own addresses and no
 * other, each under its asset's code. A failure quotes no address.
 */
export function requireAddresses(
  { uri }: AccessLine,
  wallets: RequestedWallet[]
): void {
  const query = new URLSearchParams(uri.split('?')[1] ?? '')
  const wrong = wallets.flatMap(({ code, address }) => {
    const given = query.get(`${code}_${code}`)
    if (given == null) return [`no ${code} address`]
    // An Ethereum address may differ in its letters' case alone:
    const isSame =
      code === 'ETH'
        ? given.toLowerCase() === address.toLowerCase()
        : given === address
    return isSame ? [] : [`another ${code} address than the wallet's`]
  })
  const others = [...query.keys()].length - wallets.length
  if (wrong.length === 0 && others > 0) wrong.push(`${others} more values`)
  if (wrong.length > 0)
    throw new CheckpointFailure(`The page was given ${wrong.join(', ')}`)
}

/** Checks that nothing asked for the page, once the app has said why. */
export async function requireNoRequest(
  ctx: EdgeE2eContext,
  request: OpenRequest
): Promise<void> {
  const { length } = await requestsFor(ctx, request)
  if (length > 0)
    throw new CheckpointFailure(
      `The page of a request answered No was asked for ${length} times`
    )
}

/** Waits until another app, the phone's browser, is in front of Edge. */
export async function waitForBrowserInFront(
  ctx: EdgeE2eContext,
  role?: string,
  clock?: WaitClock
): Promise<void> {
  const app = ctx.app(role)
  await pollUntil(
    async () => await ctx.device(role).foregroundApp(),
    front => (front != null && front !== app ? front : undefined),
    {
      timeoutMs: REQUEST_MS,
      intervalMs: LOOK_MS,
      failure: () => 'The app did not hand the page to the phone’s browser',
      clock
    }
  )
}
