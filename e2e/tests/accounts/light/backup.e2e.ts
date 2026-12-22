import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import {
  pickUsername,
  setPassword,
  typeNewPin
} from '../../../rigs/credentials'
import { cliLogout } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import {
  dismissModals,
  dismissSurvey,
  dismissWeb3Offer
} from '../../../rigs/modals'
import { goBack, openAssets, scrollToEnd } from '../../../rigs/navigation'
import { exitPin, signInAs } from '../../../rigs/savedAccounts'
import {
  closeSideMenu,
  logout,
  openSettings,
  openSideMenu
} from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'

/** How long the login server and the app may take to make the guest account. */
const CREATE_MS = 60000

/** How long the upgrade's review scene may take to show Create after Confirm. */
const REVIEW_MS = 60000

/** How each of the four terms of a backup begins. */
const TERMS = [
  'I understand that my funds are held securely',
  'I understand that if I lose this device',
  'I understand that if I lose my username and password',
  'I understand that I am responsible for safekeeping'
]

export default defineHarness({
  id: 'accounts/light/backup',
  title: 'A guest account and its backup',
  kind: 'e2e',
  covers: [
    'src/components/modals/BackupModal.tsx',
    'src/actions/BackupModalActions.tsx',
    'src/actions/LoginActions.tsx',
    'src/components/scenes/UpgradeUsernameScreen.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'src/components/scenes/LoginScene.tsx',
    'src/components/scenes/CreateWalletSelectCryptoScene.tsx',
    'src/components/themed/TransactionListTop.tsx',
    'src/components/notification/NotificationView.tsx',
    'src/components/services/NotificationService.ts'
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
  minutes: 9,
  scenarios: {
    async upgradeToFull(ctx) {
      const device = ctx.device('phone')
      const first = await ctx.freshAccount()
      const guest = ctx.newCredentials()
      await cliLogout(ctx)

      // A developer option makes every new account a guest one:
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, first, 'phone')
      await dismissModals(ctx, 'phone')
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone', 'Developer Mode', { atFoot: true })
      await device.waitForAnimationToEnd({})
      await scrollToEnd(ctx, 'phone')
      await tapFirm(device, { text: 'Force Light Account Creation' })
      await goBack(ctx, 'phone')
      await logout(ctx, 'phone')

      await exitPin(ctx, 'phone')
      await tapFirm(device, { text: 'Create account' })
      await ctx.checkpoint('guest-creation', {
        on: 'phone',
        expect: [{ text: 'Set PIN' }, { text: 'Choose Username', absent: true }]
      })
      await typeNewPin(ctx, guest.pin, 'Next', 'phone')
      await device.assertVisible({
        text: 'Choose Wallets to Add',
        timeout: CREATE_MS
      })
      await tapFirm(device, { id: 'nextButton' })
      await dismissWeb3Offer(ctx, 'phone')
      await ctx.checkpoint('guest-home', {
        on: 'phone',
        expect: [{ id: 'notifBackup' }]
      })
      await openSideMenu(ctx, 'phone')
      await ctx.checkpoint('guest-account', {
        on: 'phone',
        expect: [{ text: 'Guest Account' }]
      })
      await closeSideMenu(ctx, 'phone')

      // Receive asks for a backup first:
      await openAssets(ctx, 'phone')
      await tapFirm(device, { text: 'My Bitcoin' })
      await tapFirm(device, { text: '^Receive$' })
      await ctx.checkpoint('backup-first', {
        on: 'phone',
        expect: [
          { text: 'Create Full Account' },
          { text: 'Create a username and password to continue.' },
          { text: '^Get Started$' },
          { text: '^Learn More$' }
        ]
      })
      await tapFirm(device, { text: '^Get Started$' })
      await pickUsername(ctx, guest.username, 'phone')
      await setPassword(ctx, guest.password, 'phone')
      for (const term of TERMS) await tapFirm(device, { text: term })
      await tapFirm(device, { text: '^Confirm$' })
      // The review scene slides its button in, which can swallow a tap:
      await device.assertVisible({ text: '^Create$', timeout: REVIEW_MS })
      await device.waitForAnimationToEnd({})
      await tapFirm(device, { text: '^Create$' })
      await device.assertNotVisible({
        text: '^Create$',
        timeout: ELEMENT_TIMEOUT_MS
      })

      await tapFirm(device, { text: '^Receive$' })
      await ctx.checkpoint('receive', {
        on: 'phone',
        expect: [
          { text: 'Create Full Account', absent: true },
          { text: 'Receive to My Bitcoin' },
          { text: 'Your Segwit Address' }
        ]
      })
      await goBack(ctx, 'phone')
      await tapFirm(device, { text: '^Home$' })
      await ctx.checkpoint('reminder-cleared', {
        on: 'phone',
        expect: [{ text: 'Buy Crypto' }, { id: 'notifBackup', absent: true }]
      })

      // The new username and password are the account's:
      await logout(ctx, 'phone')
      await ctx.checkpoint('saved-username', {
        on: 'phone',
        expect: [{ text: 'Exit PIN' }, { text: guest.username }]
      })
      await exitPin(ctx, 'phone')
      await signInAs(ctx, guest, 'phone')
      await dismissSurvey(ctx, 'phone')
      await ctx.checkpoint('password-login', {
        on: 'phone',
        expect: [{ text: '^Assets$' }, { id: 'notifBackup', absent: true }]
      })
    }
  }
})
