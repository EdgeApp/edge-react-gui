import {
  type EdgeDevice,
  ELEMENT_TIMEOUT_MS,
  findInHierarchy,
  hierarchyTexts
} from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { dismissCard } from '../../../rigs/cards'
import { cliLogout } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack } from '../../../rigs/navigation'
import { tapFirm } from '../../../rigs/tap'

/** The Swap tile's footer, which no tile's destination shows. */
const SWAP_FOOTER = 'Crypto to another crypto'

/** How many scrolls Home's longest list of articles may take. */
const MAX_SCROLLS = 8

/**
 * Scrolls Home down until `text` lies clear of the tab bar, which covers the
 * foot of the list: a tap on what it covers presses a tab.
 */
async function scrollClearOfTabs(
  device: EdgeDevice,
  text: string
): Promise<void> {
  for (let i = 0; i < MAX_SCROLLS; ++i) {
    const screen = await device.hierarchy()
    const bounds = findInHierarchy(screen, { text })?.bounds
    const tab = findInHierarchy(screen, { text: 'Home' })?.bounds
    if (bounds != null && tab != null && bounds.y + bounds.height < tab.y)
      return
    await device.scroll({ direction: 'DOWN' })
    await device.waitForAnimationToEnd({})
  }
  throw new CheckpointFailure(`Home shows no "${text}"`)
}

export default defineHarness({
  id: 'navigation/home/shortcuts',
  title: 'Every Home tile',
  kind: 'e2e',
  covers: [
    'src/components/scenes/HomeScene.tsx',
    'src/components/scenes/RampCreateScene.tsx',
    'src/components/scenes/SwapCreateScene.tsx',
    'src/components/scenes/CoinRankingScene.tsx',
    'src/components/scenes/GiftCardMarketScene.tsx',
    'src/components/scenes/Staking/EarnScene.tsx',
    'src/components/cards/HomeTileCard.tsx',
    'src/components/cards/BalanceCard.tsx',
    'src/actions/GiftCardActions.tsx',
    'src/actions/CountryListActions.tsx'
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
  world: 'fresh',
  cli: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 10,
  scenarios: {
    async everyTile(ctx) {
      const device = ctx.device('phone')
      const account = await ctx.freshAccount()
      await cliLogout(ctx)

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await dismissCard(ctx, 'notifIp2Fa', 'phone')

      const goHome = async (): Promise<void> => {
        await tapFirm(device, { text: '^Home$' })
        await device.assertVisible({
          text: SWAP_FOOTER,
          timeout: ELEMENT_TIMEOUT_MS
        })
      }
      const noTile = { text: SWAP_FOOTER, absent: true }
      const source = { text: 'Select Source Wallet' }
      const receiving = { text: 'Select Receiving Wallet' }

      await tapFirm(device, { text: 'View Assets' })
      await ctx.checkpoint('assets', {
        on: 'phone',
        expect: [{ text: 'Search Wallets' }, { text: 'Add Wallet' }, noTile]
      })
      await goHome()

      // The account has no country yet, so Buy asks for one by itself. Germany
      // has no states to choose next:
      await tapFirm(device, { text: 'Buy Crypto' })
      const search = { id: 'Select your region.textInput' }
      await tapFirm(device, search)
      await device.inputText({ text: 'Germany' })
      await tapFirm(device, { text: '^Germany$', below: search })
      await ctx.checkpoint('buy', {
        on: 'phone',
        expect: [{ text: 'Buy Crypto' }, receiving, noTile]
      })
      // Once the country list closes, Android focuses the amount, and the
      // keyboard covers the tabs. The system back closes the keyboard:
      if (ctx.platform('phone') === 'android') await device.back()
      await goHome()

      await tapFirm(device, { text: 'Sell Crypto' })
      await ctx.checkpoint('sell', {
        on: 'phone',
        expect: [
          { text: 'Sell Crypto' },
          source,
          { ...receiving, absent: true },
          noTile
        ]
      })
      await goHome()

      await tapFirm(device, { text: 'Earn Crypto' })
      await ctx.checkpoint('earn', {
        on: 'phone',
        expect: [{ text: 'Discover' }, { text: 'Earning Pools' }, noTile]
      })
      await goBack(ctx, 'phone')

      await tapFirm(device, { text: 'Swap Crypto' })
      await ctx.checkpoint('swap', {
        on: 'phone',
        expect: [source, receiving, noTile]
      })
      await goHome()

      // A build with no gift card key opens Bitrefill instead of the
      // marketplace, and the tile's footer says which:
      const isMarket = hierarchyTexts(await device.hierarchy()).some(text =>
        text.includes('Buy gift cards privately')
      )
      await scrollClearOfTabs(device, 'Spend Crypto')
      await tapFirm(device, { text: 'Spend Crypto' })
      await ctx.checkpoint('spend', {
        on: 'phone',
        expect: [
          { text: isMarket ? 'Gift Card Marketplace' : 'Bitrefill' },
          noTile
        ]
      })
      await goBack(ctx, 'phone')

      await scrollClearOfTabs(device, 'See All')
      await tapFirm(device, { text: '^See All$' })
      // Never a row, since Markets can take a while to show them:
      await ctx.checkpoint('markets', {
        on: 'phone',
        expect: [
          { text: 'Search Assets' },
          { text: '^Rank$' },
          { text: '^Price$' },
          { text: '^See All$', absent: true }
        ]
      })
      await goBack(ctx, 'phone')
      await ctx.checkpoint('home', {
        on: 'phone',
        expect: [{ text: '^See All$' }]
      })
    }
  }
})
