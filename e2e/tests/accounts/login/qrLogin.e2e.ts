import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  cliAccountInfo,
  cliLogout,
  cliRequestEdgeLogin,
  cliSessionCount,
  cliWaitForEdgeLogin
} from '../../../rigs/edgeCli'
import {
  DENY,
  EDGE_LOGIN_WARNING,
  grantEdgeLogin
} from '../../../rigs/edgeLogin'
import { makeLap } from '../../../rigs/lap'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { openScanner, scanPhoto, scanText } from '../../../rigs/scan'

export default defineHarness({
  id: 'accounts/login/qrLogin',
  title:
    'The phone approves an Edge login by a QR code, from a photo and typed',
  kind: 'e2e',
  covers: [
    'src/actions/ScanActions.tsx',
    'src/components/modals/ScanModal.tsx',
    'src/components/modals/ScamWarningModal.tsx',
    'src/components/scenes/EdgeLoginScene.tsx',
    'src/components/themed/SideMenu.tsx',
    'src/actions/DeepLinkingActions.tsx',
    'src/util/DeepLinkParser.ts',
    'e2e/rigs/edgeCli.ts',
    'e2e/rigs/edgeLogin.ts',
    'e2e/rigs/links.ts',
    'e2e/rigs/scan.ts',
    'e2e/runner/photos.ts'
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
  photos: true,
  apps: ['edge-ios', 'edge-android'],
  // In LANE26, not in LANE21 with the asset QR codes: those take about 24
  // iPhone minutes alone, and the two together leave a lane no margin.
  minutes: 6,
  scenarios: {
    async photoAndText(ctx) {
      const lap = makeLap(ctx)
      const account = await ctx.freshAccount()
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      lap('signed in')

      /** One request of the CLI's, which `scan` hands to the phone's scanner. */
      const approve = async (
        checkpoint: string,
        scan: (uri: string) => Promise<void>
      ): Promise<void> => {
        // With no session, the one it then has can only be the approval's:
        await cliLogout(ctx)
        const held = await cliSessionCount(ctx)
        if (held !== 0)
          throw new CheckpointFailure(
            `edge-cli holds ${held} sessions once signed out, not 0`
          )
        const request = await cliRequestEdgeLogin(ctx)
        await scan(request.uri)
        await ctx.checkpoint(checkpoint, {
          on: 'phone',
          expect: [{ text: EDGE_LOGIN_WARNING }, { text: DENY }]
        })
        await grantEdgeLogin(ctx, 'phone')
        await cliWaitForEdgeLogin(ctx, request.pendingId, account.username)
        const info = await cliAccountInfo(ctx)
        if (info.username !== account.username || info.loginMethod !== 'edge')
          throw new CheckpointFailure(
            `edge-cli's session after ${checkpoint} is ${
              info.username ?? 'an account with no username'
            }'s by ${info.loginMethod} login, not ${
              account.username
            }'s by Edge login`
          )
        lap(checkpoint)
      }

      await approve('photo-approval', async uri => {
        const image = await ctx.photoLibrary.add('login', uri, 'phone')
        await openScanner(ctx, 'phone')
        await scanPhoto(ctx, image, 'phone')
      })
      await approve('text-approval', async uri => {
        await openScanner(ctx, 'phone')
        await scanText(ctx, uri, 'phone')
      })
    }
  }
})
