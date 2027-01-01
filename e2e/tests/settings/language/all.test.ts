import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import { DEVELOP_APP_ID } from '../../../core/appName'
import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import type { ElementSelector } from '../../../core/device'
import { globToRegExp } from '../../../core/select'
import {
  LANGUAGES,
  launchInLanguage,
  requireTexts,
  textIn,
  type TextKey
} from '../../../rigs/language'
import { makeDeviceContext } from '../../../test/deviceContext'
import { type FakeDevice, makeFakeDevice } from '../../../test/fakeDevice'
import { FRESH_ACCOUNT } from '../../../test/fakePeer'
import { assertWith } from '../../../test/fakeScenes'
import { settle } from '../../../test/settle'
import type * as Mocks from '../../../test/walletSpecMocks'
import spec, {
  FIRST_HALF,
  HALF_MINUTES,
  HOME,
  LANGUAGE_MINUTES,
  SECOND_HALF,
  SIGN_IN_MINUTES
} from './all.e2e'

/** The phone the mocked rigs move about. */
const mockPhone = {
  locale: 'en' as 'en' | (typeof LANGUAGES)[number],
  scene: 'pin' as 'pin' | 'home' | 'assets' | 'menu' | 'settings',
  /** The launch argument never reaches the app. */
  deaf: false,
  /** A key whose text the app leaves out. */
  without: '',
  /** The one language it does so in; every one without it. */
  withoutIn: undefined as (typeof LANGUAGES)[number] | undefined,
  /** The menu button opens nothing. */
  menuStuck: false,
  /** How many taps on Home are lost. */
  lostTaps: 0
}

jest.mock('../../../rigs/cards', () => ({ dismissCard: async () => {} }))
jest.mock('../../../rigs/launch', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').launch()
)
jest.mock('../../../rigs/login', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').login()
)
jest.mock('../../../rigs/modals', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').modals()
)
const mockRelaunch = async (): Promise<void> => {
  mockPhone.locale = 'en'
  mockPhone.scene = 'pin'
}
jest.mock('../../../rigs/savedAccounts', () => ({
  relaunchToPin: async () => {
    await mockRelaunch()
  },
  relaunchPastSurvey: async () => {
    await mockRelaunch()
  },
  // The app starts on the tab that was tapped last:
  typePin: async () => {
    mockPhone.scene = 'assets'
  }
}))

const app = (...keys: string[]): TextKey[] =>
  keys.map(key => ({ table: 'app', key }))
const SCENES = {
  pin: [{ table: 'login', key: 'exit_pin' } as const],
  home: HOME,
  // It has the balance card and the tabs of Home, and not its link and tiles:
  assets: [
    ...app('title_wallets', 'wallet_list_add_wallet'),
    ...HOME.filter(
      ({ key }) => !['view_assets', 'buy_crypto', 'sell_crypto'].includes(key)
    )
  ],
  menu: app('settings_title'),
  settings: app(
    'settings_button_change_password',
    'settings_button_pin',
    'settings_exchange_settings',
    'settings_title_auto_logoff',
    'settings_title_currency',
    'settings_title_pin_login'
  )
}

const TAGS: Record<string, typeof mockPhone.locale> = {
  '(es-MX)': 'esMX',
  '(pt-BR)': 'pt',
  '(zh-Hans)': 'zh'
}

function makePhone(): FakeDevice {
  const device = makeFakeDevice()
  const tapOn = device.tapOn.bind(device)
  const labelOf = (key: string): string =>
    textIn(mockPhone.locale, { table: 'app', key })
  device.tapOn = async (...args) => {
    const { text = '', id } = args[0] as ElementSelector
    const isLabel = (key: string): boolean =>
      new RegExp(text).test(labelOf(key))
    if (id === 'sideMenuButton') {
      if (!mockPhone.menuStuck) mockPhone.scene = 'menu'
    } else if (mockPhone.scene === 'menu' && isLabel('settings_title')) {
      mockPhone.scene = 'settings'
    } else if (isLabel('title_home')) {
      if (mockPhone.lostTaps > 0) mockPhone.lostTaps -= 1
      else mockPhone.scene = 'home'
    } else if (isLabel('title_assets')) mockPhone.scene = 'assets'
    else throw new Error(`nothing says ${text}`)
    return await tapOn({ point: '0, 0' })
  }
  assertWith(device, ({ text }) =>
    text === 'Close drawer' && mockPhone.scene === 'menu' ? text : undefined
  )
  const launchApp = device.launchApp.bind(device)
  device.launchApp = async (...args) => {
    const { arguments: given } = args[0] as {
      arguments: { AppleLanguages: string }
    }
    const tag = given.AppleLanguages
    mockPhone.scene = 'pin'
    mockPhone.locale = mockPhone.deaf
      ? 'en'
      : TAGS[tag] ?? (tag.slice(1, -1) as typeof mockPhone.locale)
    return await launchApp(...args)
  }
  device.hierarchy = async () => {
    await new Promise(resolve => setTimeout(resolve, 500))
    const { scene, locale, without, withoutIn } = mockPhone
    const leavesOut = withoutIn == null || withoutIn === locale
    return {
      children: SCENES[scene]
        .filter(({ key }) => !leavesOut || key !== without)
        .map(textKey => ({ text: textIn(mockPhone.locale, textKey) }))
    }
  }
  return device
}

async function run(
  scenario: string
): Promise<{ error: unknown; reached: Record<string, CheckpointOptions> }> {
  const reached: Record<string, CheckpointOptions> = {}
  const ctx = {
    ...makeDeviceContext(makePhone(), 'ios'),
    freshAccount: async () => FRESH_ACCOUNT,
    checkpoint: async (name: string, opts: CheckpointOptions) => {
      reached[name] = opts
    }
  } as unknown as EdgeE2eContext
  const error = await settle(
    spec.scenarios[scenario](ctx).then(
      () => undefined,
      (error: unknown) => error
    )
  )
  return { error, reached }
}

describe('the languages spec', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    Object.assign(mockPhone, {
      locale: 'en',
      scene: 'pin',
      deaf: false,
      without: '',
      withoutIn: undefined,
      menuStuck: false,
      lostTaps: 0
    })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('goes through every language the app ships, and ends in English', async () => {
    const seen: string[] = []
    for (const scenario of ['firstHalf', 'secondHalf']) {
      const { error, reached } = await run(scenario)
      expect(error).toBeUndefined()
      expect(mockPhone.locale).toBe('en')
      seen.push(...Object.keys(reached))
      const judged = Object.entries(reached).filter(
        ([, { compare }]) => compare === 'ai'
      )
      expect(judged.map(([name]) => name.split('-')[1])).toEqual(
        judged.map((_, i) => (i % 2 === 0 ? 'home' : 'settings'))
      )
      for (const [, { budgetUsd }] of judged) expect(budgetUsd).toBe(0.06)
    }
    expect(seen).toEqual(
      LANGUAGES.flatMap(locale =>
        ['pin-login', 'home', 'assets', 'settings'].map(
          screen => `${locale}-${screen}`
        )
      )
    )
  })

  // When this fails, the app has more languages than two scenarios have time
  // for: split them over three, and the lane in two.
  it('has the time that its languages take', () => {
    for (const half of [FIRST_HALF, SECOND_HALF]) {
      expect(
        SIGN_IN_MINUTES + half.length * LANGUAGE_MINUTES
      ).toBeLessThanOrEqual(HALF_MINUTES)
    }
  })

  it.each(LANGUAGES)(
    'can tell %s from English on Home and the PIN login',
    locale => {
      for (const textKey of [HOME[0], SCENES.pin[0]]) {
        expect(textIn(locale, textKey)).not.toBe(textIn('en', textKey))
      }
    }
  )

  it('taps Home again after a lost tap, and never takes Assets for it', async () => {
    mockPhone.lostTaps = 2
    expect((await run('firstHalf')).error).toBeUndefined()
    mockPhone.lostTaps = 3
    const { error, reached } = await run('firstHalf')
    expect(String(error)).toContain('The tab "Home" did not open after 3 taps')
    expect(Object.keys(reached)).toEqual(['de-pin-login'])
  })

  it('fails when the app starts in English all the same', async () => {
    mockPhone.deaf = true
    expect(String((await run('firstHalf')).error)).toContain(
      'The PIN login in "de" does not show exit_pin ("Verlassen PIN")'
    )
  })

  it.each([
    ['title_exchange', 'Home in "de" does not show title_exchange'],
    ['title_wallets', 'Assets in "de" does not show title_wallets'],
    ['settings_title_currency', 'Settings in "de" does not show settings_title']
  ])('fails when a screen leaves out %s', async (without, message) => {
    mockPhone.without = without
    expect(String((await run('firstHalf')).error)).toContain(message)
  })

  it.each<[(typeof LANGUAGES)[number], string, string, string]>([
    ['fr', 'title_buy', 'secondHalf', '"Buy", only inside "Buy Crypto"'],
    ['ja', 'title_wallets', 'secondHalf', 'Assets in "ja" does not show']
  ])(
    'fails when %s leaves out %s, whose text is part of another',
    async (withoutIn, without, half, message) => {
      Object.assign(mockPhone, { withoutIn, without })
      const said = String((await run(half)).error)
      expect(said).toContain(`does not show ${without} (`)
      expect(said).toContain(message)
    }
  )

  it('says so when the side menu does not open', async () => {
    mockPhone.menuStuck = true
    const { error, reached } = await run('firstHalf')
    expect(String(error)).toContain('no Close drawer')
    expect(Object.keys(reached).slice(-1)).toEqual(['de-assets'])
  })

  it('finds a text beside an icon, or joined to others', async () => {
    const device = makeFakeDevice()
    const buy: TextKey = { table: 'app', key: 'title_buy' }
    const shows = async (text: string): Promise<void> => {
      device.hierarchy = async () => ({ children: [{ text }] })
      const ctx = makeDeviceContext(device, 'ios')
      await settle(requireTexts(ctx, 'fr', 'Home', [buy]))
    }
    await shows('\uE001 Buy')
    await shows('\u{F0001}, Buy, tab')
    await expect(shows('Buy Crypto, Bank or cash')).rejects.toThrow('title_buy')
  })

  it('is not chosen for a change of English texts alone', () => {
    const globs = spec.covers.map(globToRegExp)
    const chosen = (file: string): boolean =>
      globs.some(glob => glob.test(`src/locales/${file}`))
    expect(chosen('en_US.ts')).toBe(false)
    expect(chosen('strings/enUS.json')).toBe(false)
    for (const locale of LANGUAGES) {
      expect(chosen(`strings/${locale}.json`)).toBe(true)
    }
  })

  it('gives an iPhone the language as its own argument, and refuses Android', async () => {
    const device = makePhone()
    await launchInLanguage(makeDeviceContext(device, 'ios'), 'zh')
    expect(device.log.slice(-1)[0]).toEqual({
      command: 'launchApp',
      params: {
        appId: DEVELOP_APP_ID,
        arguments: { AppleLanguages: '(zh-Hans)' }
      }
    })
    await expect(
      launchInLanguage(makeDeviceContext(device, 'android'), 'zh')
    ).rejects.toThrow('Only an iPhone')
    expect(() => textIn('de', { table: 'app', key: 'no_such_key' })).toThrow(
      'has no "no_such_key"'
    )
  })
})
