import type { Credentials, EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { pickUsername, setPassword } from '../../../rigs/credentials'
import { launchCleared } from '../../../rigs/launch'
import { goBack } from '../../../rigs/navigation'
import { signInOnNewPhone } from '../../../rigs/newPhone'
import {
  answerReminder,
  expectNoReminder,
  forgotPassword,
  openReminder,
  pinLoginAgain,
  REMINDER_CARD,
  REMINDER_CARD_TEXT,
  REMINDER_REFUSED,
  REMINDER_TITLE
} from '../../../rigs/passwordReminder'
import { openSideMenu } from '../../../rigs/sideMenu'
import { finishSignUp, landOnHome, openSignUp } from '../../../rigs/signUp'
import { tapFirm } from '../../../rigs/tap'
import { waitGone } from '../../../rigs/waitGone'

/** What the app says once a password is changed. */
const PASSWORD_CHANGED = 'Password Changed'

/** The notification center's heading over what waits for the user. */
const PINNED = 'Pinned'
const RECENT = '^Recent$'

/** A signed-in phone with the reminder's card, and without it. */
const SHOWN = [{ id: REMINDER_CARD }]
const NOT_SHOWN = [{ text: '^Assets$' }, { id: REMINDER_CARD, absent: true }]

/** Makes the account on the phone and signs in by PIN until it is reminded. */
async function remindedAccount(ctx: EdgeE2eContext): Promise<Credentials> {
  const account = ctx.newCredentials()
  await launchCleared(ctx, 'phone')
  await openSignUp(ctx, 'phone')
  await pickUsername(ctx, account.username, 'phone')
  await finishSignUp(ctx, account, 'phone')
  await landOnHome(ctx, 'phone')

  await pinLoginAgain(ctx, account, 'phone')
  await expectNoReminder(ctx, 'phone')
  await ctx.checkpoint('first-pin-login', { on: 'phone', expect: NOT_SHOWN })
  await pinLoginAgain(ctx, account, 'phone')
  await ctx.checkpoint('reminded', { on: 'phone', expect: SHOWN })
  return account
}

/** From the open reminder, sets another password as a user who forgot it. */
async function changeForgotten(
  ctx: EdgeE2eContext,
  password: string
): Promise<void> {
  await forgotPassword(ctx, 'phone')
  await setPassword(ctx, password, 'phone')
  await ctx.checkpoint('password-changed', {
    on: 'phone',
    expect: [{ text: PASSWORD_CHANGED }]
  })
  await tapFirm(ctx.device('phone'), { text: '^OK$' })
  await waitGone(ctx, { text: PASSWORD_CHANGED }, 'phone')
  // The password scene leaves with it:
  await ctx.device('phone').waitForAnimationToEnd({})
}

/**
 * The reminder of a new account, which comes after two logins without the
 * password. So the account is made on the phone: one that signed in by
 * password is asked after four. `passwordReminderReducer.test.ts` proves the
 * rest of the schedule.
 *
 * `countStartsAgain` fails until github.com/EdgeApp/edge-react-gui/issues/6433
 * is fixed: after a password changed from the reminder, the first PIN login
 * already asks for it.
 */
export default defineHarness({
  id: 'accounts/security/passwordReminder',
  title:
    'Two PIN logins bring up the password reminder, which refuses a wrong password, takes the right one, and lets a user who forgot it set another',
  kind: 'e2e',
  covers: [
    'src/reducers/PasswordReminderReducer.ts',
    'src/components/services/PasswordReminderService.ts',
    'src/components/modals/PasswordReminderModal.tsx',
    'src/components/notification/NotificationView.tsx',
    'src/components/services/NotificationService.ts',
    'src/components/scenes/ChangePasswordScene.tsx',
    'e2e/rigs/passwordReminder.ts'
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
  minutes: { afterPinLogins: 18, countStartsAgain: 9 },
  scenarios: {
    async afterPinLogins(ctx) {
      const refused = [{ text: REMINDER_REFUSED }, { text: REMINDER_TITLE }]
      const { password: changed } = ctx.newCredentials()
      const account = await remindedAccount(ctx)

      // The notification center lists it too:
      await openSideMenu(ctx, 'phone')
      await tapFirm(ctx.device('phone'), { text: '^Notifications$' })
      await ctx.checkpoint('in-notification-center', {
        on: 'phone',
        expect: [
          { text: REMINDER_CARD_TEXT },
          { text: PINNED },
          // The only other heading, so the reminder is under the first:
          { text: RECENT, absent: true }
        ]
      })
      await goBack(ctx, 'phone')

      await openReminder(ctx, 'phone')
      await answerReminder(ctx, changed, 'phone')
      await ctx.checkpoint('wrong-password', { on: 'phone', expect: refused })
      await changeForgotten(ctx, changed)

      // The card is due by the second login at the latest; that it is not
      // before is `countStartsAgain`'s to prove:
      await pinLoginAgain(ctx, account, 'phone')
      await pinLoginAgain(ctx, account, 'phone')
      await ctx.checkpoint('reminded-again', { on: 'phone', expect: SHOWN })
      await openReminder(ctx, 'phone')
      await answerReminder(ctx, account.password, 'phone')
      await ctx.checkpoint('old-password', { on: 'phone', expect: refused })
      await answerReminder(ctx, changed, 'phone')
      await waitGone(ctx, { text: REMINDER_TITLE }, 'phone')
      await expectNoReminder(ctx, 'phone')
      await ctx.checkpoint('right-password', { on: 'phone', expect: NOT_SHOWN })
      // The tap on the card alone put the reminder off until the second login
      // from there, so only that one shows that the password counted:
      await pinLoginAgain(ctx, account, 'phone')
      await pinLoginAgain(ctx, account, 'phone')
      await expectNoReminder(ctx, 'phone')
      await ctx.checkpoint('not-asked-again', {
        on: 'phone',
        expect: NOT_SHOWN
      })

      // The login server has the changed password too. A phone that saved no
      // login has to ask it. Not the CLI: the server may refuse the first
      // login of an account from an address it does not know.
      await signInOnNewPhone(
        ctx,
        { username: account.username, password: changed },
        'phone'
      )
      await ctx.checkpoint('signed-in-anew', {
        on: 'phone',
        expect: [{ text: '^Assets$' }]
      })
    },

    async countStartsAgain(ctx) {
      const { password: changed } = ctx.newCredentials()
      const account = await remindedAccount(ctx)
      await openReminder(ctx, 'phone')
      await changeForgotten(ctx, changed)
      await pinLoginAgain(ctx, account, 'phone')
      await expectNoReminder(ctx, 'phone')
      await ctx.checkpoint('not-asked-at-once', {
        on: 'phone',
        expect: NOT_SHOWN
      })
    }
  }
})
