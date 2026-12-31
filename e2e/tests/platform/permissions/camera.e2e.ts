import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { cleanUp } from '../../../rigs/cleanUp'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { appName, launchCameraUnasked } from '../../../rigs/permissions'
import { openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'

/**
 * The deny button of the phone's own camera prompt: "Don’t Allow" on an
 * iPhone, "Don’t allow" on Android, with a typographic apostrophe.
 */
const DENY_TEXT = '^Don.t [Aa]llow$'

/** The denied modal's button, which opens the phone's settings. */
const OPEN_SETTINGS_TEXT = 'Open Settings'

/**
 * Denying the camera, then the way back from it: the app says why it cannot
 * scan, and its button opens the app's own page in the phone's settings. One
 * denial answers `denied` on Android and `blocked` on an iPhone, and the app
 * shows the same modal for both. The camera stays denied until the next
 * scenario's `clearState`, which resets it.
 */
export default defineHarness({
  id: 'platform/permissions/camera',
  title:
    'Denying the camera shows why the scanner needs it, with a button to the phone’s settings',
  kind: 'e2e',
  covers: [
    'src/actions/ScanActions.tsx',
    'src/components/modals/CameraPermissionDeniedModal.tsx',
    'src/components/services/PermissionsManager.tsx',
    'src/components/themed/SideMenu.tsx',
    'e2e/core/appName.ts',
    'e2e/rigs/cleanUp.ts',
    'e2e/rigs/permissions.ts'
  ],
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: { class: 'android-phone' }, simulator: 'never' }
      ]
    }
  },
  stack: 'isolated',
  world: 'fixture',
  fixtures: ['hello'],
  apps: ['edge-ios', 'edge-android'],
  minutes: 4,
  scenarios: {
    async deniedThenSettings(ctx) {
      const device = ctx.device('phone')
      let passed = false
      try {
        await launchCameraUnasked(ctx, 'phone')
        await signInWithPassword(ctx, ctx.account('user'), 'phone')
        await dismissModals(ctx, 'phone')
        await openSideMenu(ctx, 'phone')
        await tapFirm(device, { text: 'Scan QR' })
        await ctx.checkpoint('camera-asked', {
          on: 'phone',
          systemScreen: true,
          expect: [{ text: DENY_TEXT }]
        })

        await device.tapOn({ text: DENY_TEXT, timeout: ELEMENT_TIMEOUT_MS })
        // The prompt can still be closing, and a checkpoint reads which app
        // is in front before it waits for anything:
        await device.assertVisible({
          text: OPEN_SETTINGS_TEXT,
          timeout: ELEMENT_TIMEOUT_MS
        })
        await ctx.checkpoint('camera-denied', {
          on: 'phone',
          expect: [
            {
              text: 'To scan a QR Code, please enable Camera access in Settings'
            },
            { text: OPEN_SETTINGS_TEXT },
            // The scanner's own title:
            { text: '^Scan QR Code$', absent: true }
          ]
        })

        await tapFirm(device, { text: OPEN_SETTINGS_TEXT })
        // A system screen's checkpoint does not check which app is in front.
        // Every Android app's page is titled "App info", and the iPhone's
        // main Settings list has a Camera row too, so the app's own name is
        // what tells its page from another:
        await ctx.checkpoint('system-settings', {
          on: 'phone',
          systemScreen: true,
          expect: [
            { text: `^${appName(ctx, 'phone')}$` },
            {
              text: ctx.platform('phone') === 'ios' ? '^Camera$' : '^App info$'
            }
          ]
        })
        passed = true
      } finally {
        await cleanUp(ctx, passed, [
          // The next scenario finds the home screen, not the settings:
          async () => {
            await device.pressKey({ key: 'Home' })
          }
        ])
      }
    }
  }
})
