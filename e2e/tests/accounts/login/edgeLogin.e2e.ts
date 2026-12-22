import type { ElementSelector } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  cliAccountInfo,
  cliCancelEdgeLogin,
  cliEdgeLoginHeld,
  cliLogout,
  cliRequestEdgeLogin,
  cliSessionCount,
  cliWaitForEdgeLogin
} from '../../../rigs/edgeCli'
import {
  DENY,
  denyEdgeLogin,
  EDGE_LOGIN_WARNING,
  grantEdgeLogin
} from '../../../rigs/edgeLogin'
import { launchCleared } from '../../../rigs/launch'
import { openAppLink } from '../../../rigs/links'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'

/**
 * The wallet list's tab, which only a signed-in phone shows, and the Edge
 * Login scene covers. Its whole label: a phone matches a bare text against
 * part of one.
 */
const ASSETS_TAB: ElementSelector = { text: '^Assets$' }

/** The peer's sessions must number `expected`, or it signed in or out wrongly. */
function expectPeerSessions(
  held: number,
  expected: number,
  when: string
): void {
  if (held !== expected)
    throw new CheckpointFailure(
      `edge-cli holds ${held} sessions ${when}, not ${expected}`
    )
}

export default defineHarness({
  id: 'accounts/login/edgeLogin',
  title: "The phone denies, then grants, the CLI's Edge login",
  kind: 'e2e',
  covers: [
    'src/components/scenes/EdgeLoginScene.tsx',
    'src/actions/DeepLinkingActions.tsx',
    'src/util/DeepLinkParser.ts',
    'src/components/services/DeepLinkingManager.tsx',
    'src/cli/engine/routes/login.ts',
    'src/cli/engine/routes/account.ts',
    'src/cli/commands/edge.ts',
    'e2e/core/appLinks.ts',
    'e2e/rigs/edgeCli.ts',
    'e2e/rigs/edgeLogin.ts',
    'e2e/rigs/links.ts',
    'e2e/rigs/pollUntil.ts'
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
  minutes: 4.4,
  scenarios: {
    async cliLobby(ctx) {
      const account = await ctx.freshAccount()
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await ctx.checkpoint('signed-in', { on: 'phone', expect: [ASSETS_TAB] })

      // The peer becomes a device with no session, so that it staying
      // signed out is a fact about the whole peer, not one request:
      await cliLogout(ctx)
      expectPeerSessions(await cliSessionCount(ctx), 0, 'once signed out')

      const denied = await cliRequestEdgeLogin(ctx)
      await openAppLink(ctx, denied.uri, EDGE_LOGIN_WARNING, 'phone')
      // Not the grant button: it counts down once the end of the warning
      // has been on screen, so what it reads here depends on the phone.
      await ctx.checkpoint('edge-login', {
        on: 'phone',
        expect: [{ text: EDGE_LOGIN_WARNING }, { text: DENY }]
      })

      await denyEdgeLogin(ctx, 'phone')
      await ctx.checkpoint('denied', {
        on: 'phone',
        expect: [ASSETS_TAB, { text: EDGE_LOGIN_WARNING, absent: true }]
      })
      await cliEdgeLoginHeld(ctx, denied.pendingId)
      // Counted before the cancel, which would log out any session the
      // denied request made:
      expectPeerSessions(await cliSessionCount(ctx), 0, 'after the denial')
      await cliCancelEdgeLogin(ctx, denied.pendingId)

      const granted = await cliRequestEdgeLogin(ctx)
      await openAppLink(ctx, granted.uri, EDGE_LOGIN_WARNING, 'phone')
      await grantEdgeLogin(ctx, 'phone')
      await ctx.checkpoint('granted', {
        on: 'phone',
        expect: [ASSETS_TAB, { text: EDGE_LOGIN_WARNING, absent: true }]
      })

      await cliWaitForEdgeLogin(ctx, granted.pendingId, account.username)
      // The engine's record of how the session was made. Not core's
      // `edgeLogin`, which an Edge login of the CLI's app id leaves false:
      const info = await cliAccountInfo(ctx)
      if (info.username !== account.username || info.loginMethod !== 'edge')
        throw new CheckpointFailure(
          `edge-cli's session after the grant is ${
            info.username ?? 'an account with no username'
          }'s by ${info.loginMethod} login, not ${
            account.username
          }'s by Edge login`
        )
    }
  }
})
