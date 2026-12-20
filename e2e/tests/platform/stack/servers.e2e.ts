import { npmPinned } from '../../../core/composition'
import type { EdgeE2eContext } from '../../../core/context'
import type { CoinrankInput } from '../../../core/control'
import { hierarchyTexts } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import {
  LOGS_RECORDS,
  logUploadSelector,
  pickLogUpload
} from '../../../core/logUploads'
import {
  checkDelivered,
  priceAlertHistory,
  priceAlertRate,
  type PushUnit,
  waitForSend
} from '../../../core/priceAlert'
import {
  rateHistoryDocs,
  type RateHistoryEntry,
  RATES_DATA
} from '../../../core/rateHistory'
import { BlockedError, HarnessError } from '../../../core/result'
import {
  accessLines,
  appAsked,
  appRequests,
  EXCHANGE_INFO,
  poll,
  pollPushDevice,
  requireAsked
} from '../../../core/serverChecks'
import { stackLinkOf } from '../../../core/stackLink'
import {
  launchCleared,
  launchOffStack,
  WELCOME_TEXT
} from '../../../rigs/launch'
import { openPasswordSignIn, signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { WALLET_PRICES } from '../../../rigs/prices'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { endQuoteSearch, EXCHANGE_ERROR } from '../../../rigs/swap'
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

/**
 * How long the shade is looked at for the alert once the push server has
 * sent it, and how long apart. Firebase hands an iPhone's push to APNs,
 * which took up to a minute to show on Jack3's phones.
 */
const NOTIFICATION_WAIT_MS = 120000
const NOTIFICATION_RETRY_MS = 10000
/** How long apart the home screen is looked at for a banner's end. */
const BANNER_RETRY_MS = 1000

/** Opens the phone's notification shade (Android) or Notification Center (iOS) from the home screen. */
async function openNotifications(ctx: EdgeE2eContext): Promise<void> {
  const device = ctx.device('phone')
  // Notification Center comes down from the top left on an iPhone; the
  // shade from anywhere along an Android phone's top edge:
  await device.swipe({
    start: ctx.platform('phone') === 'ios' ? '10%, 0%' : '50%, 0%',
    end: ctx.platform('phone') === 'ios' ? '10%, 70%' : '50%, 70%'
  })
  // A read of the screen while it still slides down can find it closed:
  await device.waitForAnimationToEnd({})
}

/**
 * Opens the shade until it shows `text`, for NOTIFICATION_WAIT_MS: each look
 * is a read of the screen's elements, which changes nothing on it, and a
 * shade without the text is put away before the next look. The shade is
 * left open, for the checkpoint after it, which fails with its screenshot
 * when the text never showed.
 *
 * A look can find the text on the banner the phone shows when the push
 * lands, which a swipe that starts on it does not get past, and which is
 * gone a few seconds later. So once the text shows, the shade is put away
 * until the home screen no longer shows it, when the banner has joined the
 * list, and is then opened and read again.
 */
async function openNotificationsShowing(
  ctx: EdgeE2eContext,
  text: string
): Promise<void> {
  const pattern = new RegExp(`^(?:${text})$`, 's')
  const deadline = Date.now() + NOTIFICATION_WAIT_MS
  const isShown = async (): Promise<boolean> =>
    hierarchyTexts(await ctx.device('phone').hierarchy()).some(shown =>
      pattern.test(shown)
    )
  const pause = async (ms: number): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }

  while (Date.now() < deadline) {
    await openNotifications(ctx)
    const found = await isShown()
    await closeNotifications(ctx)
    if (found) {
      while (Date.now() < deadline && (await isShown())) {
        await pause(BANNER_RETRY_MS)
      }
      if (Date.now() >= deadline) break
      await openNotifications(ctx)
      if (await isShown()) return
      await closeNotifications(ctx)
    }
    await pause(
      Math.max(0, Math.min(NOTIFICATION_RETRY_MS, deadline - Date.now()))
    )
  }
  await openNotifications(ctx)
  ctx.log(`no "${text}" in the shade after ${NOTIFICATION_WAIT_MS / 1000} s`)
}

/**
 * Puts the notifications away and leaves the phone on its home screen. On
 * an iPhone, Notification Center is the Cover Sheet: while it is down the
 * phone counts as locked, and the next run's stack link fails with "the
 * device is locked", so a swipe up from the bottom edge puts it away first.
 */
async function closeNotifications(ctx: EdgeE2eContext): Promise<void> {
  const device = ctx.device('phone')
  if (ctx.platform('phone') === 'ios') {
    await device.swipe({ start: '50%, 99%', end: '50%, 20%' })
  }
  await device.pressKey({ key: 'Home' })
}

/**
 * Runs a scenario's cleanup steps in order, each one whether or not an
 * earlier one failed, and logs each failure. After a body that threw, the
 * body's error says what the run found, so it is the one that ends the
 * run; after a body that passed, the first failure is thrown.
 */
async function cleanUp(
  ctx: EdgeE2eContext,
  bodyPassed: boolean,
  steps: Array<() => Promise<void>>
): Promise<void> {
  let failure: { error: unknown } | undefined
  for (const step of steps) {
    try {
      await step()
    } catch (error: unknown) {
      ctx.log(
        `cleanup failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
      failure ??= { error }
    }
  }
  if (bodyPassed && failure != null) throw failure.error
}

/**
 * From the welcome screen, opens the password sign-in scene's Help and
 * scrolls to the end of the modal, its footer: the version, the build and,
 * when the app runs on a saved stack, "Test stack: <name>" as its last
 * line. It scrolls until `line` shows, then once more, so a footer line
 * below `line` is on screen too.
 */
async function openHelpFooter(
  ctx: EdgeE2eContext,
  line: string
): Promise<void> {
  const device = ctx.device('phone')
  await openPasswordSignIn(ctx, 'phone')
  await tapFirm(device, { text: 'Help' })
  await device.scrollUntilVisible({
    element: { text: line },
    direction: 'DOWN',
    timeout: 30000
  })
  await device.scroll({ direction: 'DOWN' })
}

/**
 * Opens the stack link again. When another app also takes edge:// links,
 * Android asks again, titled with the app chosen last, the runner's Edge,
 * and offers "Just once" for it. With no other handler (the runner
 * uninstalls the other Edge app) it opens the link directly, so the tap is
 * optional.
 */
async function reopenStackLink(
  ctx: EdgeE2eContext,
  name: string
): Promise<void> {
  const device = ctx.device('phone')
  await device.openLink({ link: stackLinkOf(name) })
  await device.tapOn({
    text: 'Just once',
    optional: true,
    platform: 'android',
    timeout: 5000
  })
}

/** Switches the account's currency through Settings, back to the wallet list. */
async function chooseCurrency(
  ctx: EdgeE2eContext,
  code: string,
  name: string
): Promise<void> {
  const device = ctx.device('phone')
  await openSideMenu(ctx, 'phone')
  await openSettings(ctx, 'phone', 'Default Currency')
  await tapFirm(device, { text: 'Choose a fiat currency' })
  // Typing the code and tapping the row's name keeps the tap off the
  // search field's own text. Choosing a row returns to Settings:
  await device.inputText({ text: code })
  await tapFirm(device, { text: name })
  await device.waitForAnimationToEnd({})
  await goBack(ctx, 'phone')
  await openAssets(ctx, 'phone')
}

/**
 * Opens Markets from the side menu and waits for its first row, by the price
 * that row shows. 'BTC' is not enough: the wallet list behind the side menu
 * shows it too, so that wait could end before Markets has any row. Call it
 * from the wallet list: Home's own markets card shows the same price.
 *
 * The wait is long for EdgeApp/edge-react-gui#6382: after a currency change
 * the scene can show no rows until its 30 s refresh. Once that is fixed, a
 * checkpoint's usual wait is enough.
 */
async function openMarkets(
  ctx: EdgeE2eContext,
  firstPrice: string
): Promise<void> {
  const device = ctx.device('phone')
  await openSideMenu(ctx, 'phone')
  await tapFirm(device, { text: 'Markets' })
  await device.assertVisible({ text: firstPrice, timeout: 60000 })
}

/**
 * Sends the logs from Settings, as a user does for support, and sees the
 * app say so. Its toast hides 3 s after both uploads finish, sooner than a
 * checkpoint's hierarchy dump of Settings can take on an iPhone, so it is
 * asserted here, right after the tap.
 */
async function sendLogs(ctx: EdgeE2eContext): Promise<void> {
  const device = ctx.device('phone')
  await openSideMenu(ctx, 'phone')
  await openSettings(ctx, 'phone', 'Export Logs', { atFoot: true })
  // The send button names the app (`Send to Edge`, or the develop app's name):
  await tapFirm(device, { text: 'Send to .*' })
  await device.assertVisible({ text: 'Logs have been sent', timeout: 60000 })
}

/**
 * Help's footer names the stack the app runs on, the stack link says so
 * when it saves the stack, and the app refuses the link while an account
 * is signed in.
 *
 * The app on a stack gets its prices from the stack's fixed-rates server,
 * yesterday's from the rates server's stored history, Markets from the
 * coinrank the stack writes into Redis, registers with its push server
 * (which captures each push in every scenario but `pushReal`, whose stack
 * delivers the price alert to the phone), sends its logs to the stack's
 * logs server, and its swap plugins read the stack's info server. No
 * golden: the screens show prices, changes and live notification cards.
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
    'src/components/scenes/SwapProcessingScene.tsx',
    'src/hooks/swap/useSwapRequestOptions.ts',
    'src/components/progress-indicators/CancellableProcessingScene.tsx',
    'src/util/swapErrorDisplay.ts',
    'src/components/modals/HelpModal.tsx',
    'src/actions/DeepLinkingActions.tsx',
    'src/util/DeepLinkParser.ts',
    'e2e/core/logUploads.ts',
    'e2e/core/priceAlert.ts',
    'e2e/core/rateHistory.ts',
    'e2e/core/serverChecks.ts',
    'e2e/core/stackLink.ts',
    'e2e/fixtures/stack/coinrank.json',
    'e2e/fixtures/stack/fixedRates.json',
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
  world: 'fixture',
  fixtures: ['hello'],
  apps: ['edge-ios', 'edge-android'],
  minutes: 10,
  scenarios: {
    async prices(ctx) {
      const { control, hosts } = ctx.stack
      try {
        // The route writes the rates before it restarts the rates server,
        // so they are set inside the `try`: a restart that fails still
        // leaves them for the `finally` to clear:
        await control.setFixedRates(FIXED_RATES)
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
      try {
        await control.setFixedRates(FIXED_RATES)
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
      try {
        await control.setFixedRates(FIXED_RATES)
        await control.setCoinrank(COINRANK)
        const { to: since } = await control.serverLog('caddy', 'end')

        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        await dismissModals(ctx, 'phone')
        await openAssets(ctx, 'phone')
        await openMarkets(ctx, '$20,000')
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
        await openMarkets(ctx, '€18,000')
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
      // A stack reused with --stack keeps earlier runs' devices, which still
      // hold the login; none of them is this launch's:
      const holdsLogin = { loginIds: { $elemMatch: { $eq: loginId } } }
      const earlier = new Set(
        (await control.find('push-devices', holdsLogin)).map(doc => doc._id)
      )
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')

      // The app registers its device, with its token, as it signs in, so a
      // device that never comes, or comes with no token, is the app's
      // failure:
      const device = await pollPushDevice(
        async () => await control.find('push-devices', holdsLogin),
        earlier
      )
      ctx.log(`push device ${device._id} holds the login`)

      const title = 'E2E push'
      await control.notifyPush({
        loginId,
        title,
        body: 'Captured, not delivered'
      })
      // This launch registered its device above, with a token, and the push
      // is the harness's own, so a capture of it for that device that never
      // comes is the stack's fault, and so is anything but one captured push
      // with the token. An earlier run's captures, and this push's for an
      // earlier run's device, do not answer:
      const captures = await poll(
        'capture of the push',
        async () => {
          const docs = await control.find('push-captures', { loginId, title })
          return docs.some(doc => doc.deviceId === device._id)
            ? docs
            : undefined
        },
        {
          waitsOn: 'stack',
          why: () =>
            "the stack's push server, its RabbitMQ or its publish daemon (unit push-publish) captured nothing"
        }
      )
      const mine = captures.filter(doc => doc.deviceId === device._id)
      if (
        mine.length !== 1 ||
        mine[0].outcome !== 'captured' ||
        mine[0].hasToken !== true
      ) {
        throw new HarnessError(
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
      // On a reused stack an earlier run's upload, by the same login, can
      // fall inside the clock slack; none of these is this run's:
      const selector = logUploadSelector(startedAt, loginId)
      const earlier = new Set(
        (await control.find(LOGS_RECORDS, selector)).map(doc => doc._id)
      )

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')
      await sendLogs(ctx)
      await ctx.checkpoint('logs-sent', { on: 'phone' })

      let problem = ''
      const upload = await poll(
        'log upload on the stack',
        async () => {
          // The info upload carries the logged-in user; the activity one
          // does not:
          const picked = pickLogUpload(
            await control.find(LOGS_RECORDS, selector),
            { startedAt, loginId, platform: ctx.platform('phone'), earlier }
          )
          if ('upload' in picked) return picked.upload
          problem = picked.problem
          return undefined
        },
        { why: () => problem }
      )
      ctx.log(`log upload on the stack: ${JSON.stringify(upload)}`)

      // It went to the stack's logs host, not logs1.edge.app:
      requireAsked(
        accessLines((await control.serverLog('caddy', since)).text),
        [['logs', hosts.logs, 'PUT', '/v1/log/']]
      )
    },

    // Only an edge-exchange-plugins with "Take the info and rates server
    // lists as init options" reads the stack's `infoServers` and rates
    // servers; the release this checkout's package.json pins asks
    // production's. So the scenario needs the app built with that change,
    // as e2e/README.md's Compositions section says, and is blocked on a
    // composition that pins exchange-plugins from npm. The block is for now
    // only: no release has the change yet, and once one does, and
    // package.json pins it, the block goes.
    async swapQuote(ctx) {
      const { control, hosts } = ctx.stack
      const device = ctx.device('phone')
      const plugins = ctx.composition['edge-exchange-plugins']
      if (npmPinned(ctx.composition, 'edge-exchange-plugins')) {
        throw new BlockedError(
          `swapQuote needs the app built --with edge-exchange-plugins=<a ref whose plugins read the stack's servers> (e2e/README.md, Compositions), not ${
            plugins ?? "this checkout's npm release"
          }`
        )
      }
      try {
        await control.setFixedRates(FIXED_RATES)
        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        await dismissModals(ctx, 'phone')

        await tapFirm(device, { text: 'Exchange' })
        await tapFirm(device, { text: 'Select Source Wallet' })
        await tapFirm(device, { text: 'My Bitcoin' })
        await tapFirm(device, { text: 'Select Receiving Wallet' })
        await tapFirm(device, { text: 'My Ethereum' })
        // The wallets hold nothing, so the amount is the receiving side's:
        // a quote "to" an amount is not checked against the balance. Each
        // card draws "Tap to edit" on both faces of its amount, so the tap
        // is anchored below the receiving card's wallet. A card takes its
        // amount in dollars while its asset has a rate, as ETH has here:
        await tapFirm(device, {
          text: 'Tap to edit',
          below: { id: 'swapToWalletPill' }
        })
        await device.inputText({ text: '2500' })
        // The scene prices it from the stack's fixed rates (ETH at $2,500):
        await ctx.checkpoint('swap-amount', {
          on: 'phone',
          expect: [{ text: '1(\\.0+)? ETH' }]
        })

        const { to: since } = await control.serverLog('caddy', 'end')
        await tapFirm(device, { text: 'Next' })
        await poll('swap plugin request to the stack’s info server', async () =>
          appAsked(
            accessLines((await control.serverLog('caddy', since)).text),
            hosts.info,
            'GET',
            EXCHANGE_INFO
          )
            ? true
            : undefined
        )
        // The search ends on a quote or on an error card (the wallets are
        // empty, and the stack's exchange info names stale thornodes), and
        // either outcome passes:
        const errorCard = await endQuoteSearch(ctx, 'phone')

        // The rates half is the scene's price above. A plugin's rates lookup
        // (rango's v3, exolix's v2) needs a quote the empty wallets cannot
        // reach, and the log cannot tell it from the app's own v3 call, so
        // the rates requests after Next are only recorded. The log is read
        // once the search has ended, so the record holds all of it:
        const lines = accessLines(
          (await control.serverLog('caddy', since)).text
        )
        const asked = [
          ...appRequests(lines, hosts.info, 'GET', EXCHANGE_INFO),
          ...appRequests(lines, hosts.rates, 'POST', /^\/v[23]\//)
        ]
        ctx.log(
          `after Next the app asked the stack: ${JSON.stringify(
            asked.map(line => `${line.method} ${line.host}${line.uri}`)
          )}`
        )

        // An "Exchange Error" card would fail a checkpoint's error-text
        // invariant, so that outcome's texts are logged, and any other is
        // recorded at a checkpoint:
        if (errorCard != null) {
          ctx.log(
            `the quote ended on an "${EXCHANGE_ERROR}" card: ${JSON.stringify(
              errorCard
            )}`
          )
        } else {
          await ctx.checkpoint('swap-quoted', { on: 'phone' })
        }
      } finally {
        await control.setFixedRates(null)
      }
    },

    // Help's footer names the stack ("Test stack: <name>") only when the app
    // runs on a saved stack, and the stack link (`stackLinkOf`) brings up a
    // notice that it saved the stack, or, with an account signed in, that it
    // refused it: `saveE2eStackFromLink` refuses the link while an account
    // is logged in or a login is saved. It ends with the app cleared and no
    // stack saved.
    async helpStack(ctx) {
      const device = ctx.device('phone')
      const { name } = ctx.stack
      const stackLine = `Test stack: ${name}`

      // The run's own launch is on the stack, so Help names it:
      await launchCleared(ctx, 'phone')
      await openHelpFooter(ctx, stackLine)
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
      await reopenStackLink(ctx, name)
      await ctx.checkpoint('stack-notice', {
        on: 'phone',
        expect: [{ text: `Test stack set: ${name}` }]
      })
      await tapFirm(device, { text: 'OK' })

      // Signed in, with the login saved, an e2e build refuses the link, so
      // a stack is never switched under an account:
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')
      await reopenStackLink(ctx, name)
      await ctx.checkpoint('stack-refused', {
        on: 'phone',
        expect: [{ text: 'Test stack not set.*' }]
      })
      // The refusal comes in the notice's own modal:
      await tapFirm(device, { text: 'OK' })

      // Cleared, and launched with no link, the app is on no stack:
      await launchOffStack(ctx, 'phone')
      await openHelpFooter(ctx, 'Build .*')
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
      // A stack reused with --stack keeps earlier runs' devices, whose
      // tokens are stale, and their price alerts; none of them is this
      // launch's:
      const holdsLogin = { loginIds: { $elemMatch: { $eq: loginId } } }
      const earlier = new Set(
        (await control.find('push-devices', holdsLogin)).map(doc => doc._id)
      )
      let passed = false
      try {
        await control.setFixedRates(FIXED_RATES)
        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        // The push needs the permission: Enable on the login's sheet, then
        // Allow on the phone's prompt (nothing else in the app asks for it):
        await dismissModals(ctx, 'phone', { notifications: 'enable' })

        // Logging in registers the device, with its Firebase token, and
        // turns on a price alert for each wallet asset (the app's default):
        const device = await pollPushDevice(
          async () => await control.find('push-devices', holdsLogin),
          earlier
        )
        const alert = await poll('Bitcoin price alert', async () => {
          const docs = await control.find('push-events', {
            deviceId: device._id,
            state: 'waiting',
            'trigger.type': 'price-change',
            'trigger.pluginId': 'bitcoin'
          })
          return docs[0]
        })
        const trigger = alert.trigger as { hourlyChange?: number }
        ctx.log(
          `price alert ${alert._id} on device ${device._id}: ${JSON.stringify(
            alert.trigger
          )}`
        )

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
        rows = rateHistoryDocs(priceAlertHistory(Date.now(), 'bitcoin', price))
        await control.putDocs(RATES_DATA, rows)
        // In the foreground the push is only an in-app flash, which neither
        // phone posts as a notification, so Edge goes to the background first:
        await ctx.device('phone').pressKey({ key: 'Home' })
        const moved = priceAlertRate(price, trigger.hourlyChange)
        await control.setFixedRates({
          ...FIXED_RATES,
          overrides: [
            { rate: moved, pluginId: 'bitcoin', tokenId: null },
            ...FIXED_RATES.overrides
          ]
        })
        ctx.log(`Bitcoin moved from ${price} to ${moved} USD`)

        // The publish daemon took the message for this device. It logs that
        // before it calls Firebase, so the outcome is judged below, once the
        // phone has had the push:
        const readLog = async (unit: PushUnit): Promise<string> =>
          (
            await control.serverLog(
              unit,
              unit === 'push-publish' ? publishFrom : changeFrom
            )
          ).text
        await waitForSend(device._id, readLog, line => {
          ctx.log(line)
        })
        // The price-change daemon's decision that set it off:
        const change = await readLog('push-price-change')
        if (!change.includes('Sending price change')) {
          throw new Error(
            `The price-change daemon logged no "Sending price change":\n${change}`
          )
        }
        ctx.log(`push-price-change log:\n${change}`)

        // The notification on the phone, then the publish log again, now
        // that the send has settled: a delivering stack never captures, and
        // Firebase refused nothing for the device. On a failed shade check
        // the log says why the push never came:
        await openNotificationsShowing(ctx, BITCOIN_UP)
        await checkDelivered(
          async () => {
            await ctx.checkpoint('push-real-shade', {
              on: 'phone',
              systemScreen: true,
              expect: [{ text: BITCOIN_UP }]
            })
          },
          async () => {
            const text = await readLog('push-publish')
            ctx.log(`push-publish log:\n${text}`)
            return text
          },
          device._id
        )
        passed = true
      } finally {
        await cleanUp(ctx, passed, [
          async () => {
            await closeNotifications(ctx)
          },
          async () => {
            if (rows.length > 0) {
              await control.removeDocs(
                RATES_DATA,
                rows.map(row => row._id)
              )
            }
          },
          async () => {
            await control.setFixedRates(null)
          }
        ])
      }
    }
  }
})
