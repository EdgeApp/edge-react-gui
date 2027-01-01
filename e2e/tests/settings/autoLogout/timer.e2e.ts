import { ELEMENT_TIMEOUT_MS, hierarchyTexts } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure, HarnessError } from '../../../core/result'
import { stayAway } from '../../../rigs/background'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals, dismissSurvey } from '../../../rigs/modals'
import { readUntil } from '../../../rigs/readUntil'
import { requireNoBiometrics, typePin } from '../../../rigs/savedAccounts'
import { EXIT_PIN } from '../../../rigs/securitySettings'
import {
  AUTO_LOGOUT_ROW,
  chooseLogoutUnit,
  readValue
} from '../../../rigs/settings'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { whole } from '../../../rigs/tap'

/** What one hour, the default, becomes when only its unit is changed. */
const ONE_MINUTE = '1 Minute(s)'
const LIMIT_MS = 60000

/**
 * One stay that ends well before the limit and one well after it: the phone's
 * own way to the home screen and back takes some seconds of each.
 */
const SHORT_MS = 25000
const LONG_MS = 75000

const PIN_LOGIN = { text: EXIT_PIN }
/**
 * How long after the short stay a logout is looked for. The app signs out before
 * it shows the PIN login, so one look just after the return could miss it.
 */
const EARLY_LOGOUT_MS = 10000

/**
 * The account's auto-logout. The app looks at the time only as it comes back to
 * the front, so each wait is one stay on the phone's home screen, and the short
 * one is what shows that leaving the app is not what logs out.
 */
export default defineHarness({
  id: 'settings/autoLogout/timer',
  title:
    'An app that was away for longer than the auto-logout time asks for the PIN, and one that was away for less does not',
  kind: 'e2e',
  covers: [
    'src/components/services/AutoLogout.ts',
    'src/components/modals/AutoLogoutModal.tsx',
    'src/hooks/useIsAppForeground.ts',
    'src/actions/LoginActions.tsx',
    'src/util/displayTime.ts',
    'e2e/rigs/background.ts',
    'e2e/rigs/settings.ts'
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
  cli: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 9,
  scenarios: {
    async afterItsTimeNotBefore(ctx) {
      const device = ctx.device('phone')
      const account = await ctx.freshAccount()
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')

      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')
      const shown = await chooseLogoutUnit(device, 'minutes')
      if (shown !== ONE_MINUTE) {
        throw new CheckpointFailure(
          `${AUTO_LOGOUT_ROW} shows "${shown}" after its unit was changed, not "${ONE_MINUTE}"`
        )
      }
      await ctx.checkpoint('one-minute-chosen', {
        on: 'phone',
        expect: [{ text: whole(shown) }]
      })

      const short = await stayAway(ctx, SHORT_MS, 'phone')
      if (short >= LIMIT_MS) {
        throw new HarnessError(
          `The short stay took ${Math.round(short / 1000)} s, past the limit`
        )
      }
      const early = await readUntil(
        device,
        EARLY_LOGOUT_MS,
        tree =>
          hierarchyTexts(tree).some(text => text.includes(PIN_LOGIN.text))
            ? true
            : undefined,
        1000
      )
      if (early === true) {
        throw new CheckpointFailure(
          `The app logged out after ${Math.round(
            short / 1000
          )} s away, before its time, or the phone ended it meanwhile, which looks the same`
        )
      }
      await ctx.checkpoint('still-signed-in', {
        on: 'phone',
        expect: [{ text: AUTO_LOGOUT_ROW }, { ...PIN_LOGIN, absent: true }]
      })

      const long = await stayAway(ctx, LONG_MS, 'phone')
      ctx.log(`away for ${short} ms, then for ${long} ms`)
      await ctx.checkpoint('logged-out', {
        on: 'phone',
        expect: [
          { ...PIN_LOGIN, timeout: 2 * ELEMENT_TIMEOUT_MS },
          { text: account.username },
          { text: AUTO_LOGOUT_ROW, absent: true }
        ]
      })

      await requireNoBiometrics(ctx, 'phone')
      await typePin(ctx, account.pin, 'phone')
      // The install's second login, where an iPhone shows the survey:
      await dismissSurvey(ctx, 'phone')
      await openSideMenu(ctx, 'phone')
      await openSettings(ctx, 'phone')
      const kept = await readValue(device, AUTO_LOGOUT_ROW)
      if (kept !== shown) {
        throw new CheckpointFailure(
          `${AUTO_LOGOUT_ROW} shows "${kept}" after the logout, not "${shown}"`
        )
      }
    }
  }
})
