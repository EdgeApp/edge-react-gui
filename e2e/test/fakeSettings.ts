import type { SwipeParams } from '@edge.app/mason-types/testing'

import {
  callCli,
  type CliOptions,
  type CliResult,
  type CliRunner
} from '../core/cliCalls'
import type { ControlClient } from '../core/control'
import type { HierarchyNode } from '../core/device'
import { WELCOME_TEXT } from '../rigs/launch'
import { SIGN_IN_TEXT } from '../rigs/login'
import type { CouchDoc } from '../stack/couch'
import { makeFakeControl } from './fakeControl'
import { type FakeDevice, makeFakeDevice } from './fakeDevice'

export const SETTINGS_ACCOUNT = {
  username: 'e2e fresh',
  password: 'a-fresh-password',
  pin: '0000',
  loginId: 'bG9naW4=',
  sessionId: 'sess_1'
}

/** The fake phone's screen, its header and its rows. */
export const SCREEN = { width: 400, height: 800 }
const CHEVRON = { x: 10, y: 40, width: 20, height: 20 }
const ROW_HEIGHT = 60
/** Where the first row starts, under the header. */
const ROWS_TOP = 100
/** The space under the last row, so that it can be scrolled clear. */
const FOOT_PADDING = 300
/** How long one read of the hierarchy takes; the tests' clock is a fake. */
const READ_MS = 200
/**
 * How long one takes an iPhone, for `readMs`: a test that waits out a whole
 * search for a row then makes a dozen reads and not 600, which on a busy
 * machine took longer than Jest gives a test.
 */
export const SLOW_READ_MS = 10000
/** How long the app takes to save a switch, or to replace the alerts. */
const SAVE_MS = 1500
/** How long the phone's alerts take to follow a new currency. */
const ALERTS_MS = 5000
/** How long after the synced file the peer's session turns fresh: one sweep. */
const PEER_SWEEP_MS = 15000

/** The settings that the account's devices share. */
interface Synced {
  currency: string
  autoLogoutSeconds: number
  bitcoin: string
  ethereum: string
  polygon: boolean
  preferred: string
  thorchain: boolean
  promotion: string | undefined
}

/** The phone's own settings. */
interface Local {
  contacts: boolean
  spam: boolean
  marketing: boolean
  prices: boolean
  hourly: boolean
}

export type SettingName = keyof Synced | keyof Local

const freshSynced = (): Synced => ({
  currency: 'USD',
  autoLogoutSeconds: 3600,
  bitcoin: '₿',
  ethereum: 'Ξ',
  polygon: false,
  preferred: 'Pick best price',
  thorchain: true,
  promotion: undefined
})

const freshLocal = (): Local => ({
  contacts: false,
  spam: true,
  marketing: true,
  prices: true,
  hourly: true
})

export interface FakeSettingsOptions {
  platform?: 'ios' | 'android'
  /** A change of this setting is lost at the sign-out. */
  forgets?: SettingName
  /** A change of this setting never takes at all. */
  ignores?: SettingName
  /** The list of preferred exchanges takes this one, whichever is tapped. */
  prefers?: string
  /** This synced setting does not reach another device. */
  keepsBack?: keyof Synced
  /** This setting of the phone's own is there on a new phone too. */
  leaks?: keyof Local
  /** The phone's spam filter reaches the peer. */
  leaksToPeer?: boolean
  /** The peer's session never reads the synced settings again. */
  peerNeverSweeps?: boolean
  /** The build has no row with this label. */
  without?: string
  /** What the peer reads before the phone is driven. */
  startCurrency?: string
  /** The phone's push device does not hear of a change. */
  pushDeaf?: boolean
  /** The app is let at the contacts before it asks. */
  contactsGiven?: boolean
  /** How many times the stack link shows no notice. */
  deadLinks?: number
  /** Android asks which app opens the stack link. */
  chooser?: boolean
  /** How long one read of the hierarchy takes; 200 ms by default. */
  readMs?: number
}

export interface FakeSettings {
  device: FakeDevice
  control: ControlClient
  cli: (args: string[], opts?: CliOptions) => Promise<CliResult>
  synced: Synced
  local: Local
  /** The promotion documents the stack holds, by id. */
  promotions: Map<string, CouchDoc>
  /** The push server's alerts, the cancelled ones too. */
  events: CouchDoc[]
  /** The scene in front. */
  scene: () => string
}

/** Something on the screen, and what a tap on it does. */
interface Element {
  text?: string
  id?: string
  type?: string
  checked?: boolean
  /** The text of the modal it belongs to, which is above it. */
  under?: string
  bounds: { x: number; y: number; width: number; height: number }
  children?: HierarchyNode[]
  tap?: () => void
}

/** A row of a settings scene: its label, with a value or a switch beside it. */
interface Row {
  label: string
  value?: string
  on?: boolean
  saving?: boolean
  tap?: () => void
}

/**
 * A phone on Edge's settings scenes, its account's CLI peer, and the stack's
 * push and promotion databases. It has two copies of the settings, as the
 * app does: the account's, which a new phone and the peer read, and the
 * phone's own. The scenes scroll, an iPhone's hierarchy lists their rows off
 * the screen and Android's does not, and a modal covers what is behind it.
 * Run it under Jest's fake timers: its reads and its saves take time.
 */
export function makeFakeSettings(
  options: FakeSettingsOptions = {}
): FakeSettings {
  const { platform = 'android', readMs = READ_MS } = options
  const ios = platform === 'ios'
  const device = makeFakeDevice()
  const synced = freshSynced()
  synced.currency = options.startCurrency ?? synced.currency
  const local = freshLocal()
  if (options.contactsGiven === true) local.contacts = true
  const promotions = new Map<string, CouchDoc>()
  const events: CouchDoc[] = []

  let scenes = ['Welcome']
  let modal: string | undefined
  let offset = 0
  let logins = 0
  let launches = 0
  let typed = ''
  let saving: string | undefined
  let deadLinks = options.deadLinks ?? 0
  let deviceId = ''
  const scene = (): string => scenes[scenes.length - 1]

  // ---- the settings, and the servers behind them ----

  const set = <T extends Synced | Local, K extends keyof T & string>(
    settings: T,
    name: K,
    value: T[K]
  ): void => {
    if (options.ignores !== name) settings[name] = value
  }
  const registerAlerts = (): void => {
    const currencyPair = `BTC_iso:${synced.currency}`
    for (const event of events) {
      if (event.deviceId === deviceId) event.state = 'cancelled'
    }
    events.push({
      _id: `event-${events.length}`,
      deviceId,
      state: 'waiting',
      trigger: {
        type: 'price-change',
        pluginId: 'bitcoin',
        currencyPair,
        dailyChange: 10,
        ...(local.hourly ? { hourlyChange: 3 } : {})
      }
    })
  }
  const later = (ms: number, act: () => void): void => {
    setTimeout(act, ms)
  }
  const toggle = <T extends Synced | Local>(
    settings: T,
    name: keyof T & string,
    label: string,
    done: () => void = () => {}
  ): void => {
    saving = label
    later(SAVE_MS, () => {
      set(settings, name, !(settings[name] as boolean) as T[typeof name])
      saving = undefined
      done()
    })
  }

  // ---- moving between scenes ----

  const open = (next: string): void => {
    scenes.push(next)
    offset = 0
  }
  const back = (): void => {
    scenes.pop()
    offset = 0
  }
  const signIn = (): void => {
    if (typed !== SETTINGS_ACCOUNT.password) return
    logins += 1
    if (deviceId !== `device-${launches}`) {
      deviceId = `device-${launches}`
      registerAlerts()
    }
    scenes = ['Home']
    // A login that shows the sheet skips the survey, which the next one shows:
    modal = logins === 1 ? 'sheet' : 'survey'
  }

  // ---- drawing ----

  const button = (
    text: string,
    y: number,
    tap?: () => void,
    more: Partial<Element> = {}
  ): Element => ({
    text,
    bounds: { x: 100, y, width: 200, height: 40 },
    tap,
    ...more
  })
  const link = (label: string, to: string = label): Row => ({
    label,
    tap: () => {
      open(to)
    }
  })

  const rowsOf: Record<string, () => Row[]> = {
    Settings: () => [
      { label: 'Account: e2e fresh' },
      link('Privacy Settings'),
      link('Exchange Settings'),
      {
        label: 'Auto Log Off After',
        value: `${Math.round(synced.autoLogoutSeconds / 3600)} Hour(s)`,
        tap: () => {
          modal = 'wheel'
        }
      },
      { ...link('Default Currency', 'Currency'), value: synced.currency },
      { label: 'PIN Re-login', on: true },
      {
        label: 'Contacts Access',
        on: local.contacts,
        tap: () => {
          if (local.contacts) scenes = ['System Settings']
          else modal = ios ? 'contacts-ios' : 'contacts'
        }
      },
      {
        label: 'Hide spam transactions',
        on: local.spam,
        tap: () => {
          toggle(local, 'spam', 'Hide spam transactions')
        }
      },
      link('Notifications'),
      link('Asset Settings'),
      link('Promotion Settings'),
      { label: 'Disable Animations', on: false },
      { label: 'Restore Wallets' },
      { label: 'Terms of Service' }
    ],
    'Privacy Settings': () => [
      ...['Arbitrum', 'Avalanche', 'Base', 'Bitcoin', 'Celo', 'Ethereum'].map(
        label => ({ label, on: false })
      ),
      ...['Fantom', 'Filecoin', 'Monero', 'Optimism'].map(label => ({
        label,
        on: false
      })),
      {
        label: 'Polygon',
        on: synced.polygon,
        tap: () => {
          toggle(synced, 'polygon', 'Polygon')
        }
      }
    ],
    'Exchange Settings': () => [
      {
        label: synced.preferred,
        tap: () => {
          modal = 'preferred'
        }
      },
      ...['LI.FI', 'Maya Protocol', 'Rango', 'Swapuz'].map(label => ({
        label,
        on: true
      })),
      {
        label: 'Thorchain',
        on: synced.thorchain,
        tap: () => {
          toggle(synced, 'thorchain', 'Thorchain')
        }
      }
    ],
    'Asset Settings': () => [link('Bitcoin', 'BTC'), link('Ethereum', 'ETH')],
    BTC: () => [
      {
        label: '₿ - BTC',
        tap: () => {
          set(synced, 'bitcoin', '₿')
        }
      },
      {
        label: 's - sats',
        tap: () => {
          set(synced, 'bitcoin', 's')
        }
      }
    ],
    ETH: () => [
      { label: 'Ξ - ETH' },
      {
        label: 'mΞ - mETH',
        tap: () => {
          set(synced, 'ethereum', 'mΞ')
        }
      }
    ],
    'Promotion Settings': () => [
      ...(synced.promotion == null ? [] : [{ label: synced.promotion }]),
      {
        label: 'Add promotion code',
        tap: () => {
          modal = 'promotion'
          typed = ''
        }
      }
    ],
    Notifications: () => [
      {
        label: 'Enable Marketing Alerts',
        on: local.marketing,
        tap: () => {
          toggle(local, 'marketing', 'Enable Marketing Alerts')
        }
      },
      {
        label: 'Enable Price Alerts',
        on: local.prices,
        tap: () => {
          toggle(local, 'prices', 'Enable Price Alerts')
        }
      },
      { ...link('Bitcoin', 'Bitcoin Alerts') },
      { label: 'Ethereum' }
    ],
    'Bitcoin Alerts': () => [
      {
        label: '3% change within 1 hour',
        on: local.hourly,
        tap: () => {
          toggle(local, 'hourly', '3% change within 1 hour', registerAlerts)
        }
      },
      { label: '10% change within 24 hours', on: true }
    ]
  }

  const drawRows = (): Element[] => {
    const rows = rowsOf[scene()]().filter(row => row.label !== options.without)
    const out: Element[] = []
    rows.forEach(({ label, value, on, tap }, i) => {
      const y = ROWS_TOP + i * ROW_HEIGHT - offset
      // Android lists what is on the screen alone:
      if (!ios && (y < 0 || y + ROW_HEIGHT > SCREEN.height)) return
      const act = saving == null ? tap : undefined
      const labelled = { x: 10, y: y + 20, width: 200, height: 20 }
      out.push({ text: label, bounds: labelled, tap: act })
      if (value != null) {
        out.push({
          text: value,
          bounds: { x: 300, y: y + 20, width: 50, height: 20 },
          tap: act
        })
      }
      // The row spins while its change is saved:
      if (on != null && saving !== label) {
        out.push({
          type: 'Switch',
          bounds: { x: 320, y: y + 15, width: 50, height: 30 },
          ...(ios ? { text: on ? '1' : '0' } : { checked: on })
        })
      }
    })
    return [
      { id: 'chevronBack', bounds: CHEVRON, tap: back },
      ...out,
      // An iPhone lists the closed side menu, beside the screen:
      ...(ios
        ? [
            {
              text: 'Settings',
              bounds: { x: 450, y: 300, width: 100, height: 20 }
            },
            {
              text: 'Notifications',
              bounds: { x: 450, y: 400, width: 100, height: 20 }
            }
          ]
        : [])
    ]
  }

  const wallet = (name: string, code: string, symbol: string): Element[] => {
    const bounds = {
      x: 0,
      y: code === 'BTC' ? 200 : 300,
      width: 400,
      height: 80
    }
    const id = `walletListRow.${name}.${code}`
    const joined = `${code}, ${symbol} 0, $10,000, $0, 0%, ${name}`
    return ios
      ? [{ id, text: joined, bounds }]
      : [
          {
            id,
            bounds,
            children: [{ text: joined, children: [{ text: `${symbol} 0` }] }]
          }
        ]
  }

  const closeModal = (): void => {
    modal = undefined
  }
  const modals: Record<string, () => Element[]> = {
    sheet: () => [
      button('Security is Our Priority', 300),
      button('Cancel', 400, closeModal, { under: 'Security is Our Priority' })
    ],
    survey: () => [
      button('How Did You Discover Edge?', 300),
      button('Dismiss', 400, closeModal, {
        under: 'How Did You Discover Edge?'
      })
    ],
    wheel: () => [
      button('Set Auto Logoff time', 300),
      button('Save', 700, () => {
        closeModal()
        set(synced, 'autoLogoutSeconds', wheelHours * 3600)
      })
    ],
    preferred: () =>
      ['Pick best price', 'Prefer Decentralized', 'Prefer Centralized'].map(
        (text, i) =>
          button(text, 300 + i * 50, () => {
            closeModal()
            set(synced, 'preferred', options.prefers ?? text)
          })
      ),
    promotion: () => [
      button('', 300, () => {}, { id: 'textInputModal.textInput' })
    ],
    contacts: () => [
      button('Allow', 400, () => {
        closeModal()
        set(local, 'contacts', true)
      })
    ],
    'contacts-ios': () => [
      button('Continue', 400, () => {
        modal = 'contacts-share'
      })
    ],
    'contacts-share': () => [
      button('Share All 0 Contacts', 400, () => {
        closeModal()
        set(local, 'contacts', true)
      })
    ],
    chooser: () => [
      button('Just once', 500, () => {
        modal = 'notice'
      })
    ],
    notice: () => [button('Test stack set: e2e-stack', 300)]
  }
  let wheelHours = 1

  const passwordScene = (): Element[] => [
    button('', 200, () => {}, { id: 'usernameFormField.textInput' }),
    button('', 300, () => {}, { id: 'passwordFormField.textInput' })
  ]
  const tabs = (): Element[] => [
    {
      id: 'sideMenuButton',
      bounds: CHEVRON,
      tap: () => {
        open('Drawer')
      }
    },
    button('Assets', 740, () => {
      scenes = ['Assets']
    })
  ]
  const others: Record<string, () => Element[]> = {
    Welcome: () => [
      button(WELCOME_TEXT, 100),
      button(SIGN_IN_TEXT, 700, () => {
        open('Password')
      })
    ],
    Password: passwordScene,
    PIN: () => [
      button('Exit PIN', 600, () => {
        open('Password')
      })
    ],
    Home: tabs,
    Assets: () => [
      ...tabs(),
      ...wallet('Kept Bitcoin', 'BTC', synced.bitcoin),
      ...wallet('Kept Ethereum', 'ETH', synced.ethereum)
    ],
    Drawer: () => [
      button('Close drawer', 100, back),
      button('Settings', 300, () => {
        back()
        open('Settings')
      }),
      button('Logout', 600, () => {
        scenes = ['PIN']
        typed = ''
        if (options.forgets == null) return
        const { forgets } = options
        if (forgets in synced) {
          Object.assign(synced, {
            [forgets]: freshSynced()[forgets as 'currency']
          })
        } else {
          Object.assign(local, { [forgets]: freshLocal()[forgets as 'spam'] })
        }
      })
    ],
    Currency: () => [
      { id: 'chevronBack', bounds: CHEVRON, tap: back },
      button('Choose a fiat currency', 150, () => {
        typed = ''
      }),
      button('Euro', 250, () => {
        back()
        set(synced, 'currency', 'EUR')
        later(ALERTS_MS, () => {
          // Registered anew, with both changes on:
          local.hourly = true
          registerAlerts()
        })
      })
    ],
    'System Settings': () => [
      button('Edge Develop', 100),
      button(ios ? 'Contacts' : 'App info', 200)
    ]
  }

  const draw = (): Element[] =>
    modal != null
      ? modals[modal]()
      : scene() in rowsOf
      ? drawRows()
      : others[scene()]()

  // ---- the device's commands ----

  /** As a phone matches a text: a part of a label, or a regular expression. */
  const find = (selector: {
    text?: string
    id?: string
    below?: { text?: string }
  }): Element | undefined => {
    const { text, id, below } = selector
    return draw().find(
      element =>
        (below == null || element.under === below.text) &&
        (id != null
          ? element.id === id
          : text != null &&
            element.text != null &&
            onScreen(element) &&
            (element.text.includes(text) || matchesPattern(text, element.text)))
    )
  }
  const onScreen = ({ bounds }: Element): boolean =>
    bounds.x < SCREEN.width && bounds.y >= 0 && bounds.y < SCREEN.height
  const matchesPattern = (pattern: string, text: string): boolean =>
    /^\^.*\$$/.test(pattern) && new RegExp(pattern).test(text)

  /** Shows the recording fake what its next command's selector finds. */
  const reveal = (selector: { text?: string; id?: string }): void => {
    const name = selector.text ?? selector.id
    device.screen.splice(
      0,
      device.screen.length,
      ...(name != null && find(selector) != null ? [name] : [])
    )
  }

  const own = {
    tapOn: device.tapOn.bind(device),
    assertVisible: device.assertVisible.bind(device),
    assertNotVisible: device.assertNotVisible.bind(device),
    inputText: device.inputText.bind(device),
    pressKey: device.pressKey.bind(device),
    back: device.back.bind(device),
    swipe: device.swipe.bind(device),
    clearState: device.clearState.bind(device),
    launchApp: device.launchApp.bind(device),
    openLink: device.openLink.bind(device),
    hierarchy: device.hierarchy.bind(device)
  }

  device.tapOn = async (...args) => {
    const params = args[0] as { text?: string; id?: string; point?: string }
    reveal(params)
    let target: Element | undefined
    if (params.point == null) target = find(params)
    else {
      const [x, y] = params.point.split(',').map(Number)
      target = draw().find(
        ({ bounds, tap }) =>
          tap != null &&
          x >= bounds.x &&
          x <= bounds.x + bounds.width &&
          y >= bounds.y &&
          y <= bounds.y + bounds.height
      )
    }
    const result = await own.tapOn(...args)
    target?.tap?.()
    return result
  }
  device.assertVisible = async (...args) => {
    reveal(args[0] as { text?: string })
    return await own.assertVisible(...args)
  }
  device.assertNotVisible = async (...args) => {
    reveal(args[0] as { text?: string })
    return await own.assertNotVisible(...args)
  }
  device.inputText = async (...args) => {
    const result = await own.inputText(...args)
    typed = String((args[0] as { text: string }).text)
    return result
  }
  device.pressKey = async (...args) => {
    const result = await own.pressKey(...args)
    if ((args[0] as { key?: string }).key !== 'Enter') return result
    if (modal === 'promotion') {
      closeModal()
      // The app adds no code the server does not know:
      const promotion = promotions.get(typed)?.promotion
      if (promotions.has(String(promotion))) set(synced, 'promotion', typed)
    } else if (scene() === 'Password') signIn()
    return result
  }
  device.back = async (...args) => {
    const result = await own.back(...args)
    back()
    return result
  }
  device.swipe = async (...args) => {
    const result = await own.swipe(...args)
    const { start, end } = args[0] as SwipeParams
    const yOf = (point: unknown): number => Number(String(point).split(',')[1])
    const moved = yOf(start) - yOf(end)
    if (modal === 'wheel') wheelHours += Math.max(1, Math.round(moved / 40))
    else if (scene() in rowsOf) {
      const length =
        rowsOf[scene()]().length * ROW_HEIGHT +
        ROWS_TOP +
        FOOT_PADDING -
        SCREEN.height
      offset = Math.min(Math.max(0, offset + moved), Math.max(0, length))
    }
    return result
  }
  device.clearState = async (...args) => {
    const result = await own.clearState(...args)
    const kept = options.leaks
    const { [kept ?? 'spam']: leaked } = local
    Object.assign(local, freshLocal(), kept == null ? {} : { [kept]: leaked })
    if (options.keepsBack != null) {
      Object.assign(synced, {
        [options.keepsBack]: freshSynced()[options.keepsBack]
      })
    }
    logins = 0
    scenes = ['Welcome']
    closeModal()
    return result
  }
  device.launchApp = async (...args) => {
    const result = await own.launchApp(...args)
    launches += 1
    scenes = ['Welcome']
    closeModal()
    return result
  }
  device.openLink = async (...args) => {
    const result = await own.openLink(...args)
    if (deadLinks > 0) deadLinks -= 1
    else modal = options.chooser === true ? 'chooser' : 'notice'
    return result
  }
  device.screenSize = async () => SCREEN
  device.hierarchy = async () => {
    await own.hierarchy()
    await new Promise(resolve => setTimeout(resolve, readMs))
    return {
      children: draw().map(({ tap, under, ...node }): HierarchyNode => node)
    }
  }

  // ---- the stack's databases ----

  const control = makeFakeControl({
    putDocs: async (db, docs) => {
      device.log.push({ command: 'putDocs', params: { text: db } })
      for (const doc of docs) promotions.set(doc._id, doc)
    },
    removeDocs: async (db, ids) => {
      device.log.push({ command: 'removeDocs', params: { text: db } })
      for (const id of ids) promotions.delete(id)
    },
    find: async (db, selector) => {
      if (db === 'push-devices') {
        if (deviceId === '') return []
        const deaf = options.pushDeaf === true
        return [
          {
            _id: deviceId,
            deviceToken: 'token',
            ignoreMarketing: !deaf && !local.marketing,
            ignorePriceChanges: !deaf && !local.prices
          }
        ]
      }
      const { state, deviceId: asked } = selector as {
        state?: string
        deviceId?: string
      }
      return events.filter(
        event =>
          (state == null || event.state === state) &&
          (asked == null || event.deviceId === asked)
      )
    }
  })

  // ---- the account's CLI peer ----

  let sessionSeconds = synced.autoLogoutSeconds
  let sweepAt = Infinity
  const runner: CliRunner = {
    run: async args => {
      device.log.push({ command: `cli ${args[0]}` })
      const ok = (answer: object): Omit<CliResult, 'json'> => ({
        code: 0,
        stdout: JSON.stringify(answer),
        stderr: ''
      })
      const fromPhone = <K extends keyof Synced>(name: K): Synced[K] =>
        options.keepsBack === name ? freshSynced()[name] : synced[name]
      switch (args[0]) {
        case 'engine-config':
          return ok({ plugins: ['bitcoin', 'ethereum'] })
        case 'create-currency-wallet':
          return ok({ walletId: 'wallet-id' })
        case 'get-transactions':
          if (synced.currency === 'EUR' && sweepAt === Infinity) {
            sweepAt = Date.now() + PEER_SWEEP_MS
          }
          return ok({ isoFiat: `iso:${fromPhone('currency')}` })
        case 'account-info':
          if (options.peerNeverSweeps !== true && Date.now() >= sweepAt) {
            sessionSeconds = fromPhone('autoLogoutSeconds')
          }
          return ok({ autoLogoutSeconds: sessionSeconds, autoLogoutRead: true })
        case 'local-settings':
          return ok({
            spamFilterOn: options.leaksToPeer === true ? local.spam : true
          })
        default:
          return ok({})
      }
    }
  }

  return {
    device,
    control,
    cli: async (args, opts = {}) => await callCli(runner, args, opts, () => {}),
    synced,
    local,
    promotions,
    events,
    scene
  }
}
