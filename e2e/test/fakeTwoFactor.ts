import {
  callCli,
  type CliOptions,
  type CliResult,
  type CliRunner
} from '../core/cliCalls'
import type { HierarchyNode } from '../core/device'
import { type FakeDevice, makeFakeDevice } from './fakeDevice'
import { cliAnswer } from './fakePeer'

// `fakeEdge.ts` acts out the 2FA scene too, among the rest of the app: a text
// that changes in the app changes in both.

/** A key of the shape the 2FA scene shows; no account has it. */
export const FAKE_KEY = 'ABCDEFGHIJKLMN23'

/** Where the row that shows and hides the key is, and a tap on its middle. */
const KEY_ROW = { x: 20, y: 400, width: 300, height: 40 }
export const KEY_ROW_POINT = '170, 420'

const ROOT_LOGIN_ID = 'rootLoginIdBase58'

const SETTINGS_LOCKED = ['Settings', 'Tap to Unlock Account Settings']
const PASSWORD_MODAL = [...SETTINGS_LOCKED, 'textInputModal.textInput']
const SETTINGS_OPEN = [
  'Settings',
  'Tap to Lock Account Settings',
  'Set Up 2-Factor Security'
]
const OFF = ['Protect your account with 2FA', 'Enable 2FA']
const ON = ['2FA is enabled', 'Show 2FA code', 'Disable 2FA']
const DISABLE_MODAL = [
  ...ON,
  'Are you sure you want to disable 2FA',
  '^Disable 2FA$'
]
const ALERT = ['A new device would like to log in to your account.', '^Deny$']
const NEW_PASSWORD = ['Your password is used to encrypt your account', '^SKIP$']
const NEW_PIN = ['Your PIN is a 4 digit code', '^SKIP$']

export interface FakeTwoFactorOptions {
  /** What the phone shows first; the 2FA scene with 2FA on by default. */
  start?: 'on' | 'settings'
  /** The key's row is labelled as an iPhone labels it: "Show 2FA code, ". */
  ios?: boolean
  /** The texts the scene shows as the key. */
  keys?: string[]
  /** Taps on "Show 2FA code" that the scene swallows before one works. */
  showFailures?: number
  /** The same, of "Hide 2FA code". */
  hideFailures?: number
  /**
   * How long the scene takes to draw a change, as when the app's JS thread is
   * busy: a read before then still shows the scene as it was.
   */
  renderMs?: number
  /**
   * Reads after the tap that hides the key with neither of its rows, as an
   * iPhone gives while it redraws the scene.
   */
  redrawReads?: number
  /**
   * What the password modal leaves: the rows unlocked at the scene's top by
   * default; `scrolled`, the scene scrolled past its first row until a
   * scroll up, as a short Android screen leaves it; `locked`, the rows still
   * locked, as a wrong password does.
   */
  unlock?: 'top' | 'scrolled' | 'locked'
  /** The phone never hears of a refused login. */
  noAlert?: boolean
  /** The login server lets the peer in without the key. */
  serverIgnoresTwoFactor?: boolean
  /** Turning 2FA off changes the phone alone. */
  serverKeepsTwoFactor?: boolean
  /** Which `account-info` call says the opposite of whether 2FA is on. */
  wrongInfoCall?: number
}

export interface FakeTwoFactor {
  device: FakeDevice
  cli: (args: string[], opts?: CliOptions) => Promise<CliResult>
  /** Each call the peer made, in the device's log too as `cli <command>`. */
  calls: Array<{ args: string[]; env: Record<string, string> }>
}

/**
 * A phone on Edge's 2FA scenes, and a CLI peer of the same account. The two
 * share a login server: a login the peer still has saved succeeds whatever
 * the server says, as core's does, and one the server refuses raises the
 * alert on the phone.
 */
export function makeFakeTwoFactor(
  options: FakeTwoFactorOptions = {},
  extraScreen: string[] = []
): FakeTwoFactor {
  const { start = 'on', keys = [FAKE_KEY] } = options
  let { showFailures = 0, hideFailures = 0 } = options
  const device = makeFakeDevice({
    screen: [...extraScreen, ...(start === 'on' ? ON : SETTINGS_LOCKED)],
    boundsOf: { 'Show 2FA code': KEY_ROW, 'Hide 2FA code': KEY_ROW }
  })
  // Each screen the scene has been told to show, from when it is drawn:
  const drawn = [{ at: -Infinity, screen: [...device.screen] }]
  const { renderMs } = options
  if (renderMs != null) {
    const read = device.hierarchy.bind(device)
    device.hierarchy = async () => {
      const now = Date.now()
      const real = [...device.screen]
      const { screen } = drawn.filter(({ at }) => at <= now).slice(-1)[0]
      device.screen.splice(0, device.screen.length, ...screen)
      try {
        return await read()
      } finally {
        device.screen.splice(0, device.screen.length, ...real)
      }
    }
  }
  let redrawReads = 0
  if (options.redrawReads != null) {
    const read = device.hierarchy.bind(device)
    device.hierarchy = async () => {
      const tree = await read()
      if (redrawReads <= 0) return tree
      redrawReads -= 1
      const children = tree.children?.filter(
        node => !/^(Show|Hide) 2FA code$/.test(node.text ?? '')
      )
      return { ...tree, children }
    }
  }
  if (options.ios === true) {
    const read = device.hierarchy.bind(device)
    device.hierarchy = async () => {
      const tree = await read()
      const label = (node: HierarchyNode): HierarchyNode =>
        /^(Show|Hide) 2FA code$/.test(node.text ?? '')
          ? { ...node, text: `${String(node.text)}, ` }
          : node
      return { ...tree, children: tree.children?.map(label) }
    }
  }
  const show = (texts: string[]): void => {
    device.screen.splice(0, device.screen.length, ...texts)
    drawn.push({ at: Date.now() + (renderMs ?? 0), screen: [...texts] })
  }

  let serverOn = start === 'on'
  let alertPending = false
  let peerSaved = true
  let peerSignedIn = true

  const { tapOn, pressKey, assertVisible, scrollUntilVisible } = {
    tapOn: device.tapOn.bind(device),
    pressKey: device.pressKey.bind(device),
    assertVisible: device.assertVisible.bind(device),
    scrollUntilVisible: device.scrollUntilVisible.bind(device)
  }
  let scrolledPastTop = false
  device.tapOn = async (...args) => {
    const result = await tapOn(...args)
    const { point, ...params } = args[0] as { text?: string; point?: string }
    const text =
      point === KEY_ROW_POINT
        ? device.screen.find(row => /^(Show|Hide) 2FA code$/.test(row))
        : params.text
    switch (text) {
      case 'Tap to Unlock Account Settings':
        show(PASSWORD_MODAL)
        break
      case 'Set Up 2-Factor Security':
        show(OFF)
        break
      case 'Enable 2FA':
        serverOn = true
        show(ON)
        break
      case 'Show 2FA code':
        if (showFailures-- > 0) break
        // The row a key is in has the key as its own text too, as on a phone:
        show([
          '2FA is enabled',
          'Hide 2FA code',
          ...keys.flatMap(key => [key, key]),
          'Disable 2FA'
        ])
        break
      case 'Hide 2FA code':
        if (hideFailures-- > 0) break
        redrawReads = options.redrawReads ?? 0
        show(ON)
        break
      case '^Deny$':
        show(NEW_PASSWORD)
        break
      case '^SKIP$':
        show(device.screen.includes(NEW_PASSWORD[0]) ? NEW_PIN : ON)
        break
      case 'Disable 2FA':
        show(DISABLE_MODAL)
        break
      case '^Disable 2FA$':
        if (options.serverKeepsTwoFactor !== true) serverOn = false
        show(OFF)
        break
      default:
        break
    }
    return result
  }
  device.pressKey = async (...args) => {
    const result = await pressKey(...args)
    if (device.screen.includes('textInputModal.textInput')) {
      const { unlock = 'top' } = options
      scrolledPastTop = unlock === 'scrolled'
      show(
        unlock === 'locked'
          ? SETTINGS_LOCKED
          : SETTINGS_OPEN.filter(
              text => !scrolledPastTop || text !== SETTINGS_OPEN[1]
            )
      )
    }
    return result
  }
  device.scrollUntilVisible = async (...args) => {
    const { direction } = args[0] as { direction?: string }
    if (scrolledPastTop && direction === 'UP') {
      scrolledPastTop = false
      show(SETTINGS_OPEN)
    }
    return await scrollUntilVisible(...args)
  }
  device.assertVisible = async (...args) => {
    // The alert shows when the phone next asks the server:
    if (alertPending && (args[0] as { text?: string }).text === ALERT[0]) {
      alertPending = false
      show(ALERT)
    }
    return await assertVisible(...args)
  }

  const calls: FakeTwoFactor['calls'] = []
  const runner: CliRunner = {
    run: async (args, env) => {
      calls.push({ args, env })
      device.log.push({ command: `cli ${args[0]}` })
      switch (args[0]) {
        case 'account-info':
          return cliAnswer({
            loggedIn: peerSignedIn,
            otpEnabled:
              calls.filter(call => call.args[0] === 'account-info').length ===
              options.wrongInfoCall
                ? !serverOn
                : serverOn,
            rootLoginId: ROOT_LOGIN_ID
          })
        case 'logout':
          peerSignedIn = false
          return cliAnswer({ ok: true })
        case 'forget-account':
          peerSaved = false
          return cliAnswer({ ok: true })
        default: {
          const allowed =
            peerSaved ||
            !serverOn ||
            options.serverIgnoresTwoFactor === true ||
            (env.EDGE_CLI_OTP_KEY != null && env.EDGE_CLI_OTP_KEY === keys[0])
          if (allowed) {
            peerSaved = true
            peerSignedIn = true
            return cliAnswer({ sessionId: 'sess_2' })
          }
          alertPending = options.noAlert !== true
          return {
            code: 3,
            stdout: '',
            stderr: JSON.stringify(
              { error: { code: 'OTP_REQUIRED', message: 'OTP', status: 403 } },
              null,
              2
            )
          }
        }
      }
    }
  }
  return {
    device,
    calls,
    cli: async (args, opts = {}) => await callCli(runner, args, opts, () => {})
  }
}
