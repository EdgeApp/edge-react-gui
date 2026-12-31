import { asJSON, asObject } from 'cleaners'
import { type Disklet, makeReactNativeDisklet } from 'disklet'
import type { EdgeContextOptions, JsonObject } from 'edge-core-js'
import { sprintf } from 'sprintf-js'

import { CONFIG } from '../config'
import { lstrings } from '../locales/strings'
import {
  INFO_TEST_SERVER,
  LOGIN_TEST_SERVER,
  shouldUseTestServers,
  SYNC_TEST_SERVER
} from './maestro'
import { isPlainObject } from './predicates'
import { raceTimeout, TIMED_OUT } from './raceTimeout'

/**
 * End-to-end test stacks. A build with `ENABLE_E2E_STACKS` (only the
 * Masonfile's e2e variant) accepts `edge://e2e/stack?name=p07`, which saves
 * the stack's name in the app's documents. From the next launch, eight
 * services go to that stack's hosts under `E2E_STACK_DOMAIN`, ahead of every
 * other server setting: edge-core-js's login, info, sync and change
 * servers; the app's own info, rates, push and referral requests and its log
 * uploads; and the info and rates servers the swap plugins are handed (used
 * only by an edge-exchange-plugins that reads them: see `stackSwapInit`).
 * Every other request stays where it was: the CDN, and the currency
 * plugins', swap providers' and ramp providers' own hosts.
 *
 * A stack launch also runs with fewer keys, since the stack's info server
 * can name hosts for some plugins: the currency plugins run without any key
 * from `keys.json` or an overlay (`tableInputs` in `corePlugins.ts`), Rango
 * is off, and THORChain and Maya run without their client ID
 * (`stackSwapPlugins`). A plugin entry in the keys the stack serves replaces
 * the baked-in one whole, ramp and gift card providers' included, so a host it
 * names never gets a baked-in key (`dropOverlaidPlugins`).
 *
 * The file is read once, before the keys warm-up and the core context, and
 * cached, so the running app keeps the servers it started with until it is
 * restarted.
 *
 * The link is refused, saving nothing, while an account is logged in or a
 * login is saved (`saveE2eStackFromLink`).
 */

export const E2E_STACK_DOMAIN = 'edgetest.co'
export const E2E_STACK_FILE = 'e2eStack.json'
/**
 * How long the launch waits for the saved stack's file, which gates the keys
 * warm-up and every request to a stack service. A read still pending then is
 * no stack, so a hung disk cannot hold the app on its splash screen.
 */
export const E2E_STACK_READ_TIMEOUT_MS = 10000

export interface E2eStackServers {
  loginServer: string
  infoServer: string
  syncServer: string
  changeServer: string
  ratesServer: string
  pushServer: string
  referralServer: string
  logsServer: string
}

/** The stack services `stackOr` resolves for the app's own requests. */
export type E2eStackService = 'info' | 'rates' | 'push' | 'referral' | 'logs'

/** The server options `buildContextOptions` hands edge-core-js. */
export type CoreServers = Pick<
  EdgeContextOptions,
  'loginServer' | 'infoServer' | 'syncServer' | 'changeServer' | 'ratesServer'
>

let loading: Promise<string | null> | undefined
let cachedName: string | null = null

/** How many stacks the stack pool has: `p01` … `p32`. */
export const E2E_STACK_POOL_SIZE = 32

/**
 * A stack name: one of the pool's, `p01` … `p32`. A name outside the pool
 * has no stack behind it, and its hosts would go to whatever DNS answers.
 */
export function isE2eStackName(name: unknown): name is string {
  if (typeof name !== 'string' || !/^p\d{2}$/.test(name)) return false
  const n = Number(name.slice(1))
  return n >= 1 && n <= E2E_STACK_POOL_SIZE
}

function asE2eStackName(raw: unknown): string {
  if (!isE2eStackName(raw)) throw new TypeError('Invalid test stack name')
  return raw
}

const asE2eStackFile = asJSON(asObject({ name: asE2eStackName }))

/**
 * Reads the saved stack once, caches its name and resolves with it. Never
 * rejects: a missing, unreadable or malformed file, a bad name, or a read
 * still pending after `E2E_STACK_READ_TIMEOUT_MS` is no stack, for the whole
 * launch. Without the flag nothing is read, and no disklet is made.
 *
 * The read is single-flighted for the whole launch, so `disklet` is used only
 * by the first call; a later call resolves with that first read, whatever
 * disklet it passes.
 */
export async function loadE2eStack(disklet?: Disklet): Promise<string | null> {
  if (!CONFIG.ENABLE_E2E_STACKS) return null
  loading ??= readE2eStack(disklet ?? makeReactNativeDisklet()).then(name => {
    cachedName = name
    return name
  })
  return await loading
}

async function readE2eStack(disklet: Disklet): Promise<string | null> {
  const text = await raceTimeout(
    readStackText(disklet),
    E2E_STACK_READ_TIMEOUT_MS
  )
  if (text === TIMED_OUT) {
    console.warn(
      `loadE2eStack: no answer from ${E2E_STACK_FILE} in ${E2E_STACK_READ_TIMEOUT_MS} ms; using no stack`
    )
    return null
  }
  if (text == null) return null
  try {
    return asE2eStackFile(text).name
  } catch (error: unknown) {
    console.warn(`loadE2eStack: ignoring ${E2E_STACK_FILE}`, String(error))
    return null
  }
}

/**
 * The saved file's text, or undefined. A missing file is no stack and logs
 * nothing; a file that is there but cannot be read is no stack too, and
 * says why.
 */
async function readStackText(disklet: Disklet): Promise<string | undefined> {
  try {
    return await disklet.getText(E2E_STACK_FILE)
  } catch (error: unknown) {
    const listing = await disklet
      .list(E2E_STACK_FILE)
      .catch((): Record<string, string> => ({}))
    if (listing[E2E_STACK_FILE] != null) {
      console.warn(`loadE2eStack: cannot read ${E2E_STACK_FILE}`, String(error))
    }
    return undefined
  }
}

/** The stack this launch uses, or null. */
export function e2eStackName(): string | null {
  return CONFIG.ENABLE_E2E_STACKS ? cachedName : null
}

/**
 * Saves a stack for the next launch. The stack cache is left alone, so the
 * running app keeps reporting the servers it really uses until it restarts.
 *
 * The caches filled from stack services carry the stack they came from (see
 * `cacheFitsStack`), so they need no clearing. The keys and exchange-rate
 * caches from other servers are dropped at the next launch, even an answer
 * that lands after the save. The install reason is dropped only while the
 * device has no logins: once anyone has logged in it is kept whatever its
 * tag, as on develop, so a device that has signed in keeps the old servers'
 * reason. Nothing here checks for logins: `saveE2eStackFromLink` refuses
 * a link while an account is logged in or a login is saved.
 */
export async function saveE2eStack(
  name: string,
  disklet: Disklet
): Promise<void> {
  if (!CONFIG.ENABLE_E2E_STACKS) {
    throw new Error('Test stacks are disabled in this build')
  }
  if (!isE2eStackName(name)) throw new Error('Invalid test stack name')
  await disklet.setText(E2E_STACK_FILE, JSON.stringify({ name }))
}

/**
 * The tag for what this launch caches from a stack service (the keys, the
 * install reason, the exchange rates): the stack whose servers it uses, or
 * undefined for the other servers. Always undefined without the flag, so
 * those builds write their caches as they always have. Reads the cached
 * stack, so it needs `loadE2eStack()` first, as `cacheFitsStack` does:
 * before that it gives undefined even on a stack launch.
 */
export function cacheStackTag(): string | undefined {
  return e2eStackName() ?? undefined
}

/**
 * Whether a cache tagged `stack` came from this launch's servers. A fetch can
 * land after a stack is saved, tagged with the stack it was fetched from, and
 * this keeps the next launch from using it. An untagged cache is the other
 * servers', which fits only a launch without a stack. Needs `loadE2eStack()`
 * first, as the keys warm-up and the install-reason and rates loads do.
 * Without the flag the launch has no stack, so only an untagged cache fits:
 * a stack's cache left by an `e2e` build of the same app is dropped.
 */
export function cacheFitsStack(stack: string | undefined): boolean {
  return (stack ?? null) === e2eStackName()
}

/** What the app holds when a stack link arrives. */
export interface E2eStackLinkState {
  /** An account is logged in. */
  loggedIn: boolean
  /** How many logins are saved on this device (`context.localUsers.length`). */
  localUserCount: number
}

/**
 * Saves the stack an `edge://e2e/stack` link names, and says what to do
 * next. The link comes from a web page, a QR code or a push as easily as
 * from the runner, which clears the app first, so it is refused while an
 * account is logged in or a login is saved: from the next launch those
 * logins would go to the stack's login server and fail, and only clearing
 * the app's data would undo it.
 */
export async function saveE2eStackFromLink(
  name: string,
  disklet: Disklet,
  state: E2eStackLinkState
): Promise<{ title: string; message: string }> {
  if (state.loggedIn || state.localUserCount > 0) {
    return {
      title: lstrings.e2e_stack_refused_title,
      message: lstrings.e2e_stack_refused_message
    }
  }
  await saveE2eStack(name, disklet)
  return {
    title: sprintf(lstrings.e2e_stack_set_1s, name),
    message: lstrings.e2e_stack_restart_message
  }
}

/** The saved stack's hosts, or null without the flag or a saved stack. */
export function e2eStackServers(): E2eStackServers | null {
  const name = e2eStackName()
  return name == null ? null : e2eStackServersFor(name)
}

/** The hosts of stack `name`; a name outside the pool throws. */
export function e2eStackServersFor(name: string): E2eStackServers {
  // Never a host built from anything but a pool name, such as `p07.evil.com#`:
  if (!isE2eStackName(name))
    throw new Error(`Not an e2e stack name: ${JSON.stringify(name)}`)
  const host = (service: string): string =>
    `${service}.${name}.${E2E_STACK_DOMAIN}`
  return {
    loginServer: `https://${host('login')}`,
    infoServer: `https://${host('info')}`,
    syncServer: `https://${host('sync')}`,
    changeServer: `wss://${host('change')}`,
    ratesServer: `https://${host('rates')}`,
    pushServer: `https://${host('push')}`,
    referralServer: `https://${host('referral')}`,
    logsServer: `https://${host('logs')}`
  }
}

/**
 * The servers edge-core-js uses: a saved stack's, ahead of everything else;
 * otherwise the tester hosts when the build uses them, with config.json's
 * LOGIN_SERVER and INFO_SERVER over those. No servers means production.
 */
export function chooseCoreServers(): CoreServers {
  const name = e2eStackName()
  if (name != null) {
    console.log(`Using test stack ${name}`)
    const { loginServer, infoServer, syncServer, changeServer, ratesServer } =
      e2eStackServersFor(name)
    return { loginServer, infoServer, syncServer, changeServer, ratesServer }
  }

  const out: CoreServers = {}
  if (shouldUseTestServers()) {
    console.log('Using test servers')
    out.infoServer = INFO_TEST_SERVER
    out.loginServer = LOGIN_TEST_SERVER
    out.syncServer = SYNC_TEST_SERVER
  }
  if (CONFIG.LOGIN_SERVER != null && CONFIG.LOGIN_SERVER.length > 0) {
    out.loginServer = CONFIG.LOGIN_SERVER
  }
  if (CONFIG.INFO_SERVER != null && CONFIG.INFO_SERVER.length > 0) {
    out.infoServer = CONFIG.INFO_SERVER
  }
  return out
}

/**
 * The servers one of the app's own requests goes to, once the saved stack is
 * known: the stack's host alone, or `fallback` without a stack or the flag.
 */
export async function stackOr(
  service: E2eStackService,
  fallback: string[]
): Promise<string[]> {
  await loadE2eStack()
  const stack = e2eStackServers()
  if (stack == null) return fallback
  switch (service) {
    case 'info':
      return [stack.infoServer]
    case 'rates':
      return [stack.ratesServer]
    case 'push':
      return [stack.pushServer]
    case 'referral':
      return [stack.referralServer]
    case 'logs':
      return [stack.logsServer]
  }
}

/**
 * A swap plugin's init, given the stack's info and rates servers when a stack
 * is saved, so an edge-exchange-plugins that reads `infoServers`,
 * `ratesServers` and `ratesServersV3` asks the stack and not production.
 * The npm release this app depends on (2.64.0) ignores them and asks
 * production, so until a release reads them a stack run gets the stack's
 * lists only from an edge-exchange-plugins built from its paul/e2eTesting
 * branch. A disabled plugin (`false`) stays disabled, and
 * without a stack the init is returned unchanged. Reads the cached stack, so
 * it needs `loadE2eStack()` first: `buildContextOptions` rebuilds the
 * plugins after it, on every keys tier, before it hands them to the core.
 */
export function stackSwapInit(
  init: boolean | JsonObject
): boolean | JsonObject {
  const stack = e2eStackServers()
  if (stack == null || init === false) return init
  return {
    ...(init === true ? {} : init),
    infoServers: [stack.infoServer],
    ratesServers: [stack.ratesServer],
    ratesServersV3: [stack.ratesServer]
  }
}

/**
 * The swap plugins' resolved inits (`pluginMaps.swapPlugins`) for this
 * launch. With a saved stack, a plugin that takes its provider's hosts from
 * the info server's `exchangeInfo` gets no credential, since the stack's
 * info server could name any host to send it to:
 *
 * - `rango` puts its API key in every request and does not start without
 *   one, so it is off: a plugin that throws as it starts shows a warning
 *   over the app.
 * - `thorchain` and `mayaprotocol` run without `ninerealmsClientId`, which
 *   they do not need. The THORChain Savers stake plugins, which send the
 *   same ID to the same hosts, take their init from here too.
 * - `lifi` takes its hosts from there as well, and sends no credential.
 *
 * Every other swap plugin sends its key only to hosts written in its own
 * code, and keeps it. An edge-exchange-plugins that adds a host list to
 * `exchangeInfo` needs its plugin here. Without a stack the map is returned
 * unchanged. Needs `loadE2eStack()` first, as `stackSwapInit` does.
 */
export function stackSwapPlugins(
  swapPlugins: Record<string, unknown>
): Record<string, unknown> {
  if (e2eStackName() == null) return swapPlugins
  const out: Record<string, unknown> = { ...swapPlugins, rango: false }
  for (const id of ['thorchain', 'mayaprotocol']) {
    const init = out[id]
    if (!isPlainObject(init)) continue
    const { ninerealmsClientId: _dropped, ...rest } = init
    out[id] = rest
  }
  return out
}

/** The Help footer's stack line, or null without a stack. */
export function e2eStackLabel(): string | null {
  const name = e2eStackName()
  return name == null ? null : sprintf(lstrings.e2e_stack_label_1s, name)
}
