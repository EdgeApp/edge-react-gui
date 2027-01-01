// Installing the composition's build on a leased device and pointing it at
// the stack (over devices.ts), in order:
//
//   1. the build is downloaded from the builds server once per build id into
//      `<buildsDir>/<build id>/` and reused from there. Runs on one machine
//      share that directory: a download holds its lock (dirLock.ts,
//      `<build dir>/edge-e2e.lock`), and Mason's library writes a part file
//      of its own, renamed into place once whole, so runs installing one
//      build at once download it once and never truncate each other's file;
//   2. the app is uninstalled, and so is the other Edge app
//      (co.edgesecure.app beside a develop build, app.edge.develop beside a
//      production one), which takes the same edge:// links (any answer but a
//      lease or key refusal or a Mason outage, as for an app that is not
//      there, is said and passed over); then the build is installed, which
//      uploads it to the device's node, but no byte the node already holds.
//      Uninstalling first is the standard flow, so a
//      device that holds a newer build (a downgrade) or one signed by another
//      key takes the run's build alike;
//   3. the app is attached, with that file as its `appFile`;
//   4. `clearState`;
//   5. `openLink edge://e2e/stack?name=<pNN>`. On Android, when other apps
//      also take edge:// links, Android's "Open with" chooser comes up
//      instead: the run taps the row whose text is exactly the installed
//      app's name ("Edge Develop" or "Edge", chooserAppOf), by its bounds
//      (Mason's text selectors match parts of a text, so "Edge" would also
//      find "Edge Develop"), then "Just once" where Android asks for it.
//      Android remembers the last choice: a chooser titled exactly "Open
//      with <name>" offers "Just once" for that app itself, and lists it
//      nowhere else, so the run taps "Just once" there instead of a row.
//      Mason's openLink cannot name a package yet (EdgeApp/mason#24);
//   6. a wait for "Test stack set", opening the link again up to
//      STACK_LINK_TRIES times. A "Test stack not set" answer (the app still
//      holds a login after clearState) stops the run at once as a harness
//      error, without another try. After the last try the phone's screen is
//      saved in the run's directory (`LINK_PICTURE`);
//   7. `killApp`, then `launchApp`. A failed kill or launch is tried once
//      more, as a new call with a new request id, after a detach and a
//      re-attach.
//
// `onStep` hears each phase as it begins, for the run's `setupFailed`.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import { type EdgeDevice, masonCodeOf } from '../core/device'
import { stackLinkOf } from '../core/stackLink'
import { DEVELOP_APP, PRODUCTION_APP } from './compositions/build/mason'
import { type LockOptions, withDirLock } from './compositions/dirLock'
import { settles } from './contain'
import type { DevicesClient } from './devices'
import { HarnessFault } from './errors'
import { mayAttachAgain, outageOf } from './masonOutage'

export type AppPhase = 'installApp' | 'clearState' | 'stackLink' | 'launch'

export interface AppsContext {
  devices: Pick<DevicesClient, 'install' | 'uninstall' | 'attach' | 'detach'>
  buildsDir: string
  /**
   * Downloads a build from the builds server to a file, which appears there
   * once it is whole, within BUILD_DOWNLOAD_MS (masonClient.ts
   * downloadBuild).
   */
  download: (buildId: number, path: string) => Promise<void>
  say: (line: string) => void
  /** No attach captures anything, as `NO_CAPTURES` says. */
  noCaptures?: boolean
  onStep?: (phase: AppPhase) => void
  /** Where the picture of a phone the stack link failed on goes: the run's directory. */
  pictureDir?: string
  /** Waits between looks for Android's chooser (tests pass a fake). */
  sleep?: (ms: number) => Promise<void>
  /** The build directory lock's options (tests pass fakes). */
  lock?: LockOptions
}

/**
 * How long a run waits for another run's download of the same build, past
 * the moment that download must end (BUILD_DOWNLOAD_MS).
 */
export const BUILD_LOCK_WAIT_MS = 30 * 60 * 1000

/**
 * How long a build's download may run in all, which `download` is given
 * (cli.ts): its lock names the moment this runs out, and the runs waiting
 * for it wait for it.
 */
export const BUILD_DOWNLOAD_MS = 60 * 60 * 1000

export const STACK_SET = 'Test stack set'
/**
 * The app's answer to the stack link while it holds a logged-in account or
 * a saved login: it saves no stack.
 */
export const STACK_REFUSED = 'Test stack not set'

/** Android's chooser for a link more than one app takes, and the apps' rows. */
export const CHOOSER_TITLE = 'Open with'
export const CHOOSER_PRODUCTION_APP = 'Edge'
export const CHOOSER_DEVELOP_APP = 'Edge Develop'
export const CHOOSER_ONCE = 'Just once'
export const CHOOSER_WAIT_MS = 5000
export const CHOOSER_SCROLLS = 3
const CHOOSER_POLL_MS = 500

/**
 * How many times the stack link is opened before "Test stack set" counts as
 * missing, and the wait between tries. clearState on a physical iPhone
 * uninstalls and reinstalls the app, and a link opened while the reinstall is
 * still "In progress" goes nowhere. A "Test stack not set" answer is not
 * tried again: the run stops at once as a harness error.
 */
export const STACK_LINK_TRIES = 3
export const STACK_LINK_RETRY_MS = 5000

interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

/** Every node whose text is exactly `text` and has bounds, in tree order. */
function nodesWithText(
  node: any,
  text: string,
  out: Array<{ id?: string; bounds: Bounds }> = []
): Array<{ id?: string; bounds: Bounds }> {
  if (node == null || typeof node !== 'object') return out
  if (node.text === text && node.bounds != null)
    out.push({ id: node.id, bounds: node.bounds })
  for (const child of Array.isArray(node.children) ? node.children : [])
    nodesWithText(child, text, out)
  return out
}

/** Android's label view for each app row in the chooser. */
const CHOOSER_ROW_ID = 'android:id/text1'

/** The name Android's chooser shows for an installed Edge app. */
export const chooserAppOf = (appId: string): string =>
  appId === DEVELOP_APP ? CHOOSER_DEVELOP_APP : CHOOSER_PRODUCTION_APP

/** The chooser's title when Android remembers an app as the last choice. */
export const chooserRemembered = (name: string): string =>
  `${CHOOSER_TITLE} ${name}`

/** Whether a node's text is the chooser's title: "Open with", or "Open with <app>". */
const isTitle = (node: any): boolean =>
  typeof node?.text === 'string' &&
  (node.text === CHOOSER_TITLE || node.text.startsWith(`${CHOOSER_TITLE} `))

/** The chooser's title node, if one is on screen. */
export function chooserTitle(node: any): any {
  if (node == null || typeof node !== 'object') return undefined
  if (isTitle(node)) return node
  for (const child of Array.isArray(node.children) ? node.children : []) {
    const found = chooserTitle(child)
    if (found != null) return found
  }
  return undefined
}

/** The first node `test` holds, depth first. */
function findNode(node: any, test: (node: any) => boolean): any {
  if (node == null || typeof node !== 'object') return undefined
  if (test(node)) return node
  for (const child of Array.isArray(node.children) ? node.children : []) {
    const found = findNode(child, test)
    if (found != null) return found
  }
  return undefined
}

/**
 * The chooser's own subtree: its resolver list, else the nearest node
 * holding its title and something beside it. A launcher icon behind the
 * chooser is outside it.
 */
export function chooserTree(tree: any): any {
  const list = findNode(
    tree,
    node => typeof node.id === 'string' && node.id.endsWith('resolver_list')
  )
  if (list != null) return list
  const holder = findNode(
    tree,
    node =>
      Array.isArray(node.children) &&
      node.children.length > 1 &&
      node.children.some(isTitle)
  )
  return holder
}

/**
 * The chooser row to tap: a row label (android:id/text1) whose text is
 * exactly the app's name, inside the chooser, whose centre is on the
 * screen. Undefined when none is.
 */
export function chooserRow(
  tree: any,
  screen: { width: number; height: number } | undefined,
  name: string
): Bounds | undefined {
  const onScreen = chooserRows(tree, name).filter(({ bounds: b }) => {
    const x = b.x + b.width / 2
    const y = b.y + b.height / 2
    return (
      x >= 0 &&
      y >= 0 &&
      (screen == null || (x < screen.width && y < screen.height))
    )
  })
  return onScreen[0]?.bounds
}

/** The chooser's row labels exactly `name`, on screen or not. */
const chooserRows = (
  tree: any,
  name: string
): Array<{ id?: string; bounds: Bounds }> =>
  nodesWithText(chooserTree(tree), name).filter(
    node => node.id === CHOOSER_ROW_ID
  )

/** Whether any text in the tree holds `text` (as Mason's selectors match). */
const showsText = (node: any, text: string): boolean =>
  findNode(
    node,
    item => typeof item.text === 'string' && item.text.includes(text)
  ) != null

/**
 * When Android's "Open with" chooser is on screen, opens the link in the
 * app the chooser calls `name`: a tap on its row's centre, then "Just once"
 * if Android asks.
 */
export async function pickChooserApp(
  ctx: Pick<AppsContext, 'say' | 'sleep'>,
  deviceId: string,
  device: EdgeDevice,
  name: string
): Promise<void> {
  // The chooser is drawn a moment after the link is opened: look until it
  // or the app's own answer, set or refused, is on screen, for up to
  // CHOOSER_WAIT_MS.
  const sleep =
    ctx.sleep ??
    (async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  let tree = await device.hierarchy()
  for (
    let waited = 0;
    waited < CHOOSER_WAIT_MS &&
    chooserTitle(tree) == null &&
    !showsText(tree, STACK_SET) &&
    !showsText(tree, STACK_REFUSED);
    waited += CHOOSER_POLL_MS
  ) {
    await sleep(CHOOSER_POLL_MS)
    tree = await device.hierarchy()
  }
  // Android titles it "Open with", or "Open with <the app used last>":
  const title = chooserTitle(tree)
  if (title == null) return
  // The app was the last choice: "Just once" opens the link in it, and it is
  // in no row of the list below:
  const remembered = chooserRemembered(name)
  if (title.text === remembered) {
    ctx.say(`${deviceId}: "${remembered}" chooser; tapping "${CHOOSER_ONCE}"`)
    await device.tapOn({ text: CHOOSER_ONCE })
    return
  }
  // Android may lay the list out with the row below the fold: scroll the
  // chooser up and look again, a few times.
  const screen = await device.screenSize()
  let row = chooserRow(tree, screen, name)
  for (let tries = 0; row == null && tries < CHOOSER_SCROLLS; ++tries) {
    if (screen == null) break
    const x = Math.round(screen.width / 2)
    await device.swipe({
      startX: x,
      startY: Math.round(screen.height * 0.85),
      endX: x,
      endY: Math.round(screen.height * 0.45),
      duration: 400
    })
    tree = await device.hierarchy()
    row = chooserRow(tree, screen, name)
  }
  if (row == null) {
    const seen = chooserRows(tree, name)
      .map(({ bounds: b }) => `${b.x},${b.y} ${b.width}x${b.height}`)
      .join('; ')
    throw new HarnessFault(
      `${deviceId}: Android's "${CHOOSER_TITLE}" chooser shows no "${name}" row on its ${
        screen == null ? 'screen' : `${screen.width}x${screen.height} screen`
      } after ${CHOOSER_SCROLLS} scrolls (${
        seen === '' ? 'no such row at all' : `rows at ${seen}`
      })`
    )
  }
  const point = `${Math.round(row.x + row.width / 2)},${Math.round(
    row.y + row.height / 2
  )}`
  ctx.say(`${deviceId}: "${CHOOSER_TITLE}" chooser; tapping "${name}"`)
  await device.tapOn({ point })
  await device.tapOn({ text: CHOOSER_ONCE, optional: true })
}

const EXTENSIONS: Record<string, string> = { ios: 'ipa', android: 'apk' }

/**
 * The build's file, downloaded once per build id into `<buildsDir>/<id>/`
 * and reused after that (a partial download is never taken for one). The
 * download holds the directory's lock, which names when it must end
 * (BUILD_DOWNLOAD_MS), and Mason's library writes a part file of its own,
 * `<file>.part-<uuid>`, renamed into place once whole; a run that waited for
 * the lock finds the finished file and reuses it. Part files found there
 * under the lock are a killed run's (only the holder writes one), and are
 * removed, those an older runner named `<file>.<run id>.part` among them. A
 * bare `<file>.part` is left alone, as a still older runner, which takes no
 * lock, may be writing it.
 */
export async function localBuild(
  ctx: Pick<AppsContext, 'buildsDir' | 'download' | 'say' | 'lock'>,
  build: { id: number; platform: string }
): Promise<string> {
  const dir = join(ctx.buildsDir, String(build.id))
  const kept = (): string | undefined => {
    const name = existsSync(dir)
      ? readdirSync(dir).find(file => /\.(ipa|apk)$/.test(file))
      : undefined
    return name == null ? undefined : join(dir, name)
  }
  const reuse = (path: string): string => {
    ctx.say(`build ${build.id}: reusing ${path}`)
    return path
  }
  const before = kept()
  if (before != null) return reuse(before)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const name = `edge-${build.id}.${EXTENSIONS[build.platform] ?? 'app'}`
  const file = join(dir, name)
  return await withDirLock(
    dir,
    async () => {
      const after = kept()
      if (after != null) return reuse(after)
      for (const left of readdirSync(dir).filter(
        entry =>
          entry.startsWith(`${name}.part-`) ||
          (entry.startsWith(`${name}.`) &&
            entry.endsWith('.part') &&
            entry !== `${name}.part`)
      ))
        rmSync(join(dir, left), { force: true })
      ctx.say(`build ${build.id}: downloading from the builds server`)
      await ctx.download(build.id, file)
      ctx.say(`build ${build.id}: downloaded`)
      return file
    },
    {
      say: ctx.say,
      waitMs: BUILD_LOCK_WAIT_MS,
      ...ctx.lock,
      label: `build ${build.id}`,
      step: 'its download',
      holdMs: BUILD_DOWNLOAD_MS
    }
  )
}

/** The other Edge app, which takes the same links, or none for another app. */
export const otherEdgeApp = (appId: string): string | undefined =>
  appId === DEVELOP_APP
    ? PRODUCTION_APP
    : appId === PRODUCTION_APP
    ? DEVELOP_APP
    : undefined

/**
 * Uninstall answers that fail the setup: the lease is the trouble, or the
 * device's engine forbids the call (`FORBIDDEN`). A Mason outage (`outageOf`)
 * fails it too. So does a refused key, which comes as a `Blocked`, not as a
 * code of Mason's.
 */
const UNINSTALL_FATAL = new Set([
  'LEASE_REQUIRED',
  'LEASE_EXPIRED',
  'LEASE_NOT_STARTED',
  'FORBIDDEN'
])

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Uninstalls the app and the other Edge app, then installs the build, which
 * uploads it to the device's node.
 */
export async function installBuild(
  ctx: AppsContext,
  deviceId: string,
  file: string,
  app: { appId: string }
): Promise<void> {
  ctx.onStep?.('installApp')
  const other = otherEdgeApp(app.appId)
  for (const appId of other == null ? [app.appId] : [app.appId, other]) {
    try {
      await ctx.devices.uninstall(deviceId, { appId })
      ctx.say(`${deviceId}: uninstalled ${appId}`)
    } catch (error) {
      const code = masonCodeOf(error)
      // No answer of Mason's: a refused key (`Blocked`), or the runner's own:
      if (code == null) throw error
      // A lost lease and an engine's refusal fail the install alike, and
      // after a Mason outage that outlasted the ride it would fail too:
      if (UNINSTALL_FATAL.has(code) || outageOf(error) != null) throw error
      // Anything else Mason answers is said and passed over, since no one has
      // yet seen what it answers for an app that is not there:
      ctx.say(
        `${deviceId}: uninstall ${appId} passed over: ${messageOf(error)}`
      )
    }
  }
  await ctx.devices.install(deviceId, { app: file })
  ctx.say(`${deviceId}: installed`)
}

/**
 * Runs `killApp` or `launchApp`; a failure is tried once more on a fresh
 * attach (a detach, then an attach), as a new call. A second failure is a
 * harness error naming both.
 */
async function appStep(
  ctx: AppsContext,
  state: { deviceId: string; device: EdgeDevice },
  name: 'killApp' | 'launchApp',
  appId: string,
  reattach: () => Promise<EdgeDevice>
): Promise<void> {
  try {
    await state.device[name]({ appId })
  } catch (error) {
    ctx.say(
      `${name} failed on ${state.deviceId} (${messageOf(
        error
      )}); re-attaching and trying once more`
    )
    try {
      state.device = await reattach()
      await state.device[name]({ appId })
    } catch (again) {
      throw new HarnessFault(
        `${name} ${appId} failed twice on ${
          state.deviceId
        }, re-attached between: ${messageOf(error)}; then ${messageOf(again)}`
      )
    }
  }
}

/** An app as it is installed on a device. */
export interface InstalledApp {
  deviceId: string
  platform: 'ios' | 'android'
  appId: string
}

/** A device's `appStep` state and its re-attach, from a fresh attach. */
async function attachApp(
  ctx: AppsContext,
  app: InstalledApp,
  { noCaptures = ctx.noCaptures }: { noCaptures?: boolean } = {}
): Promise<{
  state: { deviceId: string; device: EdgeDevice }
  reattach: () => Promise<EdgeDevice>
}> {
  const { deviceId, platform, appId } = app
  const attach = async (): Promise<EdgeDevice> =>
    await ctx.devices.attach(deviceId, { platform, appId, noCaptures })
  return {
    state: { deviceId, device: await attach() },
    reattach: async () => {
      await ctx.devices.detach(deviceId).catch(() => undefined)
      return await attach()
    }
  }
}

/**
 * Stops the app an earlier scenario left running, on a fresh attach. A kill
 * that fails is tried once more, as pointAtStack's is.
 */
export async function stopApp(
  ctx: AppsContext,
  app: InstalledApp
): Promise<void> {
  const { state, reattach } = await attachApp(ctx, app)
  ctx.say(`${app.deviceId}: killApp ${app.appId}, left by the last scenario`)
  await appStep(ctx, state, 'killApp', app.appId, reattach)
}

/**
 * The longest a phone is held for its app to stop: one that shows a key, or
 * whose app is on a stack that outlives a `run`. `INTERRUPTED_WAIT_MS`
 * (lanes.ts) holds it for the first alone, since a lane never does the second:
 * raise that one with it.
 */
export const HIDE_KEYS_MS = 30_000

/** How often `stopAppWithin` asks for a phone that Mason does not answer for. */
export const HIDE_KEYS_ATTACHES = 3

/**
 * Stops a scenario's app before its phone is let go: one that shows a key or a
 * seed, which the phone's next holder, whose attach may capture again, would
 * find on the screen, or any app on a stack that goes on. Nothing is captured.
 * `which` says in a failure's line why the app had to stop. Answers whether it
 * stopped. Never throws, and takes at most `ms`, since the phone and the stack
 * are let go after it.
 *
 * The client may be the one that sends nothing again, and its connection may
 * have closed since the scenario's last call, so an attach that does not get
 * through (`mayAttachAgain`) is sent again. An attach is safe twice.
 */
export async function stopAppWithin(
  ctx: AppsContext,
  app: InstalledApp,
  which: 'that shows a key' | 'on a kept stack',
  ms: number = HIDE_KEYS_MS
): Promise<boolean> {
  const sleep =
    ctx.sleep ??
    (async (wait: number) => {
      await new Promise(resolve => setTimeout(resolve, wait))
    })
  let isLate = false
  const attach: DevicesClient['attach'] = async (...args) => {
    for (let tries = 1; ; ++tries) {
      try {
        return await ctx.devices.attach(...args)
      } catch (error) {
        if (tries === HIDE_KEYS_ATTACHES || !mayAttachAgain(error)) throw error
        ctx.say(
          `${app.deviceId}: Mason did not answer the attach that stops the app; asking again`
        )
      }
      await sleep(1_000)
      if (isLate) throw new HarnessFault('out of time')
    }
  }
  const devices = { ...ctx.devices, attach }
  try {
    const work = stopApp({ ...ctx, devices, noCaptures: true }, app)
    if (!(await settles(work, ms))) {
      isLate = true
      throw new HarnessFault(`no answer within ${ms / 1000} s`)
    }
    await work
    return true
  } catch (error) {
    ctx.say(
      `${app.deviceId}: could not stop the app ${which}: ${messageOf(error)}`
    )
    return false
  }
}

/** What makes a run or a lane a harness error when `stopAppWithin` could not. */
export const keyMayShow = ({ deviceId }: InstalledApp): string =>
  `${deviceId} may still show a key or a seed`

/**
 * Clears the app on a phone a lane signed in to a secret world's account on,
 * before the phone goes back to Mason: else the next holder would open Edge
 * to that account's username, its login stash (the PIN key with it) still on
 * the phone. `clearState`, on a fresh attach; when either fails, an
 * uninstall, which needs no attach (installBuild's), and the next run installs
 * the app again. Throws when the uninstall fails too.
 */
export async function clearApp(
  ctx: AppsContext,
  app: InstalledApp
): Promise<void> {
  const { deviceId, appId } = app
  ctx.say(`${deviceId}: clearState ${appId}, signed in to a secret world`)
  try {
    const { state } = await attachApp(ctx, app)
    await state.device.clearState({ appId })
    return
  } catch (error) {
    ctx.say(
      `${deviceId}: clearState ${appId} failed (${messageOf(
        error
      )}), so it is uninstalled`
    )
  }
  await ctx.devices.uninstall(deviceId, { appId })
  ctx.say(`${deviceId}: uninstalled ${appId}`)
}

/**
 * Puts a phone back as a scenario should leave it, for one that could not:
 * the notifications away and the home screen up, then a detach, which ends a
 * recording left running. Nothing is captured meanwhile, since the scenario may
 * have left the phone's pictures or a key on screen. On an iPhone, Notification
 * Center is the Cover Sheet: while it is down the phone counts as locked, and
 * the next stack link fails.
 */
export async function putPhoneBack(
  ctx: AppsContext,
  app: InstalledApp
): Promise<void> {
  const { state } = await attachApp(ctx, app, { noCaptures: true })
  const { device } = state
  ctx.say(`${app.deviceId}: back to the home screen`)
  try {
    if (app.platform === 'ios')
      await device.swipe({ start: '50%, 99%', end: '50%, 20%' })
    await device.pressKey({ key: 'Home' })
  } finally {
    await ctx.devices.detach(app.deviceId)
  }
}

/** The picture's file in `pictureDir`. */
export const LINK_PICTURE = 'stack-link-failed.png'

/**
 * Saves what the phone shows when the stack link never took, since the error
 * says only what is not there. The link's own error matters more, so a picture
 * that cannot be taken or saved is only said. A run that must capture nothing
 * gets none.
 */
async function saveLinkPicture(
  ctx: AppsContext,
  deviceId: string,
  device: EdgeDevice
): Promise<void> {
  if (ctx.pictureDir == null || ctx.noCaptures === true) return
  const file = join(ctx.pictureDir, LINK_PICTURE)
  try {
    writeFileSync(file, await device.screenshot(), { mode: 0o600 })
    ctx.say(`${deviceId}: the screen after the link: ${file}`)
  } catch (error) {
    ctx.say(`${deviceId}: no picture of the screen: ${messageOf(error)}`)
  }
}

/**
 * Attaches the installed app and points it at the stack: clearState, the
 * stack link, the wait for "Test stack set" (up to STACK_LINK_TRIES links; a
 * "Test stack not set" refusal is a HarnessFault at once, with no other
 * try), then a kill and a launch so its fresh launch reads the saved stack.
 * Answers the device the launch ran on.
 */
export async function pointAtStack(
  ctx: AppsContext,
  options: {
    deviceId: string
    platform: 'ios' | 'android'
    appId: string
    stackName: string
  }
): Promise<EdgeDevice> {
  const { deviceId, platform, appId } = options
  const { state, reattach } = await attachApp(ctx, options)
  const { device } = state
  ctx.onStep?.('clearState')
  ctx.say(`${deviceId}: clearState ${appId}`)
  await device.clearState({ appId })
  ctx.onStep?.('stackLink')
  const link = stackLinkOf(options.stackName)
  const sleep =
    ctx.sleep ??
    (async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  for (let tries = 1; ; ++tries) {
    ctx.say(`${deviceId}: openLink ${link}`)
    await device.openLink({ link })
    if (platform === 'android')
      await pickChooserApp(ctx, deviceId, device, chooserAppOf(appId))
    try {
      await device.assertVisible({ text: STACK_SET })
      break
    } catch (error) {
      // The app refused the link: opening it again changes nothing. A
      // screen that cannot be read is no refusal:
      const screen = await device.hierarchy().catch(() => undefined)
      if (showsText(screen, STACK_REFUSED))
        throw new HarnessFault(
          `${appId} on ${deviceId} refused the stack link ("${STACK_REFUSED}"): it still holds a logged-in account or a saved login after clearState`
        )
      if (tries >= STACK_LINK_TRIES) {
        await saveLinkPicture(ctx, deviceId, device)
        throw error
      }
      ctx.say(
        `${deviceId}: no "${STACK_SET}" after the link (try ${tries} of ${STACK_LINK_TRIES}); opening it again in ${
          STACK_LINK_RETRY_MS / 1000
        }s`
      )
      await sleep(STACK_LINK_RETRY_MS)
    }
  }
  ctx.say(`${deviceId}: ${STACK_SET}`)
  ctx.onStep?.('launch')
  ctx.say(`${deviceId}: killApp ${appId}`)
  await appStep(ctx, state, 'killApp', appId, reattach)
  ctx.say(`${deviceId}: launchApp ${appId}`)
  await appStep(ctx, state, 'launchApp', appId, reattach)
  return state.device
}
