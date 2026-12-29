import type { EdgeE2eContext } from '../../../core/context'
import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { pollUntil } from '../../../rigs/pollUntil'
import {
  SHARE_BACK_MS,
  SHARE_BACK_PRESSES,
  SHARE_POLL_MS,
  SHARE_SHEET_MS
} from '../../../rigs/recovery'
import { EXIT_PIN, logOutToPin } from '../../../rigs/securitySettings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm, tapOneOf } from '../../../rigs/tap'

/**
 * Six of the seven rows named by the original test, by their visible labels.
 * The seventh, Logout, is the menu's last row and lies below its fold on some
 * phones, so `logOutToPin` scrolls to it at the end.
 */
const MENU_ROWS = [
  'FIO Names',
  'FIO Requests',
  'WalletConnect',
  'Scan QR',
  'Share Edge',
  'Settings'
]

/** The header every scene opened from the menu keeps: the menu and back. */
const SCENE_HEADER = [{ id: 'sideMenuButton' }, { id: 'chevronBack' }]

/**
 * The share sheet's copy action, which proves the sheet is up: "Copy" on
 * Android, "Copy" or "Copy text …" on an iPhone. It is looked for and never
 * tapped: the phone's clipboard is not the scenario's own.
 */
const COPY_TEXT = '^Copy.*'

/**
 * Closes the system share sheet that Share Edge opens, without choosing any
 * of its actions, the way `rigs/recovery.ts` closes the one that saving
 * recovery opens. On an iPhone, by the dimmed area above the sheet, whose
 * label is "dismiss popup", else a `Close` button, for an iOS whose sheet
 * has one. On Android, by Back once the sheet is in front of the app and has
 * settled, up to `SHARE_BACK_PRESSES` times, each waiting `SHARE_BACK_MS`
 * for the app to be in front again: a Back can be lost, or close one layer
 * of the sheet and leave another. Back is never pressed with the app in
 * front, where it would close the menu, nor when the phone cannot tell what
 * is in front.
 */
async function closeShareSheet(
  ctx: EdgeE2eContext,
  role: string
): Promise<void> {
  const device = ctx.device(role)
  if (ctx.platform(role) !== 'android') {
    await tapOneOf(device, [{ text: '^dismiss popup$' }, { text: '^Close$' }])
    return
  }
  const app = ctx.app(role)
  const inFront = async (): Promise<string> =>
    (await device.foregroundApp()) ?? 'no app'
  let foreground = await pollUntil(
    inFront,
    seen => (seen !== app && seen !== 'no app' ? seen : undefined),
    {
      timeoutMs: SHARE_SHEET_MS,
      intervalMs: SHARE_POLL_MS,
      failure: seen =>
        `no share sheet came over the app within ${
          SHARE_SHEET_MS / 1000
        } s of Share Edge: ${seen} is in front`
    }
  )
  for (let round = 0; round < SHARE_BACK_PRESSES; ++round) {
    await device.waitForAnimationToEnd({})
    // A sheet still closing at the last look can have closed by now:
    foreground = await inFront()
    if (foreground === app) return
    if (foreground !== 'no app') await device.back()
    try {
      await pollUntil(inFront, seen => (seen === app ? seen : undefined), {
        timeoutMs: SHARE_BACK_MS,
        intervalMs: SHARE_POLL_MS,
        failure: seen => seen
      })
      return
    } catch (error: unknown) {
      if (!(error instanceof CheckpointFailure)) throw error
      foreground = error.message
    }
  }
  throw new CheckpointFailure(
    `the share sheet did not close on Back within ${
      SHARE_SHEET_MS / 1000
    } s: ${foreground} is in front`
  )
}

/**
 * Case: C202842.
 *
 * Ported from `maestro/12-side-menu/C202842-side-menu-no-crash.yaml`
 * (TestRail C202842): the menu opens the FIO, WalletConnect, scanner
 * and Settings scenes, presents the system share sheet, and signs out.
 *
 * The old flow closed the share sheet with its Copy action. That writes to
 * the clipboard of a phone other people use, so the sheet is closed here
 * without choosing an action, and its checkpoint saves no picture: a share
 * sheet lists the phone owner's suggested contacts and apps.
 */
export default defineHarness({
  id: 'navigation/sideMenu/noCrash',
  title: 'The seven side menu actions open without a crash',
  kind: 'e2e',
  covers: [
    'src/components/themed/SideMenu.tsx',
    'src/components/scenes/Fio/FioAddressListScene.tsx',
    'src/components/scenes/Fio/FioRequestListScene.tsx',
    'src/components/scenes/WcConnectionsScene.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'src/actions/ScanActions.tsx',
    'e2e/rigs/pollUntil.ts',
    'e2e/rigs/recovery.ts',
    'e2e/rigs/securitySettings.ts'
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
    async everyItemOpens(ctx) {
      const device = ctx.device('phone')

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, ctx.account('user'), 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')

      // The menu lists the rows the old flow named, all but its last:
      await openSideMenu(ctx, 'phone')
      await ctx.checkpoint('menu-open', {
        on: 'phone',
        expect: MENU_ROWS.map(text => ({ text }))
      })

      // FIO Names. The menu is already open for this first row:
      await tapFirm(device, { text: 'FIO Names' })
      await device.waitForAnimationToEnd({})
      await ctx.checkpoint('fio-names', {
        on: 'phone',
        expect: [{ text: 'FIO Crypto Handles' }, ...SCENE_HEADER]
      })
      await goBack(ctx, 'phone')

      // FIO Requests:
      await openSideMenu(ctx, 'phone')
      await tapFirm(device, { text: 'FIO Requests' })
      await device.waitForAnimationToEnd({})
      await ctx.checkpoint('fio-requests', {
        on: 'phone',
        expect: [{ text: 'Pending Requests' }, ...SCENE_HEADER]
      })
      await goBack(ctx, 'phone')

      // WalletConnect. The menu's row and the scene's title read the same,
      // so the header, which the open menu covers, is what proves the scene:
      await openSideMenu(ctx, 'phone')
      await tapFirm(device, { text: 'WalletConnect' })
      await device.waitForAnimationToEnd({})
      await ctx.checkpoint('wallet-connect', {
        on: 'phone',
        expect: [
          { text: 'WalletConnect' },
          { text: 'Close drawer', absent: true },
          ...SCENE_HEADER
        ]
      })
      await goBack(ctx, 'phone')

      // Scan QR, a modal over the wallet list. The phone asks nothing first:
      // `launchCleared` grants the camera on Android, and has Mason accept an
      // iPhone's prompt by itself (`rigs/permissions.ts`):
      await openSideMenu(ctx, 'phone')
      await tapFirm(device, { text: 'Scan QR' })
      await device.assertVisible({
        text: 'Scan QR Code',
        timeout: ELEMENT_TIMEOUT_MS
      })
      await ctx.checkpoint('scan-qr', {
        on: 'phone',
        expect: [{ text: 'Scan QR Code' }]
      })
      await tapFirm(device, { id: 'xCloseButton' })
      await device.waitForAnimationToEnd({})

      // Share Edge opens the phone's own share sheet, with the app behind
      // it. The sheet lists the phone owner's contacts and apps, so its
      // checkpoint saves no picture, and it is closed without choosing an
      // action; the menu stays open underneath:
      await openSideMenu(ctx, 'phone')
      await tapFirm(device, { text: 'Share Edge' })
      await ctx.checkpoint('share-sheet', {
        on: 'phone',
        systemScreen: true,
        screenshot: false,
        expect: [{ text: COPY_TEXT }]
      })
      await closeShareSheet(ctx, 'phone')
      await device.assertVisible({
        text: 'Close drawer',
        timeout: ELEMENT_TIMEOUT_MS
      })

      // Settings, from the menu the share sheet left open:
      await openSettings(ctx, 'phone')
      await ctx.checkpoint('settings', {
        on: 'phone',
        expect: [
          { text: 'Settings' },
          { text: 'Close drawer', absent: true },
          ...SCENE_HEADER
        ]
      })
      await goBack(ctx, 'phone')

      // Logout, last: it ends the session this scenario signed in. The
      // account is remembered, so the app lands on its PIN pad:
      const { username } = ctx.account('user')
      await logOutToPin(ctx, username, 'phone')
      await ctx.checkpoint('logged-out', {
        on: 'phone',
        expect: [
          { text: EXIT_PIN },
          { text: username },
          { id: 'sideMenuButton', absent: true }
        ]
      })
    }
  }
})
