import loginDe from 'edge-login-ui-rn/lib/common/locales/strings/de.json'
import loginEn from 'edge-login-ui-rn/lib/common/locales/strings/enUS.json'
import loginEs from 'edge-login-ui-rn/lib/common/locales/strings/es.json'
import loginEsMX from 'edge-login-ui-rn/lib/common/locales/strings/esMX.json'
import loginFr from 'edge-login-ui-rn/lib/common/locales/strings/fr.json'
import loginIt from 'edge-login-ui-rn/lib/common/locales/strings/it.json'
import loginJa from 'edge-login-ui-rn/lib/common/locales/strings/ja.json'
import loginKo from 'edge-login-ui-rn/lib/common/locales/strings/ko.json'
import loginPt from 'edge-login-ui-rn/lib/common/locales/strings/pt.json'
import loginRu from 'edge-login-ui-rn/lib/common/locales/strings/ru.json'
import loginVi from 'edge-login-ui-rn/lib/common/locales/strings/vi.json'
import loginZh from 'edge-login-ui-rn/lib/common/locales/strings/zh.json'

import { LOCALE_KEYS, type LocaleKey } from '../../src/locales/localeKeys'
import { allLocales } from '../../src/locales/strings'
import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS, hierarchyTexts } from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'
import { openTabWith } from './navigation'
import { readScreen } from './readHierarchy'
import { openSideMenu } from './sideMenu'
import { tapFirm, whole } from './tap'

/** The login screens' own texts, which are the login library's and not the app's. */
const LOGIN_LOCALES: Record<LocaleKey, Record<string, string>> = {
  en: loginEn,
  de: loginDe,
  ru: loginRu,
  es: loginEs,
  esMX: loginEsMX,
  it: loginIt,
  pt: loginPt,
  ja: loginJa,
  fr: loginFr,
  ko: loginKo,
  vi: loginVi,
  zh: loginZh
}
const TABLES: Record<
  'app' | 'login',
  Record<LocaleKey, Record<string, string>>
> = { app: allLocales, login: LOGIN_LOCALES }

/** The languages the app ships besides English, in its own order. */
export const LANGUAGES = LOCALE_KEYS.filter(
  (key): key is Exclude<LocaleKey, 'en'> => key !== 'en'
)

/** Whose table a text is in, and its key there. */
export interface TextKey {
  table: 'app' | 'login'
  key: string
}

/** The text a language's table gives for a key, or the English one where it has none. */
export function textIn(locale: LocaleKey, { table, key }: TextKey): string {
  const own = TABLES[table][locale][key]
  const text = own == null || own === '' ? TABLES[table].en[key] : own
  if (text == null) {
    throw new HarnessError(`The ${table}'s English table has no "${key}"`)
  }
  return text.trim()
}

/** A language's tag as a phone writes it, where that is not the table's name. */
const TAGS: Partial<Record<LocaleKey, string>> = {
  esMX: 'es-MX',
  pt: 'pt-BR',
  zh: 'zh-Hans'
}

/**
 * Starts the app anew in a language, for this one launch: an iPhone app takes
 * `-AppleLanguages` before the phone's own languages, and nothing is stored, so
 * the next launch is in the phone's language again. The app has no choice of
 * its own, and Android has no such argument.
 */
export async function launchInLanguage(
  ctx: EdgeE2eContext,
  locale: LocaleKey,
  role?: string
): Promise<void> {
  if (ctx.platform(role) !== 'ios') {
    throw new HarnessError('Only an iPhone takes a language for one launch')
  }
  const device = ctx.device(role)
  const appId = ctx.app(role)
  await device.killApp({ appId })
  await device.launchApp({
    appId,
    arguments: { AppleLanguages: `(${TAGS[locale] ?? locale})` }
  })
}

/** A label as its parts, which an iPhone joins with ", ", without the icons among them. */
const inParts = (label: string): string =>
  `, ${label
    .split(', ')
    .map(part => part.replace(/\p{Co}/gu, '').trim())
    .join(', ')}, `

/**
 * Waits until the screen in front has the text of every key in this language,
 * each as a whole label or a whole part of one: "Buy" is in "Buy Crypto" too.
 * An iPhone lists what is off the screen, so one read answers for a whole
 * scene.
 * The failure names the keys, the texts they should have had, and the longer
 * labels that hold them.
 */
export async function requireTexts(
  ctx: EdgeE2eContext,
  locale: LocaleKey,
  screen: string,
  keys: TextKey[],
  role?: string
): Promise<void> {
  let missing: string[] = []
  const passed = await readScreen(
    ctx.device(role),
    tree => {
      const shown = hierarchyTexts(tree)
      const shownParts = shown.map(inParts)
      missing = keys.flatMap(textKey => {
        const text = textIn(locale, textKey)
        const sought = inParts(text)
        if (shownParts.some(parts => parts.includes(sought))) return []
        const held = shown.filter(label => label.includes(text)).slice(0, 2)
        return [
          `${textKey.key} ("${text}"${
            held.length === 0 ? '' : `, only inside "${held.join('" and "')}"`
          })`
        ]
      })
      return missing.length === 0 ? true : undefined
    },
    { limitMs: 2 * ELEMENT_TIMEOUT_MS }
  )
  if (passed == null) {
    throw new CheckpointFailure(
      `${screen} in "${locale}" does not show ${missing.join(', ')}`
    )
  }
}

/** Each tab's label, and a text that its scene alone has, by their keys. */
const TABS = {
  home: { tab: 'title_home', shows: 'view_assets' },
  assets: { tab: 'title_assets', shows: 'wallet_list_add_wallet' }
}

/** Opens a tab by its label in this language, until its own scene is up. */
export async function openTab(
  ctx: EdgeE2eContext,
  locale: LocaleKey,
  name: keyof typeof TABS,
  role?: string
): Promise<void> {
  const inApp = (key: string): string => textIn(locale, { table: 'app', key })
  const { tab, shows } = TABS[name]
  await openTabWith(ctx, { tab: inApp(tab), shows: inApp(shows) }, role)
}

/** Opens Settings from the side menu, whose items are in this language. */
export async function openSettingsIn(
  ctx: EdgeE2eContext,
  locale: LocaleKey,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  // It is open once "Close drawer" shows, which the app does not translate:
  await openSideMenu(ctx, role)
  await device.waitForAnimationToEnd({})
  await tapFirm(device, {
    text: whole(textIn(locale, { table: 'app', key: 'settings_title' }))
  })
  await device.waitForAnimationToEnd({})
}
