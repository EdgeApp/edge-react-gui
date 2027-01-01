import type { CliResult } from '../core/cliCalls'
import { WELCOME_TEXT } from '../rigs/launch'
import { SIGN_IN_TEXT } from '../rigs/login'
import { TERMS } from '../rigs/signUp'
import type { FakeApp, FakeNode } from './fakeApp'
import { cliAnswer, FRESH_ACCOUNT } from './fakePeer'

/** One behaviour of the app that a test breaks. */
export type Bug =
  // The 2FA scene:
  | 'copySaysNothing'
  | 'toastMissedOnce'
  | 'backTurnsOff'
  | 'disableNeverAsks'
  | 'cancelTurnsOff'
  | 'confirmKeepsOn'
  | 'sameKeyAgain'
  | 'serverHasOtherKey'
  // Account creation:
  | 'shortNamePasses'
  | 'nonAsciiNamePasses'
  | 'takenNamePasses'
  | 'capitalsStay'
  | 'losesFirstLetter'
  | 'losesFirstLetterOnce'
  | 'weakPasswordPasses'
  | 'mismatchPasses'
  | 'backLosesName'
  | 'lettersRefused'
  | 'letterInPin'
  | 'threeTermsPass'
  | 'reviewStaysShut'
  | 'reviewStaysOpen'
  | 'logoutToCreation'
  | 'ipCardStays'
  // A guest account:
  | 'skipAsksName'
  | 'noCard'
  | 'tabsFloat'
  | 'noUsername'
  | 'otherNameInSettings'
  | 'guestHasSettings'
  | 'guestHasPinLogin'
  | 'guestConnects'
  | 'cardStaysAway'
  | 'guestForgotten'
  // The password reminder:
  | 'remindsAtOnce'
  | 'neverReminds'
  | 'notInCenter'
  | 'anyPasswordPasses'
  | 'forgotDoesNothing'
  | 'cardStays'
  | 'asksAgainAtOnce'
  | 'countKeepsOn'
  | 'changeStaysOnPhone'
  // The password login:
  | 'blankPasswordPasses'
  | 'unknownNameToldApart'
  | 'wrongPasswordPasses'

type Scene =
  | 'welcome'
  | 'slideOne'
  | 'slideTwo'
  | 'signIn'
  | 'name'
  | 'password'
  | 'pin'
  | 'terms'
  | 'creating'
  | 'wallets'
  | 'pinLogin'
  | 'home'
  | 'assets'
  | 'settings'
  | 'otp'
  | 'connections'
  | 'center'
  | 'changePassword'

type Modal =
  | 'unlock'
  | 'disable'
  | 'backup'
  | 'beforeAction'
  | 'scanner'
  | 'reminder'
  | 'passwordChanged'

interface Account {
  /** None for a guest. */
  username?: string
  password?: string
  pin: string
  otpKey?: string
}

/** The PIN login's own keys. */
const KEYPAD = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']

/** The keys the 2FA scene shows, one for each time 2FA goes on. */
export const OTP_KEYS = ['ABCDEFGHIJKLMN23', 'BCDEFGHIJKLMNO34']

const UNNAMED = 'undefined.textInput'
const UNNAMED_CLEAR = 'undefined.clearIcon'
const NAME = 'usernameFormField.textInput'
const PASSWORD = 'passwordFormField.textInput'
const PASSWORD_CLEAR = 'passwordFormField.clearIcon'
const UNLOCK = 'textInputModal.textInput'
const BACK = 'headerLeftButton'

const texts = (...all: string[]): FakeNode[] => all.map(text => ({ text }))
const strong = (password: string): boolean =>
  password.length >= 16 ||
  (password.length >= 10 &&
    /[0-9]/.test(password) &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password))

export interface FakeEdge extends FakeApp {
  /** Each CLI call the scenario made. */
  calls: string[]
}

/**
 * As much of Edge as the account scenarios touch: its sign-in and account
 * creation, Home and the side menu, Settings, the 2FA scene, and what a guest
 * and the password reminder see. Each test breaks one behaviour with `bugs`.
 * The login server is part of it, and has the CLI's fresh account.
 */
export function makeFakeEdge(...bugs: Bug[]): FakeEdge {
  const has = (bug: Bug): boolean => bugs.includes(bug)

  const server: Account[] = [{ ...FRESH_ACCOUNT }]
  const saved: Account[] = []
  let account: Account | undefined
  let scene: Scene = 'welcome'
  let modal: Modal | undefined
  let drawer = false
  let listOpen = false
  let unlocked = false

  /** What each field holds, by its id and its place among those of that id. */
  let fields: Record<string, string> = {}
  let focus = ''
  let message = ''
  let letterLost = false

  const draft: Partial<Account> = {}
  let pinTyped = ''
  let terms: string[] = []
  let infoOpen = false

  let otpOn = false
  let keyShown = false
  let toast = false
  let copies = 0
  let enables = 0

  /** The password the phone was changed to, whatever the server has. */
  let phonePassword: string | undefined

  /** A new account's card about IP validation, until it is swiped away. */
  let ipCard = false
  let cardHidden = false
  let reminder = false
  let pinLogins = 0
  let loginsAllowed = 2

  const field = (id: string, nth = 0): string => fields[`${id}#${nth}`] ?? ''
  const go = (next: Scene): void => {
    scene = next
    fields = {}
    focus = ''
    message = ''
    if (next === 'name') fields[`${UNNAMED}#0`] = draft.username ?? ''
    if (next === 'pin') pinTyped = ''
  }
  const guestName = (): string =>
    has('noUsername') ? 'No Username' : 'Guest Account (xYz)'
  const nameOf = ({ username }: Account): string => username ?? guestName()

  function enter(next: Account): void {
    account = next
    if (!saved.includes(next)) saved.push(next)
    unlocked = false
    cardHidden = cardHidden && has('cardStaysAway')
    go('home')
  }

  function checkName(): string {
    const name = field(UNNAMED)
    if (name === '') return ''
    if (name.length < 3 && !has('shortNamePasses')) {
      return 'Minimum 3 characters'
    }
    if (!/^[\x20-\x7E]*$/.test(name) && !has('nonAsciiNamePasses')) {
      return 'Must only be ascii characters'
    }
    const taken = server.some(({ username }) => username === name)
    if (taken) return 'Username already exists'
    return 'Username available'
  }

  function nameDone(): void {
    const refused = checkName() !== 'Username available'
    const passes = has('takenNamePasses') && checkName().includes('exists')
    if (refused && !passes) return
    draft.username = field(UNNAMED)
    go('password')
  }

  function passwordDone(): void {
    const [first, second] = [field(UNNAMED), field(UNNAMED, 1)]
    if (!strong(first) && !has('weakPasswordPasses')) return
    if (has('lettersRefused') && !/[0-9]/.test(first)) return
    if (first !== second && !has('mismatchPasses')) return
    if (scene === 'changePassword') {
      phonePassword = first
      if (account != null && !has('changeStaysOnPhone'))
        account.password = first
      modal = 'passwordChanged'
      return
    }
    draft.password = first
    go('pin')
  }

  function signIn(): void {
    const username = field(NAME)
    const password = field(PASSWORD)
    const found = server.find(entry => entry.username === username)
    if (found == null) {
      message = has('unknownNameToldApart')
        ? 'Account does not exist'
        : 'Invalid username or password'
      return
    }
    const right =
      found.password === password ||
      (password === '' && has('blankPasswordPasses')) ||
      (password !== '' && has('wrongPasswordPasses'))
    if (!right) {
      message = 'Invalid username or password'
      return
    }
    enter(found)
  }

  function pinDigit(digit: string): void {
    pinTyped += digit
    if (pinTyped.length < 4) return
    const last = saved[saved.length - 1]
    if (pinTyped === last.pin) {
      pinLogins += 1
      const due = pinLogins >= (has('remindsAtOnce') ? 1 : loginsAllowed)
      if (last.username != null && due && !has('neverReminds')) reminder = true
      enter(last)
    } else message = 'Invalid PIN'
    pinTyped = ''
  }

  function checkReminder(): void {
    const right = phonePassword ?? account?.password
    if (field(UNNAMED) !== right && !has('anyPasswordPasses')) {
      message = 'Invalid Password'
      return
    }
    modal = undefined
    reminder = has('cardStays')
    pinLogins = 0
    loginsAllowed = has('asksAgainAtOnce') ? 1 : 4
  }

  const sceneNodes = (): FakeNode[] => {
    const back = { id: BACK, text: 'Help' }
    const two = (id: string): FakeNode[] => [
      { id, text: field(id, 0) },
      { id, text: field(id, 1) }
    ]
    const tabs = texts('Home', 'Assets')
    const menu = [{ id: 'chevronBack' }, { id: 'sideMenuButton' }]
    const guest = account != null && account.username == null
    switch (scene) {
      case 'welcome':
        return texts(WELCOME_TEXT, 'Get Started', SIGN_IN_TEXT)
      case 'slideOne':
        return texts(
          'Skip',
          'Say goodbye to writing down insecure backups on paper. With',
          'Next'
        )
      case 'slideTwo':
        return texts(
          'Skip',
          'Edge has zero access to user funds, which',
          'Next'
        )
      case 'signIn':
        return [
          back,
          { id: NAME, text: field(NAME) },
          { id: PASSWORD, text: field(PASSWORD).replace(/./g, '*') },
          { id: PASSWORD_CLEAR },
          ...texts(message, 'Login', 'Create account')
        ]
      case 'name':
        return [
          back,
          ...(has('tabsFloat') ? texts('Assets') : []),
          ...texts('Choose Username'),
          { id: UNNAMED, text: field(UNNAMED) },
          { id: UNNAMED_CLEAR },
          ...texts(checkName(), 'Next')
        ]
      case 'password':
      case 'changePassword':
        return [
          back,
          ...texts(scene === 'password' ? 'Set Password' : 'Change Password'),
          ...two(UNNAMED),
          { id: UNNAMED_CLEAR },
          { id: UNNAMED_CLEAR },
          ...texts('Next')
        ]
      case 'pin':
        return [
          back,
          ...texts('Set PIN', 'Your PIN is a 4 digit code used to log in'),
          ...(pinTyped.length === 4 ? texts('Next') : [])
        ]
      case 'terms': {
        const needed = has('threeTermsPass') ? 3 : 4
        return [
          back,
          ...texts(
            'Account Confirmation',
            'Review: Terms of Use (Tap each circle to agree)',
            ...TERMS
          ),
          ...(terms.length >= needed
            ? texts(
                'I have read, understood, and agree to the Terms of Use',
                'Confirm'
              )
            : [])
        ]
      }
      case 'creating':
        return [
          ...texts(
            'Review',
            infoOpen ? 'Hide account information' : 'View account information'
          ),
          ...(infoOpen ? texts(draft.username ?? '') : []),
          ...texts('Create')
        ]
      case 'wallets':
        return [...texts('Choose Wallets to Add'), { id: 'nextButton' }]
      case 'pinLogin':
        return texts(
          'Exit PIN',
          nameOf(saved[saved.length - 1]),
          message,
          ...KEYPAD
        )
      case 'home':
      case 'assets':
        return [
          ...menu,
          ...texts(
            ...(scene === 'home'
              ? ['Buy Crypto']
              : [
                  'My Bitcoin',
                  'My Bitcoin Cash',
                  // The card takes the scroll that would bring these up:
                  ...(ipCard ? [] : ['My Dash', 'My Ether', 'My Litecoin'])
                ])
          ),
          ...(ipCard ? [{ id: 'notifIp2Fa' }] : []),
          ...(guest && !cardHidden && !has('noCard')
            ? [{ id: 'notifBackup', text: 'Create Username & Password' }]
            : []),
          ...(reminder ? [{ id: 'notifPassword' }] : []),
          ...tabs
        ]
      case 'settings': {
        const name = has('otherNameInSettings')
          ? 'Guest Account (abc)'
          : nameOf(account!)
        return [
          ...menu,
          ...texts(`Account: ${name}`),
          ...(guest ? texts('Back Up Account') : []),
          ...(guest && !has('guestHasSettings')
            ? []
            : texts(
                unlocked
                  ? 'Tap to Lock Account Settings'
                  : 'Tap to Unlock Account Settings',
                'Change Password',
                'Set Up 2-Factor Security'
              )),
          ...texts('Default Currency'),
          ...(guest && !has('guestHasPinLogin') ? [] : texts('PIN Re-login')),
          ...texts('Contacts Access')
        ]
      }
      case 'otp':
        return [
          ...menu,
          ...(otpOn
            ? [
                ...texts(
                  '2FA is enabled',
                  keyShown ? 'Hide 2FA code' : 'Show 2FA code'
                ),
                ...(keyShown ? texts(account?.otpKey ?? '') : []),
                ...texts('Disable 2FA')
              ]
            : texts('Protect your account with 2FA', 'Enable 2FA')),
          ...(toast ? texts('2FA code successfully copied to clipboard') : [])
        ]
      case 'center':
        return [
          ...menu,
          ...texts('Pinned'),
          ...(reminder && !has('notInCenter')
            ? texts('Security Check: Tap to verify password.')
            : [])
        ]
      case 'connections':
        return [...menu, ...texts('WalletConnect', 'New Connection')]
    }
  }

  const modalNodes = (): FakeNode[] => {
    const close = { id: 'modal-close-button' }
    switch (modal) {
      case undefined:
        return []
      case 'unlock':
        return [{ id: UNLOCK, text: field(UNLOCK) }]
      case 'disable':
        return texts(
          'Are you sure you want to disable 2FA?',
          '2FA is recommended to keep your device secure from unauthorized access from other devices.',
          'Disable 2FA',
          'Cancel'
        )
      case 'backup':
        return texts(
          'Create Full Account',
          'Back Up Account',
          'Learn More',
          'Continue with Guest Account'
        )
      case 'beforeAction':
        return [
          close,
          ...texts(
            'Create Full Account',
            'Create a username and password to continue.'
          )
        ]
      case 'scanner':
        return texts('Scan QR Code')
      case 'reminder':
        return [
          ...texts('Verify your password'),
          { id: UNNAMED, text: field(UNNAMED) },
          { id: UNNAMED_CLEAR },
          ...texts(message, 'Check Password', 'I Forgot. Change Password')
        ]
      case 'passwordChanged':
        return texts('Password Changed', 'OK')
    }
  }

  const drawerNodes = (): FakeNode[] =>
    drawer
      ? [
          ...texts('Close drawer'),
          // A guest alone on the phone has no row there:
          ...(account?.username != null || saved.length > 1
            ? texts(nameOf(account!))
            : []),
          { id: 'downArrow' },
          ...(listOpen
            ? texts(
                ...saved
                  .filter(
                    entry =>
                      entry !== account &&
                      !(has('guestForgotten') && entry.username == null)
                  )
                  .map(nameOf)
              )
            : []),
          ...texts('Notifications', 'WalletConnect', 'Settings', 'Logout')
        ]
      : []

  function tapText(text: string): void {
    // The modal is on top, so its buttons come first:
    if (modal != null) {
      switch (text) {
        case 'Disable 2FA':
          modal = undefined
          otpOn = has('confirmKeepsOn')
          return
        case 'Cancel':
          modal = undefined
          if (has('cancelTurnsOff')) otpOn = false
          return
        case 'Back Up Account':
          modal = undefined
          go('name')
          return
        case 'Continue with Guest Account':
          modal = undefined
          return
        case 'Check Password':
          checkReminder()
          return
        case 'I Forgot. Change Password':
          if (has('forgotDoesNothing')) return
          modal = undefined
          reminder = false
          pinLogins = 0
          loginsAllowed = has('countKeepsOn') ? 1 : 2
          go('changePassword')
          return
        case 'OK':
          modal = undefined
          go('home')
          return
        default:
          return
      }
    }
    if (drawer) {
      if (text === 'Settings') go('settings')
      else if (text === 'WalletConnect') go('connections')
      else if (text === 'Notifications') go('center')
      else if (text === 'Logout') {
        go(has('logoutToCreation') ? 'name' : 'pinLogin')
      } else return
      drawer = false
      listOpen = false
      return
    }
    switch (text) {
      case 'Get Started':
        go('slideOne')
        return
      case 'Skip':
        go(has('skipAsksName') ? 'name' : 'pin')
        return
      case SIGN_IN_TEXT:
      case 'Exit PIN':
        go('signIn')
        return
      case 'Create account':
        go('name')
        return
      case 'Next':
        if (scene === 'slideOne') go('slideTwo')
        else if (scene === 'name') nameDone()
        else if (scene === 'password') passwordDone()
        else if (scene === 'pin') {
          draft.pin = pinTyped
          if (draft.username == null) {
            const guest = { pin: pinTyped }
            pinTyped = ''
            saved.push(guest)
            account = guest
            go('wallets')
          } else go('terms')
        }
        return
      case 'Confirm':
        go('creating')
        return
      case 'View account information':
        infoOpen = !has('reviewStaysShut')
        return
      case 'Hide account information':
        infoOpen = has('reviewStaysOpen')
        return
      case 'Create': {
        const made = { ...draft, pin: draft.pin ?? '' }
        pinTyped = ''
        server.push(made)
        saved.push(made)
        account = made
        ipCard = true
        go('wallets')
        return
      }
      case 'Home':
        go('home')
        return
      case 'Assets':
        go('assets')
        return
      case 'Tap to Unlock Account Settings':
        modal = 'unlock'
        return
      case 'Back Up Account':
        modal = 'backup'
        return
      case 'Set Up 2-Factor Security':
        go('otp')
        return
      case 'Enable 2FA':
        otpOn = true
        if (account != null) {
          account.otpKey = OTP_KEYS[has('sameKeyAgain') ? 0 : enables++]
        }
        return
      case 'Show 2FA code':
        keyShown = true
        return
      case 'Hide 2FA code':
        keyShown = false
        toast = false
        return
      case 'Disable 2FA':
        if (has('disableNeverAsks')) otpOn = false
        else modal = 'disable'
        return
      case 'New Connection':
        modal = has('guestConnects') ? 'scanner' : 'beforeAction'
        return
      default:
        if (OTP_KEYS.includes(text)) {
          copies += 1
          toast =
            !has('copySaysNothing') && !(has('toastMissedOnce') && copies === 1)
        } else if (TERMS.includes(text)) terms.push(text)
        else if (scene === 'pinLogin' && /^\d$/.test(text)) pinDigit(text)
    }
  }

  const calls: string[] = []
  const cli = (args: string[], env: Record<string, string>): CliResult => {
    calls.push(args[0])
    if (args[0] !== 'login-with-password') {
      return cliAnswer({ loggedIn: false, otpEnabled: false, rootLoginId: 'x' })
    }
    const entry = server.find(({ username }) =>
      args.some(arg => arg.endsWith(`=${username ?? ''}`))
    )
    const key = has('serverHasOtherKey') ? 'other' : entry?.otpKey
    const allowed =
      entry?.password === env.EDGE_CLI_PASSWORD &&
      (!otpOn || key === env.EDGE_CLI_OTP_KEY)
    return allowed
      ? cliAnswer({ sessionId: 'sess_2' })
      : {
          code: 3,
          stdout: '',
          stderr: JSON.stringify({
            error: { code: 'REFUSED', message: 'refused', status: 403 }
          })
        }
  }

  const goBack = (): void => {
    if (scene === 'otp') {
      if (has('backTurnsOff')) otpOn = false
      go('settings')
    } else if (['settings', 'connections', 'center'].includes(scene)) {
      go('home')
    }
  }

  return {
    calls,
    cli,
    back: goBack,
    swipe() {
      ipCard = has('ipCardStays')
    },
    // A drawer or a modal covers the scene, whose elements a phone still lists:
    nodes: () =>
      [...sceneNodes(), ...drawerNodes(), ...modalNodes()].filter(
        ({ text, id }) => id != null || (text ?? '') !== ''
      ),
    tap({ id, text }, nth) {
      if (id == null) {
        if (text != null) tapText(text)
      } else if (id.endsWith('.textInput')) focus = `${id}#${nth}`
      else if (id.endsWith('.clearIcon')) {
        const key = `${id.replace(/clearIcon$/, 'textInput')}#${nth}`
        fields[key] = ''
        focus = key
      } else if (id === 'nextButton') go('home')
      else if (id === 'chevronBack') goBack()
      else if (id === 'sideMenuButton') drawer = true
      else if (id === 'downArrow') listOpen = true
      else if (id === 'modal-close-button') modal = undefined
      else if (id === 'notifBackup') {
        cardHidden = true
        modal = 'backup'
      } else if (id === 'notifPassword') {
        modal = 'reminder'
        fields = {}
        message = ''
      } else if (id === BACK) {
        if (scene === 'signIn') go('welcome')
        else if (scene === 'name') go(account == null ? 'signIn' : 'home')
        else if (scene === 'password') {
          if (has('backLosesName')) draft.username = ''
          go('name')
        } else if (scene === 'pin') go('password')
        else if (scene === 'terms') {
          terms = []
          go('pin')
        }
      }
    },
    type(text) {
      if (scene === 'pin') {
        const taken = has('letterInPin') || /^\d$/.test(text)
        if (taken && pinTyped.length < 4) pinTyped += text
        return
      }
      const lower =
        (focus === `${NAME}#0` || scene === 'name') && !has('capitalsStay')
      let typed = text
      if (focus === `${NAME}#0` && saved.length > 0) {
        const loses =
          has('losesFirstLetter') ||
          (has('losesFirstLetterOnce') && !letterLost)
        letterLost = true
        if (loses) typed = text.slice(1)
      }
      message = ''
      fields[focus] =
        (fields[focus] ?? '') + (lower ? typed.toLowerCase() : typed)
    },
    key(key) {
      if (key === 'Backspace') fields[focus] = ''
      if (key !== 'Enter') return
      if (modal === 'unlock') {
        unlocked = field(UNLOCK) === account?.password
        modal = undefined
      } else if (scene === 'signIn' && focus === `${PASSWORD}#0`) signIn()
      else if (scene === 'name') nameDone()
      else if (scene === 'password' || scene === 'changePassword') {
        if (focus === `${UNNAMED}#0`) focus = `${UNNAMED}#1`
        else passwordDone()
      }
    }
  }
}
