// The app's own version: Q lanes run the app built from this checkout's GUI
// commit (or the app pin, at the same version):
import packageJson from '../../../../package.json'
import type { EdgeE2eContext } from '../../../core/context'
import type { CoinrankInput } from '../../../core/control'
import { defineHarness } from '../../../core/e2eSpec'
import {
  LOGS_RECORDS,
  logUploadSelector,
  pickLogUpload
} from '../../../core/logUploads'
import { priceAlertHistory, priceAlertRate } from '../../../core/priceAlert'
import {
  rateHistoryDocs,
  type RateHistoryEntry,
  RATES_DATA
} from '../../../core/rateHistory'
import { stackLinkOf } from '../../../core/stackLink'
import { launchCleared, WELCOME_TEXT } from '../../../rigs/launch'
import { SIGN_IN_TEXT, signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { WALLET_PRICES } from '../../../rigs/prices'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'

/**
 * The stack's own prices for this spec, anchored on USD: the wallet list's
 * ($10,000 for every crypto asset but Ethereum's $2,500), and 0.9 euros to
 * the dollar. Every other fiat is 1:1 with USD.
 */
const FIXED_RATES = {
  ...WALLET_PRICES,
  overrides: [
    ...WALLET_PRICES.overrides,
    { rate: 0.9, fiatCurrency: 'iso:EUR' }
  ]
}

/**
 * Yesterday's stored USD prices: Bitcoin up 25% since ($8,000 to $10,000) and
 * Ethereum down 50% ($5,000 to $2,500). The app asks for yesterday's price at
 * its local hour, floored, a day ago; rows from 26 to 22 hours ago cover that
 * hour in any time zone and across an hour turning over during the run.
 */
function yesterdayHistory(now: number): RateHistoryEntry[] {
  const hour = 60 * 60 * 1000
  return [
    {
      from: new Date(now - 26 * hour).toISOString(),
      to: new Date(now - 22 * hour).toISOString(),
      crypto: { bitcoin: 8000, ethereum: 5000 }
    }
  ]
}

/**
 * Markets prices no other source answers, in USD: the rates server converts
 * them to euros through the fixed rates (0.9), so `€18,000` proves that too.
 * Each converts to a whole number of euros: Markets truncates a price, so a
 * float a hair under one (3000 to 2699.99…) would show a euro less.
 */
const COINRANK: CoinrankInput = {
  markets: [
    {
      assetId: 'bitcoin',
      currencyCode: 'BTC',
      currencyName: 'Bitcoin',
      rank: 1,
      price: 20000,
      marketCap: 400e9,
      percentChange: { hours24: 7.5 }
    },
    {
      assetId: 'ethereum',
      currencyCode: 'ETH',
      currencyName: 'Ethereum',
      rank: 2,
      price: 5000,
      marketCap: 300e9,
      percentChange: { hours24: -3.5 }
    }
  ]
}

/** The notification the hourly Bitcoin alert sends, as the app words it. */
const BITCOIN_UP = '.*Bitcoin \\(BTC\\) is up.*'

/** Opens the phone's notification shade (Android) or Notification Center (iOS) from the home screen. */
async function openNotifications(ctx: EdgeE2eContext): Promise<void> {
  const device = ctx.device('phone')
  // Notification Center comes down from the top left on an iPhone; the
  // shade from anywhere along an Android phone's top edge:
  await device.swipe({
    start: ctx.platform('phone') === 'ios' ? '10%, 0%' : '50%, 0%',
    end: ctx.platform('phone') === 'ios' ? '10%, 70%' : '50%, 70%'
  })
}

/**
 * Opens Help from the password sign-in scene and scrolls to the modal's
 * footer, whose last lines are the version, the build and, in a build on a
 * stack, "Test stack: <name>".
 */
async function openHelpFooter(ctx: EdgeE2eContext): Promise<void> {
  const device = ctx.device('phone')
  await tapFirm(device, { text: SIGN_IN_TEXT })
  await tapFirm(device, { text: 'Help' })
  await device.scrollUntilVisible({
    element: { text: 'Build .*' },
    direction: 'DOWN',
    timeout: 30000
  })
}

const POLL_MS = 2000
const POLL_TRIES = 30

/** Calls `read` every two seconds for up to a minute, until it answers. */
async function poll<T>(
  what: string,
  read: () => Promise<T | undefined>
): Promise<T> {
  for (let i = 0; i < POLL_TRIES; ++i) {
    const found = await read()
    if (found !== undefined) return found
    await new Promise(resolve => setTimeout(resolve, POLL_MS))
  }
  throw new Error(`No ${what} within ${(POLL_MS * POLL_TRIES) / 1000} s`)
}

interface AccessLine {
  host: string
  method: string
  uri: string
  userAgent: string
}

/** The access log's requests, from Caddy's JSON lines. */
function accessLines(text: string): AccessLine[] {
  const out: AccessLine[] = []
  for (const line of text.split('\n')) {
    try {
      const { request } = JSON.parse(line)
      const agent = request.headers?.['User-Agent'] ?? []
      out.push({
        host: request.host,
        method: request.method,
        uri: request.uri,
        userAgent: Array.isArray(agent) ? agent.join(' ') : String(agent)
      })
    } catch {}
  }
  return out
}

/**
 * The app's (not the harness's, which runs in Node) requests to `host` for
 * `path`, or for any path `path` matches.
 */
function appRequests(
  lines: AccessLine[],
  hostUrl: string | undefined,
  method: string,
  path: string | RegExp
): AccessLine[] {
  if (hostUrl == null) return []
  const host = new URL(hostUrl).hostname
  return lines.filter(line => {
    const uri = line.uri.split('?')[0]
    return (
      line.host === host &&
      line.method === method &&
      (typeof path === 'string' ? uri === path : path.test(uri)) &&
      !/node|undici/i.test(line.userAgent)
    )
  })
}

/** Whether the app asked `host` for `path`. */
function appAsked(
  lines: AccessLine[],
  hostUrl: string | undefined,
  method: string,
  path: string | RegExp
): boolean {
  return appRequests(lines, hostUrl, method, path).length > 0
}

/** Switches the account's currency through Settings, back to the wallet list. */
async function chooseCurrency(
  ctx: EdgeE2eContext,
  code: string,
  name: string
): Promise<void> {
  const device = ctx.device('phone')
  await openSideMenu(ctx, 'phone')
  await openSettings(ctx, 'phone')
  // The row is below the fold on a phone; an iPhone's deep snapshots make
  // this slow there, so it gets two minutes:
  await device.scrollUntilVisible({
    element: { text: 'Default Currency' },
    direction: 'DOWN',
    timeout: 120000
  })
  await tapFirm(device, { text: 'Default Currency' })
  await tapFirm(device, { text: 'Choose a fiat currency' })
  // Typing the code and tapping the row's name keeps the tap off the
  // search field's own text. Choosing a row returns to Settings:
  await device.inputText({ text: code })
  await tapFirm(device, { text: name })
  await device.waitForAnimationToEnd({})
  await goBack(ctx, 'phone')
  await openAssets(ctx, 'phone')
}

/** Opens Markets from the side menu and waits for its first row. */
async function openMarkets(ctx: EdgeE2eContext): Promise<void> {
  const device = ctx.device('phone')
  await openSideMenu(ctx, 'phone')
  await tapFirm(device, { text: 'Markets' })
  await device.assertVisible({ text: 'BTC', timeout: 60000 })
}

/** Throws unless the app asked the stack for each `[host, method, path]`. */
function requireAsked(
  lines: AccessLine[],
  asks: Array<[string, string | undefined, string, string | RegExp]>
): void {
  const missing = asks
    .filter(([, host, method, path]) => !appAsked(lines, host, method, path))
    .map(([name, , method, path]) => `${method} ${path} on the ${name} host`)
  if (missing.length > 0) {
    throw new Error(`The app never sent ${missing.join(' or ')}`)
  }
}

/** Sends the logs from Settings, as a user does for support. */
async function sendLogs(ctx: EdgeE2eContext): Promise<void> {
  const device = ctx.device('phone')
  await openSideMenu(ctx, 'phone')
  await openSettings(ctx, 'phone')
  // The row is at the foot of Settings:
  await device.scrollUntilVisible({
    element: { text: 'Export Logs' },
    direction: 'DOWN',
    timeout: 120000
  })
  await tapFirm(device, { text: 'Export Logs' })
  // The send button names the app (`Send to Edge`, or the develop app's name):
  await tapFirm(device, { text: 'Send to .*' })
}

/**
 * The swap plugins' exchange info: lifi, rango, xrpdex, thorchain,
 * mayaprotocol and swapkit each ask for it (`/v1/exchangeInfo/<appId>`) as
 * their first quote starts, before any provider is asked, so the request
 * proves the stack's info server whatever the provider then answers (the
 * stack's exchange info names stale thornodes, so a thorchain quote fails
 * after it). The app's own exchange info comes from the info rollup,
 * another path, so a request here is a plugin's.
 */
const EXCHANGE_INFO = /^\/v1\/exchangeInfo\/[^/]+$/

/**
 * The app on a stack gets its prices from the stack's fixed-rates server,
 * yesterday's from the rates server's stored history, Markets from the
 * coinrank the stack writes into Redis, registers with its capture-only
 * push server, sends its logs to the stack's logs server, and its swap
 * plugins read the stack's info server. No golden: the screens show prices,
 * changes and live notification cards.
 */
export default defineHarness({
  id: 'platform/stack/servers',
  title:
    'The app shows the stack’s fixed prices, stored history and markets, a push to its login is captured, a real price alert reaches the phone, its logs land on the stack, a swap quote asks the stack’s servers, and Help names the stack',
  kind: 'e2e',
  covers: [
    'src/util/e2eStack.ts',
    'src/util/network.ts',
    'src/util/PushClient/PushClient.ts',
    'src/util/corePlugins.ts',
    'src/actions/NotificationActions.ts',
    'src/actions/DeviceReferralActions.ts',
    'src/components/themed/WalletListCurrencyRow.tsx',
    'src/components/text/AssetChangeText.tsx',
    'src/actions/ExchangeRateActions.ts',
    'src/components/scenes/CoinRankingScene.tsx',
    'src/components/rows/CoinRankRow.tsx',
    'src/components/scenes/DefaultFiatSettingScene.tsx',
    'src/actions/LogActions.tsx',
    'src/components/modals/LogsModal.tsx',
    'src/components/scenes/SwapCreateScene.tsx',
    'src/components/modals/HelpModal.tsx',
    'e2e/stack/routes.ts'
  ],
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: { class: 'android-phone' },
          simulator: 'never'
        }
      ]
    }
  },
  stack: 'isolated',
  // pushReal's stack sends through Firebase; every other scenario's captures:
  stackOptions: { pushReal: { push: 'deliver' } },
  fixtures: ['hello'],
  apps: ['edge-ios', 'edge-android'],
  minutes: 10,
  scenarios: {
    async prices(ctx) {
      const { control, hosts } = ctx.stack
      await control.setFixedRates(FIXED_RATES)
      try {
        const { to: since } = await control.serverLog('caddy', 'end')

        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        await dismissModals(ctx, 'phone')
        await openAssets(ctx, 'phone')
        // The rows show one unit's price, without cents:
        await ctx.checkpoint('prices-listed', {
          on: 'phone',
          expect: [
            { text: 'My Bitcoin' },
            { text: 'My Ethereum' },
            { text: '$10,000' },
            { text: '$2,500' }
          ]
        })

        // The app asks for USD prices and the euro's USD rate, then divides,
        // so these prove the fiat override end to end:
        await chooseCurrency(ctx, 'EUR', 'Euro')
        await ctx.checkpoint('prices-listed-eur', {
          on: 'phone',
          expect: [{ text: '€9,000' }, { text: '€2,250' }]
        })

        // The app asks for its install reason (`GET /ref`) only on its first
        // launch, before the stack link is saved, so its events prove the
        // referral host instead:
        requireAsked(
          accessLines((await control.serverLog('caddy', since)).text),
          [
            ['rates', hosts.rates, 'POST', '/v3/rates'],
            ['referral', hosts.referral, 'POST', '/api/v1/event']
          ]
        )
      } finally {
        await control.setFixedRates(null)
      }
    },

    async history(ctx) {
      const { control } = ctx.stack
      // Yesterday's prices are plain rows in the rates server's database:
      const rows = rateHistoryDocs(yesterdayHistory(Date.now()))
      await control.setFixedRates(FIXED_RATES)
      try {
        await control.putDocs(RATES_DATA, rows)

        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        await dismissModals(ctx, 'phone')
        await openAssets(ctx, 'phone')
        // Each row's 24-hour change compares today's fixed price with
        // yesterday's stored one. A `+` is a regex character, so it is escaped:
        await ctx.checkpoint('history-changes', {
          on: 'phone',
          expect: [
            { text: '$10,000' },
            { text: '\\+25%' },
            { text: '$2,500' },
            { text: '-50%' }
          ]
        })
      } finally {
        await control.removeDocs(
          RATES_DATA,
          rows.map(row => row._id)
        )
        await control.setFixedRates(null)
      }
    },

    async markets(ctx) {
      const { control, hosts } = ctx.stack
      await control.setFixedRates(FIXED_RATES)
      try {
        await control.setCoinrank(COINRANK)
        const { to: since } = await control.serverLog('caddy', 'end')

        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        await dismissModals(ctx, 'phone')
        await openMarkets(ctx)
        await ctx.checkpoint('markets-usd', {
          on: 'phone',
          expect: [
            { text: 'BTC' },
            { text: '$20,000' },
            { text: '\\+7\\.5%' },
            { text: '$400 B' },
            { text: 'ETH' },
            { text: '$5,000' },
            { text: '-3.5%' }
          ]
        })
        requireAsked(
          accessLines((await control.serverLog('caddy', since)).text),
          [['rates', hosts.rates, 'GET', '/v2/coinrank']]
        )

        // In euros the rates server converts the list through the fixed rates:
        await goBack(ctx, 'phone')
        await chooseCurrency(ctx, 'EUR', 'Euro')
        await openMarkets(ctx)
        await ctx.checkpoint('markets-eur', {
          on: 'phone',
          expect: [{ text: '€18,000' }, { text: '€4,500' }]
        })
      } finally {
        await control.setCoinrank(null)
        await control.setFixedRates(null)
      }
    },

    async push(ctx) {
      const { control } = ctx.stack
      const { loginId } = ctx.account('user')
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')

      const device = await poll('push device for the login', async () => {
        const docs = await control.find('push-devices', {
          loginIds: { $elemMatch: { $eq: loginId } }
        })
        return docs[0]
      })
      ctx.log(`push device ${device._id} holds the login`)

      const title = 'E2E push'
      await control.notifyPush({
        loginId,
        title,
        body: 'Captured, not delivered'
      })
      const captures = await poll('capture of the push', async () => {
        const docs = await control.find('push-captures', { loginId, title })
        return docs.length > 0 ? docs : undefined
      })
      const mine = captures.filter(doc => doc.deviceId === device._id)
      if (
        mine.length !== 1 ||
        mine[0].outcome !== 'captured' ||
        mine[0].hasToken !== true
      ) {
        throw new Error(
          `Expected one captured push with a token for ${
            device._id
          }, got ${JSON.stringify(
            mine.map(doc => ({
              outcome: doc.outcome,
              reason: doc.reason,
              hasToken: doc.hasToken
            }))
          )}`
        )
      }

      await ctx.checkpoint('push-captured', { on: 'phone' })
    },

    async logs(ctx) {
      const { control, hosts } = ctx.stack
      const { loginId } = ctx.account('user')
      const startedAt = Date.now()
      const { to: since } = await control.serverLog('caddy', 'end')

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')
      await sendLogs(ctx)
      await ctx.checkpoint('logs-sent', {
        on: 'phone',
        expect: [{ text: 'Logs have been sent' }]
      })

      // The info upload carries the logged-in user; the activity one does not:
      const expected = {
        startedAt,
        loginId,
        platform: ctx.platform('phone'),
        appVersion: packageJson.version
      }
      let problem = ''
      const upload = await poll('log upload on the stack', async () => {
        const docs = await control.find(
          LOGS_RECORDS,
          logUploadSelector(startedAt, loginId)
        )
        const picked = pickLogUpload(docs, expected)
        if ('upload' in picked) return picked.upload
        problem = picked.problem
        return undefined
      }).catch((error: unknown) => {
        throw new Error(`${String(error)}: ${problem}`)
      })
      ctx.log(`log upload on the stack: ${JSON.stringify(upload)}`)

      // It went to the stack's logs host, not logs1.edge.app:
      requireAsked(
        accessLines((await control.serverLog('caddy', since)).text),
        [['logs', hosts.logs, 'PUT', '/v1/log/']]
      )
    },

    // Needs `--with edge-exchange-plugins=paul/e2eTesting` (77fbfc3a or
    // later): only that branch's plugins read the stack's `infoServers` and
    // rates servers. The npm release this checkout pins (2.64.0) asks the
    // production servers, so the poll after Next never sees the stack's info
    // host, and the scenario fails there.
    async swapQuote(ctx) {
      const { control, hosts } = ctx.stack
      const device = ctx.device('phone')
      await control.setFixedRates(FIXED_RATES)
      try {
        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        await dismissModals(ctx, 'phone')

        await tapFirm(device, { text: 'Exchange' })
        await tapFirm(device, { text: 'Select Source Wallet' })
        await tapFirm(device, { text: 'My Bitcoin' })
        await tapFirm(device, { text: 'Select Receiving Wallet' })
        await tapFirm(device, { text: 'My Ethereum' })
        // The wallets hold nothing, so the amount is the receiving side's:
        // a quote "to" an amount is not checked against the balance.
        await tapFirm(device, { text: 'Tap to edit', index: '1' })
        await device.inputText({ text: '1' })
        // The scene prices it from the stack's fixed rates (ETH at $2,500):
        await ctx.checkpoint('swap-amount', {
          on: 'phone',
          expect: [{ text: '.*2,500.*' }]
        })

        const { to: since } = await control.serverLog('caddy', 'end')
        await tapFirm(device, { text: 'Next' })
        let lines: AccessLine[] = []
        await poll(
          'swap plugin request to the stack’s info server (built --with edge-exchange-plugins=paul/e2eTesting?)',
          async () => {
            lines = accessLines((await control.serverLog('caddy', since)).text)
            return appAsked(lines, hosts.info, 'GET', EXCHANGE_INFO)
              ? true
              : undefined
          }
        )
        // The rates half is the scene's price above. A plugin's rates lookup
        // (rango's v3, exolix's v2) needs a quote the empty wallets cannot
        // reach, and the log cannot tell it from the app's own v3 call, so
        // the rates requests after Next are only recorded:
        const asked = [
          ...appRequests(lines, hosts.info, 'GET', EXCHANGE_INFO),
          ...appRequests(lines, hosts.rates, 'POST', /^\/v[23]\//)
        ]
        ctx.log(
          `after Next the app asked the stack: ${JSON.stringify(
            asked.map(line => `${line.method} ${line.host}${line.uri}`)
          )}`
        )
        // Whatever the quote's outcome (the wallets are empty), the scene
        // settles on a quote or an error:
        await device.waitForAnimationToEnd({})
        await ctx.checkpoint('swap-quoted', { on: 'phone' })
      } finally {
        await control.setFixedRates(null)
      }
    },

    // The device check of two Base UI changes: Help's footer names the stack
    // only in a build on one, and the stack link (`stackLinkOf`) says it
    // saved the stack, or, signed in, that it refused it (M0's guard; the
    // `stack-refused` step passes only on a build with M0). It ends with the app's state cleared and no stack saved.
    async helpStack(ctx) {
      const device = ctx.device('phone')
      const appId = ctx.app('phone')
      const { name } = ctx.stack
      const stackLine = `Test stack: ${name}`

      // The run's own launch is on the stack, so Help names it:
      await launchCleared(ctx, 'phone')
      await openHelpFooter(ctx)
      await ctx.checkpoint('help-stack', {
        on: 'phone',
        expect: [{ text: stackLine }]
      })

      // The link again, on the welcome screen, brings up its notice. An e2e
      // build refuses the link while an account is logged in or a login is
      // saved, so nothing before this signs in:
      await launchCleared(ctx, 'phone')
      await ctx.checkpoint('stack-notice-before', {
        on: 'phone',
        expect: [{ text: WELCOME_TEXT }]
      })
      await device.openLink({ link: stackLinkOf(name) })
      // Android remembers the runner's choice of Edge for edge:// links and
      // asks once more, offering "Just once" for Edge itself:
      await device.tapOn({
        text: 'Just once',
        optional: true,
        platform: 'android',
        timeout: 5000
      })
      await ctx.checkpoint('stack-notice', {
        on: 'phone',
        expect: [{ text: `Test stack set: ${name}` }]
      })
      await tapFirm(device, { text: 'OK' })

      // Signed in, with the login saved, an e2e build refuses the link (M0's
      // guard), so a stack is never switched under an account:
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')
      await device.openLink({ link: stackLinkOf(name) })
      await device.tapOn({
        text: 'Just once',
        optional: true,
        platform: 'android',
        timeout: 5000
      })
      await ctx.checkpoint('stack-refused', {
        on: 'phone',
        expect: [{ text: 'Test stack not set.*' }]
      })
      // The refusal comes in the notice's own modal:
      await tapFirm(device, { text: 'OK' })

      // Cleared, and launched with no link, the app is on no stack:
      await device.clearState({ appId })
      await device.launchApp({ appId })
      await device.assertVisible({ text: WELCOME_TEXT, timeout: 30000 })
      await openHelpFooter(ctx)
      await ctx.checkpoint('help-no-stack', {
        on: 'phone',
        expect: [{ text: 'Build .*' }, { text: 'Test stack: .*', absent: true }]
      })
    },

    async pushReal(ctx) {
      const { control } = ctx.stack
      const { loginId } = ctx.account('user')
      // Bitcoin is the default fixed rate, $10,000:
      const price = FIXED_RATES.default
      let rows: Array<{ _id: string }> = []
      await control.setFixedRates(FIXED_RATES)
      try {
        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        // The push needs the permission: Enable on the login's sheet, then
        // Allow on the phone's prompt (nothing else in the app asks for it):
        await dismissModals(ctx, 'phone', { notifications: 'enable' })

        // Logging in registers the device, with its Firebase token, and
        // turns on a price alert for each wallet asset (the app's default):
        await poll('push device with a token for the login', async () => {
          const docs = await control.find('push-devices', {
            loginIds: { $elemMatch: { $eq: loginId } }
          })
          return docs.find(doc => typeof doc.deviceToken === 'string')
        })
        const alert = await poll('Bitcoin price alert', async () => {
          const docs = await control.find('push-events', {
            // The stack is this run's alone, so any Bitcoin alert is the app's:
            'trigger.type': 'price-change',
            'trigger.pluginId': 'bitcoin'
          })
          return docs[0]
        })
        const trigger = alert.trigger as { hourlyChange?: number }
        ctx.log(`price alert ${alert._id}: ${JSON.stringify(alert.trigger)}`)

        // The price an hour and a day ago, then a price past the hourly
        // threshold, which the daemon turns into a push:
        const { to: publishFrom } = await control.serverLog(
          'push-publish',
          'end'
        )
        const { to: changeFrom } = await control.serverLog(
          'push-price-change',
          'end'
        )
        const docs = rateHistoryDocs(
          priceAlertHistory(Date.now(), 'bitcoin', price)
        )
        rows = docs
        await control.putDocs(RATES_DATA, docs)
        // In the foreground the push is only an in-app flash, which neither
        // phone posts as a notification, so Edge goes to the background first:
        await ctx.device('phone').pressKey({ key: 'Home' })
        const moved = priceAlertRate(price, trigger.hourlyChange ?? NaN)
        await control.setFixedRates({
          ...FIXED_RATES,
          overrides: [
            { rate: moved, pluginId: 'bitcoin', tokenId: null },
            ...FIXED_RATES.overrides
          ]
        })
        ctx.log(`Bitcoin moved from ${price} to ${moved} USD`)

        const sent = await poll('push sent by the publish daemon', async () => {
          const { text } = await control.serverLog('push-publish', publishFrom)
          return /Send to (login|device)/.test(text) ? text : undefined
        })
        // A delivering stack sends; it never captures, and Firebase took it:
        if (/Captured push|Unknown error|Disabling device/.test(sent)) {
          throw new Error(`The push server did not deliver the push:\n${sent}`)
        }
        // The price-change daemon's decision that set it off:
        const { text: change } = await control.serverLog(
          'push-price-change',
          changeFrom
        )
        if (!change.includes('Sending price change')) {
          throw new Error(
            `The price-change daemon logged no "Sending price change":\n${change}`
          )
        }
        ctx.log(`push-price-change log:\n${change}`)
        ctx.log(`push-publish log:\n${sent}`)

        await openNotifications(ctx)
        await ctx.checkpoint('push-real-shade', {
          on: 'phone',
          expect: [{ text: BITCOIN_UP }]
        })
      } finally {
        if (rows.length > 0) {
          await control.removeDocs(
            RATES_DATA,
            rows.map(row => row._id)
          )
        }
        await control.setFixedRates(null)
      }
    }
  }
})
