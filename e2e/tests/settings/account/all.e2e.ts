import { asBoolean, asNumber, asObject, asString } from 'cleaners'

import { secondsToDisplay } from '../../../../src/util/displayTime'
import type { EdgeE2eContext, FreshAccount } from '../../../core/context'
import { ELEMENT_TIMEOUT_MS, isCommandFailure } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure, HarnessError } from '../../../core/result'
import { poll, pollPushDevice } from '../../../core/serverChecks'
import { cleanUp } from '../../../rigs/cleanUp'
import { cliOk, cliRequirePlugins } from '../../../rigs/edgeCli'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { signInOnNewPhone } from '../../../rigs/newPhone'
import { appName, launchContactsUnasked } from '../../../rigs/permissions'
import { logoutAndBack } from '../../../rigs/relogin'
import {
  chooseDefaultFiat,
  chooseDenomination,
  dragWheel,
  openSettingsRow,
  readRows,
  readWalletSymbols,
  type RowOptions,
  type SceneRead,
  setSwitch,
  showsText,
  tapSettingsRow,
  waitForSwitch
} from '../../../rigs/settings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'

/** The rows of Settings and of its scenes, by their labels. */
const PRIVACY = 'Privacy Settings'
const EXCHANGE = 'Exchange Settings'
const AUTO_LOGOUT = 'Auto Log Off After'
const CURRENCY = 'Default Currency'
const CONTACTS = 'Contacts Access'
const SPAM = 'Hide spam transactions'
const ASSETS = 'Asset Settings'
const PROMOTIONS = 'Promotion Settings'
const NOTIFICATIONS = 'Notifications'
const MARKETING_ALERTS = 'Enable Marketing Alerts'
const PRICE_ALERTS = 'Enable Price Alerts'
const HOURLY = '3% change within 1 hour'

/** An asset the account has no wallet for, so no wallet's traffic moves to the mixnet. */
const PRIVATE_ASSET = 'Polygon'
const SWAP_PROVIDER = 'Thorchain'
const BEST_PRICE = 'Pick best price'
const DECENTRALIZED = 'Prefer Decentralized'

/** The account's two wallets, each with the denomination part 1 gives its asset. */
const WALLETS = [
  {
    pluginId: 'bitcoin',
    asset: 'Bitcoin',
    code: 'BTC',
    name: 'Kept Bitcoin',
    denomination: 'sats',
    symbol: 's'
  },
  {
    pluginId: 'ethereum',
    asset: 'Ethereum',
    code: 'ETH',
    name: 'Kept Ethereum',
    denomination: 'mETH',
    symbol: 'mΞ'
  }
]

/** What the settings start at, on the phone and on the peer. */
const DEFAULT_FIAT = 'iso:USD'
const DEFAULT_AUTO_LOGOUT_S = 3600

/** The units of the auto-logout row, as the app words them. */
const UNITS = {
  seconds: 'Second(s)',
  minutes: 'Minute(s)',
  hours: 'Hour(s)',
  days: 'Day(s)'
}

/** An auto-logout time as its row on the phone shows it. */
function autoLogoutText(seconds: number): string {
  const { value, measurement } = secondsToDisplay(seconds)
  return `${value} ${UNITS[measurement]}`
}

/** A visible text as a pattern Mason takes for the whole of it. */
const whole = (text: string): string =>
  `^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`

/** When a setting was read, as a failure names it. */
type When = 'after its change' | 'after the sign-in' | 'on the new phone'

/** Fails the app, naming the setting, unless it reads as it should. */
function requireSetting<T>(
  when: When,
  setting: string,
  found: T,
  expected: T
): void {
  if (found === expected) return
  const say = (value: T): string =>
    value === true ? 'on' : value === false ? 'off' : `"${String(value)}"`
  throw new CheckpointFailure(
    `${setting} is ${say(found)} ${when}, not ${say(expected)}`
  )
}

/** Fails the app, naming the setting, unless the screen shows this text. */
async function requireText(
  ctx: EdgeE2eContext,
  when: When,
  setting: string,
  text: string
): Promise<void> {
  try {
    await ctx.device('phone').assertVisible({
      text: whole(text),
      timeout: ELEMENT_TIMEOUT_MS
    })
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    throw new CheckpointFailure(`${setting} does not show "${text}" ${when}`)
  }
}

/**
 * Fails the app unless Exchange Settings shows the preferred exchange as
 * part 1 chooses it. `gone` is a text of the list it was chosen from.
 */
async function requirePreferred(
  ctx: EdgeE2eContext,
  when: When,
  options: { last: SceneRead; gone?: string }
): Promise<void> {
  if (await showsText(ctx.device('phone'), DECENTRALIZED, options)) return
  throw new CheckpointFailure(
    `The preferred exchange does not show "${DECENTRALIZED}" ${when}`
  )
}

// ---------------------------------------------------------------------
// The peer, and the stack's push database
// ---------------------------------------------------------------------

const asWallet = asObject({ walletId: asString })
const asTransactions = asObject({ isoFiat: asString })
const asAutoLogout = asObject({
  autoLogoutSeconds: asNumber,
  autoLogoutRead: asBoolean
})
const asLocalSettings = asObject({ spamFilterOn: asBoolean })

/** The account's currency as the peer reads it from the synced settings. */
async function peerFiat(
  ctx: EdgeE2eContext,
  walletId: string
): Promise<string> {
  await cliOk(ctx, ['sync'], asObject({}))
  const { isoFiat } = await cliOk(
    ctx,
    [
      'get-transactions',
      `--wallet-id=${walletId}`,
      // Any other threshold is worked out from rates the peer would ask for:
      '--spam-threshold=0'
    ],
    asTransactions
  )
  return isoFiat
}

/**
 * Gives the account its two wallets and reads the settings it starts with.
 * Answers the Bitcoin wallet's id, which the peer reads the currency by.
 */
async function setUpAccount(ctx: EdgeE2eContext): Promise<string> {
  await cliRequirePlugins(
    ctx,
    WALLETS.map(({ pluginId }) => pluginId)
  )
  const ids: string[] = []
  for (const { name, pluginId } of WALLETS) {
    const { walletId } = await cliOk(
      ctx,
      [
        'create-currency-wallet',
        `--wallet-type=wallet:${pluginId}`,
        `--name=${name}`
      ],
      asWallet
    )
    ids.push(walletId)
  }
  const fiat = await peerFiat(ctx, ids[0])
  const { autoLogoutSeconds } = await cliOk(ctx, ['account-info'], asAutoLogout)
  if (fiat !== DEFAULT_FIAT || autoLogoutSeconds !== DEFAULT_AUTO_LOGOUT_S) {
    throw new HarnessError(
      `A fresh account starts with ${fiat} and an auto-logout of ${autoLogoutSeconds} s, not ${DEFAULT_FIAT} and ${DEFAULT_AUTO_LOGOUT_S} s`
    )
  }
  return ids[0]
}

/** What part 1 leaves in the push database for this launch's device. */
interface PushChoices {
  marketing: boolean
  prices: boolean
  hourly: boolean
}

/**
 * This device's waiting Bitcoin alert: its currency pair, and whether it has
 * an hourly change. An alert that another replaced stays in the database as
 * cancelled, so only a waiting one counts.
 */
async function bitcoinAlert(
  ctx: EdgeE2eContext,
  deviceId: string
): Promise<{ currencyPair: unknown; hourly: boolean } | undefined> {
  const [event] = await ctx.stack.control.find('push-events', {
    deviceId,
    state: 'waiting',
    'trigger.type': 'price-change',
    'trigger.pluginId': 'bitcoin'
  })
  if (event == null) return undefined
  const trigger = (event.trigger ?? {}) as Record<string, unknown>
  return {
    currencyPair: trigger.currencyPair,
    hourly: trigger.hourlyChange != null
  }
}

/** Waits until the push server has this device's choices. */
async function pollPushChoices(
  ctx: EdgeE2eContext,
  deviceId: string,
  expected: PushChoices
): Promise<void> {
  let found = ''
  await poll(
    'notification choices on the push server',
    async () => {
      const [device] = await ctx.stack.control.find('push-devices', {
        _id: deviceId
      })
      const alert = await bitcoinAlert(ctx, deviceId)
      const choices = {
        marketing: device?.ignoreMarketing !== true,
        prices: device?.ignorePriceChanges !== true,
        hourly: alert?.hourly
      }
      found = JSON.stringify(choices)
      return found === JSON.stringify(expected) ? true : undefined
    },
    { why: () => `it has ${found}, not ${JSON.stringify(expected)}` }
  )
}

// ---------------------------------------------------------------------
// The phone
// ---------------------------------------------------------------------

/** The settings part 1 leaves, where the scenario does not choose them. */
interface Changed extends PushChoices {
  /** The auto-logout row's text. */
  autoLogout: string
  /** The promotion's code. */
  code: string
}

/** Turns a switch to the state its default is not, on the scene it is on. */
async function changeSwitch(
  ctx: EdgeE2eContext,
  label: string,
  on: boolean,
  options: RowOptions = {}
): Promise<void> {
  const was = await setSwitch(ctx.device('phone'), label, on, options)
  if (was === on) {
    throw new CheckpointFailure(
      `"${label}" was ${on ? 'on' : 'off'} already, before its change`
    )
  }
}

/** A row's label, what it must show, and its setting's name where that is not the label. */
type Expected = [label: string, value: boolean | string, setting?: string]

/**
 * Reads rows of the scene in front, in the scene's order, and fails the app
 * unless each shows what is expected: a switch on or off, or a text.
 */
async function requireRows(
  ctx: EdgeE2eContext,
  when: When,
  expected: Expected[],
  options: RowOptions = {}
): Promise<void> {
  const found = await readRows(
    ctx.device('phone'),
    expected.map(([label, value]) => ({
      label,
      shows: typeof value === 'boolean' ? 'switch' : 'value'
    })),
    options
  )
  expected.forEach(([label, value, setting = label], i) => {
    requireSetting(when, setting, found[i], value)
  })
}

/**
 * Reads each wallet's denomination on the wallet list.
 *
 * A denomination that part 1 read as changed and that is gone after the
 * sign-in may be EdgeApp/edge-core-js#758: core can drop a write to a synced
 * file that lands while it syncs, and the app shows the new value until its
 * next login. It can take any synced setting.
 */
async function requireDenominations(
  ctx: EdgeE2eContext,
  when: When
): Promise<void> {
  await openAssets(ctx, 'phone')
  const found = await readWalletSymbols(ctx.device('phone'), WALLETS)
  WALLETS.forEach(({ asset, symbol }, i) => {
    requireSetting(when, `${asset}'s denomination`, found[i], symbol)
  })
}

/**
 * Turns "Contacts Access" on through the phone's own prompt, which the
 * launch left unasked: one question on Android, two steps on an iPhone.
 */
async function allowContacts(
  ctx: EdgeE2eContext,
  last: SceneRead
): Promise<void> {
  const device = ctx.device('phone')
  await tapSettingsRow(device, CONTACTS, { last })
  const steps =
    ctx.platform('phone') === 'ios' ? ['^Continue$', 'Share All'] : ['^Allow$']
  for (const text of steps) {
    await device.tapOn({ text, timeout: ELEMENT_TIMEOUT_MS })
  }
  await waitForSwitch(device, CONTACTS, true, last)
}

/** Part 1: changes every setting, and ends on the wallet list. */
async function changeSettings(
  ctx: EdgeE2eContext,
  deviceId: string,
  code: string
): Promise<Changed> {
  const device = ctx.device('phone')
  await openSideMenu(ctx, 'phone')
  await openSettings(ctx, 'phone')

  await openSettingsRow(device, PRIVACY)
  await changeSwitch(ctx, PRIVATE_ASSET, true, { fromBuild: true })
  await goBack(ctx, 'phone')

  await openSettingsRow(device, EXCHANGE)
  await openSettingsRow(device, BEST_PRICE)
  await tapFirm(device, { text: DECENTRALIZED })
  // The list and the scene behind it both have the new choice's name, so the
  // old one's going is what says the list closed and the row changed:
  const exchanges: SceneRead = {}
  await requirePreferred(ctx, 'after its change', {
    gone: BEST_PRICE,
    last: exchanges
  })
  await changeSwitch(ctx, SWAP_PROVIDER, false, {
    fromBuild: true,
    last: exchanges
  })
  await goBack(ctx, 'phone')

  // The peer has read its start, so the row must now show another time:
  await openSettingsRow(device, AUTO_LOGOUT)
  await dragWheel(device)
  await tapFirm(device, { text: '^Save$' })
  await device.waitForAnimationToEnd({})
  const settings: SceneRead = {}
  const [autoLogout, contacts] = await readRows(
    device,
    [
      { label: AUTO_LOGOUT, shows: 'value' },
      { label: CONTACTS, shows: 'switch' }
    ],
    { last: settings }
  )
  if (autoLogout === autoLogoutText(DEFAULT_AUTO_LOGOUT_S)) {
    throw new CheckpointFailure(
      `${AUTO_LOGOUT} still shows "${autoLogout}" after its wheel was turned and saved`
    )
  }
  ctx.log(`auto-logout changed to "${autoLogout}"`)

  if (contacts === true) {
    throw new HarnessError(
      'The phone gave the app its contacts before the scenario allowed it'
    )
  }
  await allowContacts(ctx, settings)
  await changeSwitch(ctx, SPAM, false, { last: settings })

  await openSettingsRow(device, ASSETS, { last: settings })
  for (const { asset, denomination } of WALLETS) {
    await chooseDenomination(ctx, asset, denomination, 'phone')
  }
  await goBack(ctx, 'phone')

  await openSettingsRow(device, PROMOTIONS)
  await tapFirm(device, { text: 'Add promotion code' })
  await tapFirm(device, { id: 'textInputModal.textInput' })
  await device.inputText({ text: code })
  await device.pressKey({ key: 'Enter' })
  await requireText(ctx, 'after its change', 'The promotion', code)
  await goBack(ctx, 'phone')

  // The last synced change: the account's settings share one synced
  // repository, so a peer that sees it has been sent the earlier ones too.
  await chooseDefaultFiat(ctx, 'EUR', 'Euro', 'phone')
  await requireRows(ctx, 'after its change', [[CURRENCY, 'EUR']], {
    direction: 'UP',
    last: settings
  })
  // A new currency replaces each asset's price alert with one that has both
  // its changes on, some time after the row has changed, so an hourly change
  // turned off before that would come back on:
  await poll('Bitcoin price alert in euros', async () => {
    const alert = await bitcoinAlert(ctx, deviceId)
    return alert?.currencyPair === 'BTC_iso:EUR' ? alert : undefined
  })

  // Each to the opposite of what it shows. "Enable Price Alerts" is the
  // last, since it disables the assets' rows when it is off:
  await openSettingsRow(device, NOTIFICATIONS, { last: settings })
  const last: SceneRead = {}
  const marketing = !(await setSwitch(device, MARKETING_ALERTS, undefined, {
    last
  }))
  await openSettingsRow(device, 'Bitcoin', { fromBuild: true, last })
  const hourly = !(await setSwitch(device, HOURLY))
  await goBack(ctx, 'phone')
  const prices = !(await setSwitch(device, PRICE_ALERTS))
  await pollPushChoices(ctx, deviceId, { marketing, prices, hourly })
  await goBack(ctx, 'phone')
  await goBack(ctx, 'phone')

  // The denomination's own page marks it by an icon alone, so a choice that
  // did not take shows first here:
  await requireDenominations(ctx, 'after its change')
  return { marketing, prices, hourly, autoLogout: String(autoLogout), code }
}

/**
 * Reads every synced setting again, from a sign-in: first the two that
 * Settings shows itself, with a checkpoint of them, then each scene in turn.
 * Ends on Settings, near its foot.
 */
async function requireSynced(
  ctx: EdgeE2eContext,
  when: When,
  { autoLogout, code }: Changed,
  checkpoint: string
): Promise<void> {
  const device = ctx.device('phone')
  await requireDenominations(ctx, when)
  await openSideMenu(ctx, 'phone')
  await openSettings(ctx, 'phone')
  const settings: SceneRead = {}
  await requireRows(
    ctx,
    when,
    [
      [AUTO_LOGOUT, autoLogout],
      [CURRENCY, 'EUR']
    ],
    { clear: true, last: settings }
  )
  await ctx.checkpoint(checkpoint, {
    on: 'phone',
    expect: [{ text: whole(autoLogout) }, { text: whole('EUR') }]
  })

  await openSettingsRow(device, PRIVACY, { direction: 'UP', last: settings })
  await requireRows(
    ctx,
    when,
    [[PRIVATE_ASSET, true, `${PRIVATE_ASSET}'s Nym mixnet`]],
    { fromBuild: true }
  )
  await goBack(ctx, 'phone')

  await openSettingsRow(device, EXCHANGE)
  const exchanges: SceneRead = {}
  await requirePreferred(ctx, when, { last: exchanges })
  await requireRows(ctx, when, [[SWAP_PROVIDER, false]], {
    fromBuild: true,
    last: exchanges
  })
  await goBack(ctx, 'phone')

  await openSettingsRow(device, PROMOTIONS)
  await requireText(ctx, when, 'The promotion', code)
  await goBack(ctx, 'phone')
}

/** Part 2: every setting is as part 1 left it after a sign-out and sign-in. */
async function requireKept(
  ctx: EdgeE2eContext,
  account: FreshAccount,
  changed: Changed
): Promise<void> {
  const device = ctx.device('phone')
  const when = 'after the sign-in'
  const up = { direction: 'UP' } as const
  await logoutAndBack(ctx, account, 'phone')
  await requireSynced(ctx, when, changed, 'settings-kept')

  await openSettingsRow(device, NOTIFICATIONS, up)
  const alerts: SceneRead = {}
  await requireRows(
    ctx,
    when,
    [
      [MARKETING_ALERTS, changed.marketing],
      [PRICE_ALERTS, changed.prices]
    ],
    { last: alerts }
  )
  // The assets' rows open only while this is on:
  await setSwitch(device, PRICE_ALERTS, true, { last: alerts })
  await openSettingsRow(device, 'Bitcoin', { fromBuild: true, last: alerts })
  await requireRows(ctx, when, [
    [HOURLY, changed.hourly, `Bitcoin's "${HOURLY}"`]
  ])
  await goBack(ctx, 'phone')
  await goBack(ctx, 'phone')

  // From the foot of the scene up:
  const settings: SceneRead = {}
  await requireRows(
    ctx,
    when,
    [
      [SPAM, false],
      [CONTACTS, true]
    ],
    { ...up, last: settings }
  )
  // An app cannot give a permission back, so the switch, once on, opens the
  // app's page in the phone's settings. It leaves the app, so it goes last:
  await tapSettingsRow(device, CONTACTS, { ...up, last: settings })
  // A checkpoint does not wait for the phone's own screen to be in front:
  const contactsPage =
    ctx.platform('phone') === 'ios' ? '^Contacts$' : '^App info$'
  await device.assertVisible({
    text: contactsPage,
    timeout: ELEMENT_TIMEOUT_MS
  })
  await ctx.checkpoint('contacts-system-settings', {
    on: 'phone',
    systemScreen: true,
    // The app's own name is what tells its page from another:
    expect: [{ text: whole(appName(ctx, 'phone')) }, { text: contactsPage }]
  })
}

/** Part 3: the peer reads the synced settings, and none of the phone's own. */
async function requireOnPeer(
  ctx: EdgeE2eContext,
  walletId: string,
  { autoLogout }: Changed
): Promise<void> {
  let fiat = ''
  await poll(
    `${CURRENCY} iso:EUR on the peer`,
    async () => {
      fiat = await peerFiat(ctx, walletId)
      return fiat === 'iso:EUR' ? true : undefined
    },
    { why: () => `it has ${fiat}` }
  )
  // The peer reads the currency from the synced file on each call, but the
  // auto-logout from its session, which reads that file again every 15 s:
  let found = ''
  await poll(
    `${AUTO_LOGOUT} "${autoLogout}" on the peer`,
    async () => {
      const { autoLogoutRead, autoLogoutSeconds } = await cliOk(
        ctx,
        ['account-info'],
        asAutoLogout
      )
      found = autoLogoutRead
        ? `it has "${autoLogoutText(autoLogoutSeconds)}"`
        : "it has not read the account's settings"
      return autoLogoutRead && autoLogoutText(autoLogoutSeconds) === autoLogout
        ? true
        : undefined
    },
    { tries: 31, why: () => found }
  )
  const { spamFilterOn } = await cliOk(ctx, ['local-settings'], asLocalSettings)
  if (!spamFilterOn) {
    throw new CheckpointFailure(
      `${SPAM} is off on the peer: the phone's own choice reached another device`
    )
  }
}

/** Part 4: a new phone has the synced settings, and its own at their start. */
async function requireOnNewPhone(
  ctx: EdgeE2eContext,
  account: FreshAccount,
  changed: Changed
): Promise<void> {
  const device = ctx.device('phone')
  const when = 'on the new phone'
  await signInOnNewPhone(ctx, account, 'phone')
  await requireSynced(ctx, when, changed, 'settings-synced')

  // Part 1 turned each of these over, so its opposite is what it was before:
  const up = { direction: 'UP' } as const
  await openSettingsRow(device, NOTIFICATIONS, up)
  const alerts: SceneRead = {}
  await requireRows(
    ctx,
    when,
    [
      [MARKETING_ALERTS, !changed.marketing],
      [PRICE_ALERTS, !changed.prices]
    ],
    { last: alerts }
  )
  await openSettingsRow(device, 'Bitcoin', { fromBuild: true, last: alerts })
  await requireRows(ctx, when, [
    [HOURLY, !changed.hourly, `Bitcoin's "${HOURLY}"`]
  ])
  await goBack(ctx, 'phone')
  await goBack(ctx, 'phone')
  await requireRows(
    ctx,
    when,
    [
      [SPAM, true],
      [CONTACTS, false]
    ],
    { ...up, clear: true }
  )
  await ctx.checkpoint('settings-device-only', {
    on: 'phone',
    expect: [{ text: whole(CONTACTS) }, { text: whole(SPAM) }]
  })
}

/**
 * Every setting of an account, changed once and then read in three places:
 * on the same phone after a sign-out, on the account's CLI peer, and on a
 * phone that starts empty. The account's own settings must reach all three.
 * The phone's own (the contacts, the spam filter and the notifications) must
 * stay on it.
 */
export default defineHarness({
  id: 'settings/account/all',
  title:
    'Every setting lasts a sign-out; the account’s reach its other devices, and the phone’s own stay on it',
  kind: 'e2e',
  covers: [
    'src/actions/AccountReferralActions.ts',
    'src/actions/LocalSettingsActions.ts',
    'src/actions/NotificationActions.ts',
    'src/actions/SettingsActions.tsx',
    'src/components/modals/AutoLogoutModal.tsx',
    'src/components/scenes/AssetSettingsScene.tsx',
    'src/components/scenes/CurrencyNotificationScene.tsx',
    'src/components/scenes/CurrencySettingsScene.tsx',
    'src/components/scenes/DefaultFiatSettingScene.tsx',
    'src/components/scenes/NotificationScene.tsx',
    'src/components/scenes/PrivacySettingsScene.tsx',
    'src/components/scenes/PromotionSettingsScene.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'src/components/scenes/SwapSettingsScene.tsx',
    'src/components/services/PermissionsManager.tsx',
    // From the stored denomination to the symbol on a wallet's row:
    'src/components/text/CryptoText.tsx',
    'src/components/themed/WalletListCurrencyRow.tsx',
    'src/hooks/useCryptoText.ts',
    'src/hooks/useDisplayDenom.ts',
    'src/selectors/DenominationSelectors.ts',
    'src/util/cryptoTextUtils.ts',
    'src/util/exchangeDenom.ts',
    'src/util/displayTime.ts',
    'e2e/rigs/newPhone.ts',
    'e2e/rigs/permissions.ts',
    'e2e/rigs/relogin.ts',
    'e2e/rigs/settings.ts'
  ],
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: { class: 'android-phone' }, simulator: 'never' }
      ]
    }
  },
  stack: 'isolated',
  world: 'fresh',
  apps: ['edge-ios', 'edge-android'],
  cli: true,
  minutes: 23,
  scenarios: {
    async each(ctx) {
      const { control } = ctx.stack
      const account = await ctx.freshAccount()
      const walletId = await setUpAccount(ctx)

      const id = Math.random().toString(36).slice(2, 10)
      const code = `e2e-code-${id}`
      const promotion = `e2e-promo-${id}`
      let passed = false
      try {
        // The app adds a code only when the server knows its promotion:
        await control.putDocs('referral_promos', [
          { _id: promotion, messages: [], plugins: [] }
        ])
        await control.putDocs('referral_links', [{ _id: code, promotion }])

        // A stack reused with --stack keeps earlier runs' devices:
        const holdsLogin = {
          loginIds: { $elemMatch: { $eq: account.loginId } }
        }
        const readDevices = async (): ReturnType<typeof control.find> =>
          await control.find('push-devices', holdsLogin)
        const earlier = new Set((await readDevices()).map(doc => doc._id))

        await launchContactsUnasked(ctx, 'phone')
        await signInWithPassword(ctx, account, 'phone')
        await dismissModals(ctx, 'phone')
        const { _id: deviceId } = await pollPushDevice(readDevices, earlier)

        const changed = await changeSettings(ctx, deviceId, code)
        await requireKept(ctx, account, changed)
        await requireOnPeer(ctx, walletId, changed)
        await requireOnNewPhone(ctx, account, changed)
        passed = true
      } finally {
        await cleanUp(ctx, passed, [
          async () => {
            await control.removeDocs('referral_links', [code])
          },
          async () => {
            await control.removeDocs('referral_promos', [promotion])
          }
        ])
      }
    }
  }
})
