import type { EdgeE2eContext } from '../../../core/context'
import type { CoinrankInput } from '../../../core/control'
import { defineHarness } from '../../../core/e2eSpec'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'

/**
 * The markets the stack answers, in USD, so every number Markets draws is
 * this test's own and none is a live price. Each price is a whole number
 * of dollars: Markets truncates a price. Bitcoin's five percent changes
 * differ, so a column header that changed without its rows shows.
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
      volume24h: 30e9,
      percentChange: {
        hours1: 1.5,
        hours24: 7.5,
        days7: 12.5,
        days30: 22.5,
        year1: 52.5
      }
    }
  ]
}

/** Bitcoin's row price, which only Markets shows: the wallet list has no rates. */
const BTC_PRICE = '$20,000'

/**
 * The percent column's header, in the order a tap on it cycles through,
 * starting from the one Markets opens on, each with Bitcoin's change over
 * that time. The header is matched whole: `1hr` is part of no other label,
 * but `1y` and `7d` could be.
 */
const PERCENT_COLUMNS: Array<{ header: string; change: string }> = [
  { header: '24hr', change: '\\+7\\.5%' },
  { header: '7d', change: '\\+12\\.5%' },
  { header: '30d', change: '\\+22\\.5%' },
  { header: '1y', change: '\\+52\\.5%' },
  { header: '1hr', change: '\\+1\\.5%' }
]

/** The chart's time frames on an asset's scene, in the order the old flow tapped them. */
const CHART_TIME_FRAMES = ['1H', '24H', '30D', '7D', '1Y']

/**
 * Opens Markets from the side menu and waits for its first row, by the price
 * that row shows: `BTC` is on the wallet list behind the drawer too.
 */
async function openMarkets(ctx: EdgeE2eContext): Promise<void> {
  const device = ctx.device('phone')
  await openSideMenu(ctx, 'phone')
  await tapFirm(device, { text: 'Markets' })
  await device.assertVisible({ text: BTC_PRICE, timeout: 60000 })
}

/**
 * Case: C202732.
 *
 * Ported from `maestro/11-markets/C202732-markets.yaml` (TestRail C202732):
 * the Markets list, its two tappable column headers, and one asset's scene.
 */
export default defineHarness({
  id: 'markets/list/scene',
  title:
    'Markets column headers cycle their row values and a ranked row opens asset details',
  kind: 'e2e',
  covers: [
    'src/components/scenes/CoinRankingScene.tsx',
    'src/components/scenes/CoinRankingDetailsScene.tsx',
    'src/components/rows/CoinRankRow.tsx',
    'src/components/charts/SwipeChart.tsx'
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
  world: 'fixture',
  fixtures: ['hello'],
  apps: ['edge-ios', 'edge-android'],
  minutes: 8,
  scenarios: {
    async markets(ctx) {
      const { control } = ctx.stack
      const device = ctx.device('phone')
      try {
        await control.setCoinrank(COINRANK)

        await launchCleared(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        await dismissModals(ctx, 'phone')
        await openAssets(ctx, 'phone')
        await openMarkets(ctx)

        // The list as it opens: market cap, and the change over a day.
        await ctx.checkpoint('list', {
          on: 'phone',
          expect: [
            { id: 'sideMenuButton' },
            { text: 'Search Assets' },
            { text: '^Rank$' },
            { text: '^MCap$' },
            { text: '^24hr$' },
            { text: '^Price$' },
            { text: '^1$' },
            { text: '^Vol 24h$', absent: true }
          ]
        })

        // The asset column's header swaps market cap for volume:
        await tapFirm(device, { text: '^MCap$' })
        await ctx.checkpoint('volume', {
          on: 'phone',
          expect: [
            { text: '^Vol 24h$' },
            { text: '$30 B' },
            { text: '^MCap$', absent: true }
          ]
        })

        // The percent column's header steps through every time frame and
        // comes back round to the first:
        for (let i = 0; i < PERCENT_COLUMNS.length; ++i) {
          const next = PERCENT_COLUMNS[(i + 1) % PERCENT_COLUMNS.length]
          await tapFirm(device, { text: `^${PERCENT_COLUMNS[i].header}$` })
          await device.assertVisible({ text: `^${next.header}$` })
          await device.assertVisible({ text: next.change })
        }

        // And volume goes back to market cap:
        await tapFirm(device, { text: '^Vol 24h$' })
        await ctx.checkpoint('list-again', {
          on: 'phone',
          expect: [
            { text: '^MCap$' },
            { text: '^24hr$' },
            { text: '$400 B' },
            { text: '\\+7\\.5%' }
          ]
        })

        // A row opens its asset:
        await tapFirm(device, { text: '^BTC$' })
        await device.assertVisible({
          text: 'Bitcoin \\(BTC\\)',
          timeout: 30000
        })
        for (const timeFrame of CHART_TIME_FRAMES) {
          await tapFirm(device, { text: `^${timeFrame}$` })
        }
        await device.waitForAnimationToEnd({})
        await ctx.checkpoint('asset', {
          on: 'phone',
          expect: [
            { text: 'Bitcoin \\(BTC\\)' },
            { text: '^1H$' },
            { text: '^24H$' },
            { text: '^7D$' },
            { text: '^30D$' },
            { text: '^1Y$' },
            { text: '^Price$' },
            { text: '^Rank$' }
          ]
        })
      } finally {
        await control.setCoinrank(null)
      }
    }
  }
})
