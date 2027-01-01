import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { CHECK_BUDGET_USD } from '../../../rigs/aiCheck'
import { dismissCard } from '../../../rigs/cards'
import { cleanUp } from '../../../rigs/cleanUp'
import {
  LANGUAGES,
  launchInLanguage,
  openSettingsIn,
  openTab,
  requireTexts,
  type TextKey
} from '../../../rigs/language'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import {
  relaunchPastSurvey,
  relaunchToPin,
  typePin
} from '../../../rigs/savedAccounts'

/** What each half takes: two sign-ins, then two minutes a language. */
export const HALF_MINUTES = 14
export const SIGN_IN_MINUTES = 2
export const LANGUAGE_MINUTES = 2

/** The two scenarios' shares of the languages, in the app's own order. */
export const FIRST_HALF = LANGUAGES.slice(0, Math.ceil(LANGUAGES.length / 2))
export const SECOND_HALF = LANGUAGES.slice(FIRST_HALF.length)

const appKeys = (...keys: string[]): TextKey[] =>
  keys.map(key => ({ table: 'app', key }))

const PIN_LOGIN: TextKey[] = [{ table: 'login', key: 'exit_pin' }]
/** Every language has its own words for the first, so it shows the language is in effect. */
export const HOME = appKeys(
  'fragment_wallets_balance_text',
  'title_home',
  'title_assets',
  'title_buy',
  'title_sell',
  'title_exchange',
  // Home's alone: Assets has all of the others too.
  'view_assets',
  'buy_crypto',
  'sell_crypto'
)
const ASSETS = appKeys('title_wallets', 'wallet_list_add_wallet')
const SETTINGS = appKeys(
  'settings_button_change_password',
  'settings_button_pin',
  'settings_exchange_settings',
  'settings_title_auto_logoff',
  'settings_title_currency',
  'settings_title_pin_login'
)

const NOTHING_CUT =
  'Every label, button and tab on this screen of a wallet app is shown whole: none ends in an ellipsis, has letters missing at an edge, overlaps another text or is blank. The words may be in any language, and English words among them are expected. A label with all of its letters visible is whole, however near the edge of the screen it is. The page scrolls: whatever lies at its foot, or goes on behind the tab bar there, may be cut by it and does not count.'

/**
 * The cards that lie over the foot of Home: a new account has the first from the
 * start, and the second comes once it has signed in by PIN a few times.
 */
const CARDS = ['notifIp2Fa', 'notifPassword']

/** Signs in twice in English, which answers what an install asks only once. */
async function setUp(
  ctx: EdgeE2eContext
): Promise<{ username: string; pin: string }> {
  const account = await ctx.freshAccount()
  await launchCleared(ctx, 'phone')
  await signInWithPassword(ctx, account, 'phone')
  await dismissModals(ctx, 'phone')
  await relaunchPastSurvey(ctx, account, 'phone')
  return account
}

/** Goes through the main screens in each language, one launch for each. */
async function visit(
  ctx: EdgeE2eContext,
  languages: typeof LANGUAGES
): Promise<void> {
  const { username, pin } = await setUp(ctx)
  const judged = {
    on: 'phone',
    compare: 'ai',
    prompt: NOTHING_CUT,
    budgetUsd: CHECK_BUDGET_USD
  } as const
  let passed = false
  try {
    for (const locale of languages) {
      await launchInLanguage(ctx, locale, 'phone')
      await requireTexts(ctx, locale, 'The PIN login', PIN_LOGIN, 'phone')
      await ctx.checkpoint(`${locale}-pin-login`, { on: 'phone' })
      await typePin(ctx, pin, 'phone')

      await openTab(ctx, locale, 'home', 'phone')
      await requireTexts(ctx, locale, 'Home', HOME, 'phone')
      for (const card of CARDS) await dismissCard(ctx, card, 'phone')
      await ctx.checkpoint(`${locale}-home`, judged)

      await openTab(ctx, locale, 'assets', 'phone')
      await requireTexts(ctx, locale, 'Assets', ASSETS, 'phone')
      await ctx.checkpoint(`${locale}-assets`, { on: 'phone' })

      await openSettingsIn(ctx, locale, 'phone')
      await requireTexts(ctx, locale, 'Settings', SETTINGS, 'phone')
      await ctx.checkpoint(`${locale}-settings`, judged)
    }
    passed = true
  } finally {
    // The phone's own language again, for whatever runs next:
    await cleanUp(ctx, passed, [
      async () => {
        await relaunchToPin(ctx, username, 'phone')
      }
    ])
  }
}

/**
 * Every language the app ships, on its main screens. Only Home and Settings,
 * which hold the tab bar and the longest labels, are checked for texts cut off:
 * that takes an AI check of each screen. An iPhone app can be given a language
 * for one launch, so the phone's own settings are never touched. On Android
 * that is not possible, so this runs on an iPhone alone.
 *
 * A table still has English for what is not translated yet. That is the state
 * of the translation and no fault of the screen, so the English text is what
 * must show there.
 */
export default defineHarness({
  id: 'settings/language/all',
  title:
    'Each language the app ships shows its own texts on the PIN login, Home, Assets and Settings, and cuts none off on Home and Settings',
  kind: 'e2e',
  covers: [
    // Not English, which is never checked here: it changes with every new text.
    'src/locales/strings/??.json',
    'src/locales/strings/esMX.json',
    'src/locales/strings.ts',
    'src/locales/localeKeys.ts',
    'src/locales/initLocale.ts',
    'src/locales/bootLocale.ts',
    'src/components/cards/BalanceCard.tsx',
    'src/components/cards/HomeTileCard.tsx',
    'src/components/scenes/HomeScene.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'src/components/scenes/WalletListScene.tsx',
    'src/components/themed/EdgeText.tsx',
    'src/components/themed/MenuTabs.tsx',
    'src/components/themed/SideMenu.tsx',
    'src/components/themed/WalletListHeader.tsx',
    'e2e/rigs/language.ts',
    'e2e/rigs/navigation.ts'
  ],
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }
      ]
    }
  },
  stack: 'isolated',
  world: 'fresh',
  cli: true,
  apps: ['edge-ios'],
  minutes: { firstHalf: HALF_MINUTES, secondHalf: HALF_MINUTES },
  scenarios: {
    /**
     * Fails until the Home tiles fit their Spanish texts
     * (github.com/EdgeApp/edge-react-gui/issues/6434): a run that
     * names `es-home` or `esMX-home` is that bug. The AI check of a screen
     * fails the run at its end, so the languages after it are checked too.
     */
    async firstHalf(ctx) {
      await visit(ctx, FIRST_HALF)
    },
    async secondHalf(ctx) {
      await visit(ctx, SECOND_HALF)
    }
  }
})
