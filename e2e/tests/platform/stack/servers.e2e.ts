import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'

/**
 * The stack's own prices for this spec, anchored on USD: $10,000 for every
 * crypto asset but Ethereum's $2,500, and 0.9 euros to the dollar. Every
 * other fiat is 1:1 with USD.
 */
const FIXED_RATES = {
  default: 10000,
  overrides: [
    { rate: 2500, pluginId: 'ethereum', tokenId: null },
    { rate: 0.9, fiatCurrency: 'iso:EUR' }
  ]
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

/** Whether the app (not the harness, which runs in Node) asked `host` for `path`. */
function appAsked(
  lines: AccessLine[],
  hostUrl: string | undefined,
  method: string,
  path: string
): boolean {
  if (hostUrl == null) return false
  const host = new URL(hostUrl).hostname
  return lines.some(
    line =>
      line.host === host &&
      line.method === method &&
      line.uri.split('?')[0] === path &&
      !/node|undici/i.test(line.userAgent)
  )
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

/**
 * The app on a stack gets its prices from the stack's fixed-rates server and
 * registers with its capture-only push server. No golden: the wallet list
 * shows prices and live notification cards.
 */
export default defineHarness({
  id: 'platform/stack/servers',
  title:
    'The app shows the stack’s fixed prices, and a push to its login is captured',
  kind: 'e2e',
  covers: [
    'src/util/e2eStack.ts',
    'src/util/network.ts',
    'src/util/PushClient/PushClient.ts',
    'src/util/corePlugins.ts',
    'src/actions/NotificationActions.ts',
    'src/actions/DeviceReferralActions.ts',
    'src/components/themed/WalletListCurrencyRow.tsx',
    'src/components/scenes/DefaultFiatSettingScene.tsx',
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
  fixtures: ['hello'],
  apps: ['edge-ios', 'edge-android'],
  minutes: 8,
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
        const lines = accessLines(
          (await control.serverLog('caddy', since)).text
        )
        const missing = [
          appAsked(lines, hosts.rates, 'POST', '/v3/rates')
            ? undefined
            : 'POST /v3/rates on the rates host',
          appAsked(lines, hosts.referral, 'POST', '/api/v1/event')
            ? undefined
            : 'POST /api/v1/event on the referral host'
        ].filter(text => text != null)
        if (missing.length > 0) {
          throw new Error(`The app never sent ${missing.join(' or ')}`)
        }
      } finally {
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

      const device = await poll('push device for the login', async () =>
        (
          await control.find('push-devices', holdsLogin)
        ).find(doc => !earlier.has(doc._id))
      )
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
    }
  }
})
