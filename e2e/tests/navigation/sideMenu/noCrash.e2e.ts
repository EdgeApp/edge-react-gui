import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { EXIT_PIN, logOutToPin } from '../../../rigs/securitySettings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'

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
 * The share sheet's copy action: "Copy" on Android, "Copy" or "Copy text …"
 * on an iPhone.
 */
const COPY_TEXT = '^Copy.*'

/**
 * Ported from `maestro/12-side-menu/C202842-side-menu-no-crash.yaml`
 * (TestRail C202842): the menu opens the FIO, WalletConnect, scanner
 * and Settings scenes, presents the system share sheet, and signs out.
 */
export default defineHarness({
  id: 'navigation/sideMenu/noCrash',
  title: 'The seven side menu actions in C202842 open without a crash',
  kind: 'e2e',
  covers: [
    'src/components/themed/SideMenu.tsx',
    'src/components/scenes/Fio/FioAddressListScene.tsx',
    'src/components/scenes/Fio/FioRequestListScene.tsx',
    'src/components/scenes/WcConnectionsScene.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'src/actions/ScanActions.tsx',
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
      // it. Copy closes the sheet; the menu stays open underneath:
      await openSideMenu(ctx, 'phone')
      await tapFirm(device, { text: 'Share Edge' })
      await ctx.checkpoint('share-sheet', {
        on: 'phone',
        systemScreen: true,
        expect: [{ text: COPY_TEXT }]
      })
      await device.tapOn({ text: COPY_TEXT, timeout: ELEMENT_TIMEOUT_MS })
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
