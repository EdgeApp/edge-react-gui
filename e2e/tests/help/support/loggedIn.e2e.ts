import type { EdgeE2eContext } from '../../../core/context'
import { ELEMENT_TIMEOUT_MS, isCommandFailure } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { tapFirm } from '../../../rigs/tap'
import { waitGone } from '../../../rigs/waitGone'

/** The wallet list's header button, by its whole label. */
const HELP_BUTTON = '^Help$'

/** Help's rows, by their titles (`help_faq` and the strings beside it). */
const KNOWLEDGE_BASE = 'Knowledge Base'
const LIVE_CHAT = 'Live Chat'
const CALL = 'Call for Assistance'
const OFFICIAL_SITE = 'Visit Official Site'

/**
 * Help's title and the official site's line, which name the app as its
 * configuration does ("Edge", or another build's name).
 */
const THANKS = 'Thanks for using .*'
const LEARN_MORE = 'Learn more about .*'

/** The close button of the app's modals (`EdgeModal.tsx`). */
const MODAL_CLOSE = 'modal-close-button'
/** The header's back chevron (`BackButton.tsx`). */
const BACK = 'chevronBack'

/**
 * What the old flow read inside the pages Help opens: a line of the
 * knowledge base, and the Intercom Messenger's composer. Both are drawn by a
 * web view, whose content a phone's hierarchy did not list when it was
 * audited, so neither is required here.
 */
const KNOWLEDGE_BASE_LINE = '.*Troubleshooting for Edge related issues.*'
const CHAT_COMPOSER = 'Message…'

/**
 * How long the Messenger's composer is looked for. The app gives the
 * Messenger 20 s to open (`CHAT_LOAD_TIMEOUT_MS`) and then closes the chat
 * and opens the support site in the phone's browser instead, so a chat
 * still open after this wait is one whose Messenger opened.
 */
const CHAT_WAIT_MS = 25000

/** The support line as a phone's dialer writes it (`config.phoneNumber`). */
const SUPPORT_NUMBER = '.*619\\D{0,2}777\\D?5688.*'

/** Opens Help from the wallet list's header and waits for its rows. */
async function openHelp(ctx: EdgeE2eContext): Promise<void> {
  const device = ctx.device('phone')
  await tapFirm(device, { text: HELP_BUTTON })
  await device.assertVisible({ text: CALL, timeout: ELEMENT_TIMEOUT_MS })
}

/**
 * Looks for a text a web view draws, and logs whether the hierarchy had it.
 * Nothing depends on the answer. A device error is thrown.
 */
async function lookInWebView(
  ctx: EdgeE2eContext,
  text: string,
  timeout: number
): Promise<void> {
  try {
    await ctx.device('phone').assertVisible({ text, timeout })
    ctx.log(`the hierarchy listed the web view's "${text}"`)
  } catch (error: unknown) {
    if (!isCommandFailure(error)) throw error
    ctx.log(
      `the hierarchy did not list the web view's "${text}" within ${
        timeout / 1000
      } s, so it is not checked`
    )
  }
}

/**
 * Case: C999003.
 *
 * Ported from maestro/13-settings/C999003-help-logged-in.yaml (C999003,
 * "Help modal is correct"): signed in, Help opens from the wallet list, shows
 * its four rows, and each row opens. That flow ran on Android only, with a
 * tester account; this signs in to the world's account on both phones.
 *
 * A spec sees the app's own views, so each page Help opens is proved by its
 * header or its modal, and the page's own content is left to the
 * checkpoint's screenshot. The call row leaves the app, so it goes last
 * (the old flow came back for the official site), and only on Android: an
 * iPhone asks whether to call, and Mason answers a physical iPhone's system
 * prompts by itself, which could place the call.
 */
export default defineHarness({
  id: 'help/support/loggedIn',
  title:
    'Signed in, Help shows its rows, and the knowledge base, the live chat, the official site and the dialer open from it',
  kind: 'e2e',
  covers: [
    'src/components/modals/HelpModal.tsx',
    'src/components/modals/IntercomChatModal.tsx',
    'src/components/navigation/HeaderTextButton.tsx',
    'src/components/scenes/WebViewScene.tsx',
    'src/theme/edgeConfig.ts'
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
    async rows(ctx) {
      const device = ctx.device('phone')

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      // The old flow waited for the tester account's FIRO wallet here; the
      // world's account has a Bitcoin wallet:
      await device.assertVisible({
        text: 'My Bitcoin',
        timeout: ELEMENT_TIMEOUT_MS
      })

      // Help, from the wallet list's header, with its title and four rows:
      await openHelp(ctx)
      await ctx.checkpoint('help', {
        on: 'phone',
        expect: [
          { text: THANKS },
          { text: KNOWLEDGE_BASE },
          { text: LIVE_CHAT },
          { text: CALL },
          { text: OFFICIAL_SITE },
          { id: MODAL_CLOSE }
        ]
      })

      // The knowledge base opens in a scene of the app, titled with the
      // row's name, and Help closes:
      await tapFirm(device, { text: KNOWLEDGE_BASE })
      await waitGone(ctx, { text: CALL }, 'phone')
      await lookInWebView(ctx, KNOWLEDGE_BASE_LINE, ELEMENT_TIMEOUT_MS)
      await ctx.checkpoint('knowledge-base', {
        on: 'phone',
        expect: [
          { text: KNOWLEDGE_BASE },
          { id: BACK },
          { text: CALL, absent: true }
        ]
      })
      await goBack(ctx, 'phone')
      await device.assertVisible({
        text: HELP_BUTTON,
        timeout: ELEMENT_TIMEOUT_MS
      })

      // Live chat opens in a modal of the app, titled "Live Chat", in place
      // of Help. Its Messenger is a web view; the wait for its composer is
      // also what outlasts the app's own limit for the Messenger to open:
      await openHelp(ctx)
      await tapFirm(device, { text: LIVE_CHAT })
      await waitGone(ctx, { text: CALL }, 'phone')
      await device.assertVisible({
        id: MODAL_CLOSE,
        timeout: ELEMENT_TIMEOUT_MS
      })
      await lookInWebView(ctx, CHAT_COMPOSER, CHAT_WAIT_MS)
      await ctx.checkpoint('live-chat', {
        on: 'phone',
        expect: [
          { text: LIVE_CHAT },
          { id: MODAL_CLOSE },
          { text: CALL, absent: true }
        ]
      })
      await tapFirm(device, { id: MODAL_CLOSE })
      await waitGone(ctx, { id: MODAL_CLOSE }, 'phone')

      // The official site opens in a scene of the app, titled with the
      // row's second line:
      await openHelp(ctx)
      await tapFirm(device, { text: OFFICIAL_SITE })
      await waitGone(ctx, { text: CALL }, 'phone')
      await ctx.checkpoint('official-site', {
        on: 'phone',
        expect: [
          { text: LEARN_MORE },
          { id: BACK },
          { text: CALL, absent: true }
        ]
      })
      await goBack(ctx, 'phone')
      await device.assertVisible({
        text: HELP_BUTTON,
        timeout: ELEMENT_TIMEOUT_MS
      })

      // The call row hands the support line to the phone's dialer, which
      // leaves the app, so it goes last. Android's dialer only shows the
      // number; an iPhone's prompt could dial it, so the row is not tapped
      // there:
      if (ctx.platform('phone') !== 'android') {
        ctx.log(
          `"${CALL}" is not tapped on an iPhone, whose call prompt Mason could accept`
        )
        return
      }
      await openHelp(ctx)
      await tapFirm(device, { text: CALL })
      // A checkpoint does not wait for the phone's own screen to be in front:
      await device.assertVisible({
        text: SUPPORT_NUMBER,
        timeout: ELEMENT_TIMEOUT_MS
      })
      await ctx.checkpoint('dialer', {
        on: 'phone',
        systemScreen: true,
        expect: [{ text: SUPPORT_NUMBER }]
      })
    }
  }
})
