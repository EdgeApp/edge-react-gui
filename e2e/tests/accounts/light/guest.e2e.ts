import type { Expectation } from '../../../core/context'
import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import {
  PIN_TITLE,
  typeNewPin,
  USERNAME_TITLE
} from '../../../rigs/credentials'
import { cliLogout } from '../../../rigs/edgeCli'
import {
  BACK_UP,
  BACKUP_CARD,
  BACKUP_CARD_TEXT,
  BEFORE_ACTION_TEXT,
  dropAction,
  FULL_ACCOUNT_TITLE,
  LEARN_MORE,
  readGuestName,
  STAY_GUEST,
  stayGuest
} from '../../../rigs/guest'
import { launchCleared, WELCOME_TEXT } from '../../../rigs/launch'
import { backInLogin } from '../../../rigs/libraryBack'
import { signInChecked } from '../../../rigs/login'
import { dismissModals, dismissSurvey } from '../../../rigs/modals'
import { goBack } from '../../../rigs/navigation'
import { exitPin, typePin } from '../../../rigs/savedAccounts'
import { SETTINGS_LOCKED } from '../../../rigs/securitySettings'
import {
  logout,
  openAccountList,
  openSettings,
  openSideMenu,
  SETTINGS_SCROLL_MS
} from '../../../rigs/sideMenu'
import { landOnHome } from '../../../rigs/signUp'
import { escapePattern, tapFirm } from '../../../rigs/tap'
import { TWO_FACTOR_ROW } from '../../../rigs/twoFactor'

/** The first two slides after the welcome screen, by a line of each. */
const SLIDE_ONE = 'Say goodbye to writing down insecure backups on paper'
const SLIDE_TWO = 'Edge has zero access to user funds'

/** The rows of Settings that only an account with a password has. */
const FULL_ACCOUNT_ROWS = [
  SETTINGS_LOCKED,
  'Change Password',
  'Change PIN',
  'Change Username',
  TWO_FACTOR_ROW,
  'Set Up Password Recovery',
  'Spending Limits',
  'Duress Mode',
  'Delete Account'
]

/** The row between these two of Settings is a full account's too. */
const ABOVE_PIN_LOGIN = 'Default Currency'
const PIN_LOGIN = 'PIN Re-login'
const BELOW_PIN_LOGIN = 'Contacts Access'

/** A tab of the bar at the foot of Home, by its whole label. */
const ASSETS_TAB = '^Assets$'

const absent = (text: string): Expectation => ({ text, absent: true })

export default defineHarness({
  id: 'accounts/light/guest',
  title:
    'A first launch makes a guest account, which is named as one, is asked to back up, and has no settings or actions that need a full account',
  kind: 'e2e',
  covers: [
    'src/components/scenes/GettingStartedScene.tsx',
    'src/components/scenes/LoginScene.tsx',
    'src/components/scenes/SettingsScene.tsx',
    'src/components/scenes/WcConnectionsScene.tsx',
    'src/components/scenes/UpgradeUsernameScreen.tsx',
    'src/components/modals/BackupModal.tsx',
    'src/actions/BackupModalActions.tsx',
    'src/components/themed/SideMenu.tsx',
    'src/components/notification/NotificationView.tsx',
    'src/components/services/NotificationService.ts',
    'e2e/rigs/guest.ts',
    'e2e/rigs/login.ts'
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
  world: 'fresh',
  apps: ['edge-ios', 'edge-android'],
  cli: true,
  minutes: 12,
  scenarios: {
    async nameAndLimits(ctx) {
      const device = ctx.device('phone')
      const full = await ctx.freshAccount()
      const guest = ctx.newCredentials()
      await cliLogout(ctx)

      // A phone with no saved account, from the welcome screen:
      await launchCleared(ctx, 'phone')
      await tapFirm(device, { text: '^Get Started$' })
      await ctx.checkpoint('slide-one', {
        on: 'phone',
        expect: [{ text: SLIDE_ONE }, absent(WELCOME_TEXT)]
      })
      await tapFirm(device, { text: '^Next$' })
      await ctx.checkpoint('slide-two', {
        on: 'phone',
        expect: [{ text: SLIDE_TWO }]
      })
      await tapFirm(device, { text: '^Skip$' })
      await ctx.checkpoint('no-username-asked', {
        on: 'phone',
        expect: [{ text: PIN_TITLE }, absent(USERNAME_TITLE)]
      })
      await typeNewPin(ctx, guest.pin, 'Next', 'phone')
      await landOnHome(ctx, 'phone')

      // The card, and the modal it opens:
      await ctx.checkpoint('backup-card', {
        on: 'phone',
        expect: [{ id: BACKUP_CARD }, { text: BACKUP_CARD_TEXT }]
      })
      await tapFirm(device, { id: BACKUP_CARD })
      await ctx.checkpoint('backup-modal', {
        on: 'phone',
        expect: [
          { text: FULL_ACCOUNT_TITLE },
          { text: BACK_UP },
          { text: LEARN_MORE },
          { text: STAY_GUEST }
        ]
      })
      // Home has tabs, which must not float over the backup's scene:
      await tapFirm(device, {
        text: BACK_UP,
        below: { text: FULL_ACCOUNT_TITLE }
      })
      await ctx.checkpoint('backup-without-tabs', {
        on: 'phone',
        expect: [{ text: USERNAME_TITLE }, absent(ASSETS_TAB)]
      })
      await backInLogin(ctx, USERNAME_TITLE, 'phone')
      await ctx.checkpoint('back-on-home', {
        on: 'phone',
        expect: [
          { text: 'Buy Crypto' },
          { text: ASSETS_TAB },
          absent(USERNAME_TITLE)
        ]
      })

      // Its name in Settings. The side menu shows a guest's name only once
      // another account is saved, so it is compared at the end:
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')
      const name = await readGuestName(ctx, 'phone')
      const named = escapePattern(name)
      await ctx.checkpoint('settings-account', {
        on: 'phone',
        expect: [
          { text: `Account: ${named}` },
          { text: BACK_UP },
          ...FULL_ACCOUNT_ROWS.map(absent)
        ]
      })

      // Its row asks the same, and the user may stay a guest:
      await tapFirm(device, { text: BACK_UP })
      await device.assertVisible({
        text: FULL_ACCOUNT_TITLE,
        timeout: ELEMENT_TIMEOUT_MS
      })
      await stayGuest(ctx, 'phone')
      await ctx.checkpoint('still-a-guest', {
        on: 'phone',
        expect: [{ text: `Account: ${named}` }, absent(USERNAME_TITLE)]
      })
      await device.scrollUntilVisible({
        element: { text: BELOW_PIN_LOGIN },
        direction: 'DOWN',
        timeout: SETTINGS_SCROLL_MS
      })
      await ctx.checkpoint('settings-options', {
        on: 'phone',
        expect: [
          { text: ABOVE_PIN_LOGIN },
          { text: BELOW_PIN_LOGIN },
          absent(PIN_LOGIN)
        ]
      })
      await goBack(ctx, 'phone')

      // An action for full accounts only:
      await openSideMenu(ctx, 'phone')
      await tapFirm(device, { text: '^WalletConnect$' })
      await tapFirm(device, { text: '^New Connection$' })
      await ctx.checkpoint('no-connection-for-guests', {
        on: 'phone',
        expect: [
          { text: FULL_ACCOUNT_TITLE },
          { text: BEFORE_ACTION_TEXT },
          absent('Scan QR Code')
        ]
      })
      await dropAction(ctx, 'phone')
      await goBack(ctx, 'phone')

      // The card, put away above, is back with the next login:
      await logout(ctx, 'phone')
      await typePin(ctx, guest.pin, 'phone')
      await dismissSurvey(ctx, 'phone')
      await ctx.checkpoint('card-after-login', {
        on: 'phone',
        expect: [{ id: BACKUP_CARD }]
      })

      // Another account does not push the guest off the phone:
      await logout(ctx, 'phone')
      await exitPin(ctx, 'phone')
      await signInChecked(ctx, full, 'phone')
      // Its first login may offer it a web3 handle, over the menu button:
      await dismissModals(ctx, 'phone')
      await ctx.checkpoint('full-account', {
        on: 'phone',
        expect: [{ text: ASSETS_TAB }, { id: 'sideMenuButton' }]
      })
      await openAccountList(ctx, 'phone')
      const listed = await readGuestName(ctx, 'phone')
      if (listed !== name) {
        throw new CheckpointFailure(
          `The saved account "${listed}" was called "${name}" in Settings`
        )
      }
      await ctx.checkpoint('guest-stays-saved', {
        on: 'phone',
        expect: [{ text: full.username }, { text: named }]
      })
    }
  }
})
