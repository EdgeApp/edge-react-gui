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
import { matchSelector } from './fakeCouch'
import { type FakeDevice, makeFakeDevice } from './fakeDevice'
import { cliAnswer, FRESH_ACCOUNT } from './fakePeer'
import {
  alertsOf,
  nearMissesOf,
  OTHER_LOGIN_ID,
  pushDevice
} from './fakePushStack'

/** The fake phone's screen, its header and its rows. */
const SCREEN = { width: 400, height: 800 }
const CHEVRON = { x: 10, y: 40, width: 20, height: 20 }
const ROW_HEIGHT = 60
/** Where the first row starts, under the header. */
const ROWS_TOP = 100
/**
 * The space under the last row, so that it can be scrolled clear, and the
 * middle of Settings under the header.
 */
const FOOT_PADDING = 500
/** How long one read of the hierarchy takes; the tests' clock is a fake. */
const READ_MS = 200
/**
 * How long one takes an iPhone, for `readMs`: a test that waits out a whole
 * search for a row then makes a dozen reads and not 600, which on a busy
 * machine took longer than Jest gives a test.
 */
export const SLOW_READ_MS = 10000

/** The stack the fake phone is on, which its notice names once it is saved. */
export const FAKE_STACK_NAME = 'e2e-stack'
/** How long the app takes to save a change, by default. */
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
  /** The first read of a scene misses its row with this label. */
  drawsLate?: string
  /** The app crashes as it opens this scene: nothing shows from then on. */
  crashesOn?: string
  /** A tap on the row with this label opens nothing. */
  deadRow?: string
  /** How many reads of each newly opened scene have no header yet. */
  opensAfter?: number
  /** From this sign-in of the run on, the app has no alert for Bitcoin. */
  losesAlertAt?: number
  /** A new currency does not replace the alerts. */
  keepsOldAlert?: boolean
  /** The account's settings where they do not start at the defaults. */
  starts?: Partial<Synced>
  /** The push server does not hear of a change of this choice. */
  pushDeaf?: 'marketing' | 'prices' | 'hourly'
  /** The peer cannot read the account's settings: from the start, or once they changed. */
  peerUnread?: 'at first' | 'later'
  /** The app is let at the contacts before it asks. */
  contactsGiven?: boolean
  /** How many times the stack link shows no notice. */
  deadLinks?: number
  /** Android asks which app opens the stack link. */
  chooser?: boolean
  /** The app refuses the stack link, as it does while it holds a login. */
  refusesLink?: boolean
  /** How long one read of the hierarchy takes; 200 ms by default. */
  readMs?: number
  /** How long the app takes to save a change; 1.5 s by default. */
  saveMs?: number
}

export interface FakeSettings {
  device: FakeDevice
  control: ControlClient
  /** The stack, as a scenario's context has it. */
  stack: { name: string; control: ControlClient }
  cli: (args: string[], opts?: CliOptions) => Promise<CliResult>
  synced: Synced
  local: Local
  /** The promotion documents the stack holds, by database and id. */
  promotions: Map<string, CouchDoc>
  /** The push server's alerts, the cancelled ones too. */
  events: CouchDoc[]
  /** The scene in front. */
  scene: () => string
  /** Where the element a step would find by this text is drawn, with no read. */
  placeOf: (text: string) => HierarchyNode['bounds']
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
  const { platform = 'android', readMs = READ_MS, saveMs = SAVE_MS } = options
  const ios = platform === 'ios'
  const device = makeFakeDevice()
  const synced = { ...freshSynced(), ...options.starts }
  const local = freshLocal()
  if (options.contactsGiven === true) local.contacts = true
  const promotions = new Map<string, CouchDoc>()
  const events: CouchDoc[] = []

  let scenes = ['Welcome']
  let modal: string | undefined
  /** How many more reads show a modal that is closing. */
  let closing = 0
  let offset = 0
  /** How far each scene behind the one in front was scrolled, by depth. */
  const offsets: number[] = []
  /** Reads of the scene in front since it opened. */
  let reads = 0
  let logins = 0
  let allLogins = 0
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
        ...(local.hourly || options.pushDeaf === 'hourly'
          ? { hourlyChange: 3 }
          : {})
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
    later(saveMs, () => {
      set(settings, name, !(settings[name] as boolean) as T[typeof name])
      saving = undefined
      done()
    })
  }

  // ---- moving between scenes ----

  const open = (next: string): void => {
    offsets[scenes.length - 1] = offset
    scenes.push(next)
    offset = 0
    reads = 0
  }
  // A phone keeps the scene it returns to where it was scrolled:
  const back = (): void => {
    scenes.pop()
    offset = offsets[scenes.length - 1] ?? 0
    reads = 0
  }
  const signIn = (): void => {
    if (typed !== FRESH_ACCOUNT.password) return
    logins += 1
    allLogins += 1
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
      if (options.deadRow !== label) open(to)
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
      { label: 'Nym Mixnet' },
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
      { label: 'Preferred Exchange' },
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
    'Asset Settings': () => [
      { label: 'Detect & Enable Tokens' },
      link('Bitcoin', 'BTC'),
      link('Ethereum', 'ETH')
    ],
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
      // The app lists an asset it holds an alert for, and opens its page only
      // while price alerts are on:
      ...(allLogins >= (options.losesAlertAt ?? Infinity)
        ? []
        : [
            local.prices
              ? link('Bitcoin', 'Bitcoin Alerts')
              : { label: 'Bitcoin' }
          ]),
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
    if (reads < (options.opensAfter ?? 0)) return []
    const rows = rowsOf[scene()]().filter(row => row.label !== options.without)
    const out: Element[] = []
    rows.forEach(({ label, value, on, tap }, i) => {
      const y = ROWS_TOP + i * ROW_HEIGHT - offset
      // Android lists what is on the screen alone:
      if (!ios && (y < 0 || y + ROW_HEIGHT > SCREEN.height)) return
      if (label === options.drawsLate && reads === 0) return
      const act = saving == null ? tap : undefined
      const labelled = { x: 10, y: y + 20, width: 200, height: 20 }
      out.push({ text: label, bounds: labelled, tap: act })
      // The row spins while its change is saved, and an iPhone names that:
      const beside = saving !== label ? value : ios ? 'In progress' : undefined
      if (beside != null) {
        out.push({
          text: beside,
          bounds: { x: 300, y: y + 20, width: 50, height: 20 },
          tap: act
        })
      }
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
        : []),
      ...out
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
    closing = 0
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
        saving = 'Auto Log Off After'
        later(saveMs, () => {
          set(synced, 'autoLogoutSeconds', wheelHours * 3600)
          saving = undefined
        })
      })
    ],
    preferred: () =>
      ['Pick best price', 'Prefer Decentralized', 'Prefer Centralized'].map(
        (text, i) =>
          button(text, 300 + i * 50, () => {
            // The list is still over the scene while it closes:
            closing = 2
            set(synced, 'preferred', options.prefers ?? text)
          })
      ),
    promotion: () => [
      // Its field shows what was typed, as a phone matches it:
      button(typed, 300, () => {}, { id: 'textInputModal.textInput' })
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
    notice: () => [button(`Test stack set: ${FAKE_STACK_NAME}`, 300)],
    refusal: () => [button('Test stack not set', 300)]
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
        // The app goes back before it has saved the currency:
        back()
        later(saveMs, () => {
          set(synced, 'currency', 'EUR')
        })
        later(saveMs + ALERTS_MS, () => {
          if (options.keepsOldAlert === true) return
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
    scene() === options.crashesOn
      ? []
      : modal != null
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
    const params = args[0] as { text?: string; timeout?: number }
    const deadline = Date.now() + (params.timeout ?? 0)
    while (find(params) != null && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, readMs))
    }
    reveal(params)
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
      const code = typed
      // The modal stays until the server has answered, and for a code the
      // server does not know:
      later(saveMs, () => {
        const promotion = promotions.get(`referral_links/${code}`)?.promotion
        if (!promotions.has(`referral_promos/${String(promotion)}`)) return
        closeModal()
        set(synced, 'promotion', code)
      })
    } else if (scene() === 'Password') signIn()
    return result
  }
  device.back = async (...args) => {
    const result = await own.back(...args)
    // Android's back only puts a modal away:
    if (modal != null) closeModal()
    else back()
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
    else if (options.refusesLink === true) modal = 'refusal'
    else modal = options.chooser === true ? 'chooser' : 'notice'
    return result
  }
  device.screenSize = async () => SCREEN
  device.hierarchy = async () => {
    await own.hierarchy()
    await new Promise(resolve => setTimeout(resolve, readMs))
    const children = draw().map(
      ({ tap, under, ...node }): HierarchyNode => node
    )
    reads += 1
    if (closing > 0 && --closing === 0) closeModal()
    return { children }
  }

  // ---- the stack's databases ----

  const { pushDeaf } = options
  /** This launch's device, behind one that holds another login. */
  const pushDevices = (): CouchDoc[] => [
    pushDevice('other', OTHER_LOGIN_ID),
    ...(deviceId === ''
      ? []
      : [
          pushDevice(deviceId, FRESH_ACCOUNT.loginId, {
            ignoreMarketing: pushDeaf !== 'marketing' && !local.marketing,
            ignorePriceChanges: pushDeaf !== 'prices' && !local.prices
          })
        ])
  ]
  /**
   * This device's alerts, behind the other device's and its own near misses,
   * all in yen where the alerts the app sets follow the account's currency.
   */
  const pushEvents = (): CouchDoc[] => {
    const yen = { currencyPair: 'BTC_iso:JPY' }
    return [
      ...alertsOf('other', 3, yen),
      ...nearMissesOf(deviceId, yen),
      ...events
    ]
  }
  const control = makeFakeControl({
    putDocs: async (db, docs) => {
      device.log.push({ command: 'putDocs', params: { text: db } })
      for (const doc of docs) promotions.set(`${db}/${doc._id}`, doc)
    },
    removeDocs: async (db, ids) => {
      device.log.push({ command: 'removeDocs', params: { text: db } })
      for (const id of ids) promotions.delete(`${db}/${id}`)
    },
    find: async (db, selector) =>
      (db === 'push-devices' ? pushDevices() : pushEvents()).filter(doc =>
        matchSelector(doc, selector)
      )
  })

  // ---- the account's CLI peer ----

  let sessionSeconds = synced.autoLogoutSeconds
  let sweepAt = Infinity
  const runner: CliRunner = {
    run: async args => {
      device.log.push({ command: `cli ${args[0]}` })
      const fromPhone = <K extends keyof Synced>(name: K): Synced[K] =>
        options.keepsBack === name ? freshSynced()[name] : synced[name]
      switch (args[0]) {
        case 'engine-config':
          return cliAnswer({ plugins: ['bitcoin', 'ethereum'] })
        case 'create-currency-wallet':
          return cliAnswer({ walletId: `id of ${args[1]}` })
        case 'get-transactions':
          // The Bitcoin wallet's, with no rates asked for:
          if (
            !args.includes('--wallet-id=id of --wallet-type=wallet:bitcoin') ||
            !args.includes('--spam-threshold=0')
          ) {
            return { code: 1, stdout: '', stderr: `not for ${args.join(' ')}` }
          }
          if (synced.currency === 'EUR' && sweepAt === Infinity) {
            sweepAt = Date.now() + PEER_SWEEP_MS
          }
          return cliAnswer({ isoFiat: `iso:${fromPhone('currency')}` })
        case 'account-info':
          if (options.peerNeverSweeps !== true && Date.now() >= sweepAt) {
            sessionSeconds = fromPhone('autoLogoutSeconds')
          }
          return cliAnswer({
            autoLogoutSeconds: sessionSeconds,
            autoLogoutRead:
              options.peerUnread == null ||
              (options.peerUnread === 'later' && sweepAt === Infinity)
          })
        case 'local-settings':
          return cliAnswer({
            spamFilterOn: options.leaksToPeer === true ? local.spam : true
          })
        default:
          return cliAnswer({})
      }
    }
  }

  return {
    device,
    control,
    stack: { name: FAKE_STACK_NAME, control },
    cli: async (args, opts = {}) => await callCli(runner, args, opts, () => {}),
    synced,
    local,
    promotions,
    events,
    scene,
    placeOf: text => find({ text })?.bounds
  }
}
