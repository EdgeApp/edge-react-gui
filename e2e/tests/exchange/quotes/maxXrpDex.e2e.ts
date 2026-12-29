import type { EdgeE2eContext } from '../../../core/context'
import {
  ELEMENT_TIMEOUT_MS,
  type ElementSelector,
  hierarchyTexts,
  isCommandFailure,
  requireInFront
} from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import {
  createSelected,
  openCreateList,
  selectAssets
} from '../../../rigs/createWallet'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import {
  endQuoteSearch,
  EXCHANGE_ERROR,
  QUOTE_SEARCH_TITLE
} from '../../../rigs/swap'
import { tapFirm, tapOneOf } from '../../../rigs/tap'
import { walletRowId } from '../../../rigs/walletList'

/** The XRP wallet the scenario makes, as the app names an account's first. */
const XRP_WALLET = 'My XRP'
const XRP_CODE = 'XRP'
/** Its row on the create list, found by a search of its own. */
const XRP_CREATE = {
  search: 'XRP',
  rows: ['create-wallet:ripple-ripple']
}

/** Twice the 8.6 s the slower phone took at most for one wallet, rounded up. */
const CREATE_WAIT_MS = 30000

/**
 * The wallet picker's search field, and the XRP wallet's row in the picker:
 * by the id the picker gives it, else by its name below the search field.
 */
const PICKER_SEARCH = 'walletPickerSearch'
const PICKER_XRP: ElementSelector[] = [
  { id: `walletPickerRow.${XRP_WALLET}.${XRP_CODE}` },
  { text: XRP_WALLET, below: { id: PICKER_SEARCH } }
]

/**
 * Ripple USD's row in the receiving picker. The wallet does not hold the
 * token yet, so it is an "Add Token" row, titled with the token's code and
 * its network (`WalletListCreateRow`), which the currency plugin has named
 * both "XRP" and "XRPL". An iPhone joins a row's texts in one label, so the
 * pattern takes any label that holds the title.
 */
const RLUSD_CODE = 'RLUSD'
const RLUSD_ROW = '.*RLUSD \\(XRPL?\\).*'

/** The token notice an account's first token of a chain raises. */
const TOKEN_TERMS = 'XRP Needed to Send Tokens'
const TERMS_AGREE = '^I understand and agree to the terms$'
const TERMS_CONFIRM = 'Confirm & Finish'

/** What the swap scene and the quote scene show. */
const MAX_BUTTON = '^MAX$'
const QUOTE_SHOWN = 'Tap to Change Provider'
/**
 * The cards the swap scene can show under an empty XRP wallet. The first is
 * there for any XRP wallet under its 1 XRP reserve, and the scene draws it
 * in place of a failed quote's own card (`renderAlert`).
 */
const NO_QUOTE_CARDS = ['Minimum Balance Required', 'Insufficient Funds']

/**
 * Accepts the "XRP Needed to Send Tokens" notice, which the app raises
 * before it adds an account's first token of a chain, and which has no
 * cancel: the agreement, then the "Confirm & Finish" it fades in.
 */
async function acceptTokenTerms(ctx: EdgeE2eContext): Promise<void> {
  const device = ctx.device('phone')
  await device.assertVisible({ text: TOKEN_TERMS, timeout: ELEMENT_TIMEOUT_MS })
  await device.scrollUntilVisible({
    element: { text: TERMS_AGREE },
    direction: 'DOWN'
  })
  // The agreement is a toggle, so it is tapped only while it is off:
  const agreed = hierarchyTexts(await device.hierarchy()).some(text =>
    text.includes(TERMS_CONFIRM)
  )
  if (!agreed) await tapFirm(device, { text: TERMS_AGREE })
  await device.scrollUntilVisible({
    element: { text: TERMS_CONFIRM },
    direction: 'DOWN'
  })
  await tapFirm(device, { text: TERMS_CONFIRM })
  await device.waitForAnimationToEnd({})
}

/** Whether a text shows within the usual wait. A device error is thrown. */
async function shows(ctx: EdgeE2eContext, text: string): Promise<boolean> {
  try {
    await ctx.device('phone').assertVisible({
      text,
      timeout: ELEMENT_TIMEOUT_MS
    })
    return true
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    return false
  }
}

// Ported from maestro/10-assets/C999004-no-crash-max-xrp-dex.yaml (C999004,
// "No crash on Exchange Max XRP with XRP DEX"). That flow signed in to a
// tester account whose "My XRP" wallet held XRP and a Ripple USD trust line,
// tapped MAX and waited for the quote scene's "Tap to Change Provider".
//
// A world's wallets are empty, so this makes the XRP wallet itself and adds
// Ripple USD to it from the receiving picker. With nothing to spend, a max
// quote search ends back on the swap scene instead of on a quote, so the
// scenario proves what the flow's title says, that the app survives the max
// quote search, and records which way the search ended. It stops there:
// nothing on the quote scene is tapped, and no swap is made.
export default defineHarness({
  id: 'exchange/quotes/maxXrpDex',
  title:
    'A max quote from XRP to Ripple USD ends on a quote or a card, and the app does not crash (C999004)',
  kind: 'e2e',
  covers: [
    'src/components/scenes/SwapCreateScene.tsx',
    'src/components/scenes/SwapProcessingScene.tsx',
    'src/components/scenes/SwapConfirmationScene.tsx',
    'src/components/cards/PoweredByCard.tsx',
    'src/components/modals/WalletListModal.tsx',
    'src/components/themed/WalletListCreateRow.tsx',
    'src/actions/TokenTermsActions.tsx',
    'src/hooks/swap/useSwapRequestOptions.ts',
    'src/util/swapErrorDisplay.ts'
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
    async maxQuote(ctx) {
      const device = ctx.device('phone')

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')

      // The world's account has no XRP wallet, so the scenario makes one.
      // The old flow found a funded "My XRP" on the wallet list instead:
      await openCreateList(ctx, 'phone')
      await selectAssets(ctx, [XRP_CREATE], 'phone')
      await createSelected(
        ctx,
        { names: [XRP_WALLET], waitMs: CREATE_WAIT_MS },
        'phone'
      )
      await ctx.checkpoint('xrp-wallet', {
        on: 'phone',
        expect: [
          { id: walletRowId(XRP_WALLET, XRP_CODE) },
          { text: 'Exchange' }
        ]
      })

      // The swap scene, from XRP:
      await tapFirm(device, { text: 'Exchange' })
      await tapFirm(device, { text: 'Select Source Wallet' })
      await tapOneOf(device, PICKER_XRP)

      // To Ripple USD. The receiving picker lists every asset the account
      // could add, so the token is searched for by its code:
      await tapFirm(device, { text: 'Select Receiving Wallet' })
      await tapFirm(device, { id: `${PICKER_SEARCH}.textInput` })
      await device.inputText({ text: RLUSD_CODE })
      await tapFirm(device, { text: RLUSD_ROW })
      await acceptTokenTerms(ctx)

      // Both wallets are chosen, and XRP offers MAX:
      await ctx.checkpoint('pair-chosen', {
        on: 'phone',
        expect: [
          { id: 'swapFromWalletPill' },
          { id: 'swapToWalletPill' },
          { text: MAX_BUTTON }
        ]
      })

      // MAX asks for a quote at once. The search can end before a wait for
      // its "Hang tight" starts, so that title is waited for but not
      // required, and the search's end is:
      await tapFirm(device, { text: MAX_BUTTON })
      const searched = await shows(ctx, QUOTE_SEARCH_TITLE)
      ctx.log(
        searched
          ? 'the quote search showed'
          : 'the quote search was over before it was looked for'
      )
      const errorCard = await endQuoteSearch(ctx, 'phone')

      // An "Exchange Error" card would fail a checkpoint's error-text
      // invariant, so that outcome is logged, with the app still in front:
      if (errorCard != null) {
        await requireInFront(device, ctx.app('phone'), 'the max quote')
        ctx.log(
          `the max quote ended on an "${EXCHANGE_ERROR}" card: ${JSON.stringify(
            errorCard
          )}`
        )
        return
      }

      // A quote, as the old flow waited for. Nothing on it is tapped:
      if (await shows(ctx, QUOTE_SHOWN)) {
        await ctx.checkpoint('max-quoted', {
          on: 'phone',
          expect: [{ text: QUOTE_SHOWN }]
        })
        return
      }

      // No quote: the search went back to the swap scene, as it does for
      // a wallet with nothing to swap. The scene's cards say why:
      const cards = hierarchyTexts(await device.hierarchy()).filter(text =>
        NO_QUOTE_CARDS.some(card => text.includes(card))
      )
      ctx.log(
        `the max quote search ended on the swap scene with no quote; its cards: ${JSON.stringify(
          cards
        )}`
      )
      await ctx.checkpoint('max-no-quote', {
        on: 'phone',
        expect: [{ text: MAX_BUTTON }, { id: 'swapFromWalletPill' }]
      })
    }
  }
})
