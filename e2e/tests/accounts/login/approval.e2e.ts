import type { ElementSelector } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import {
  cliApproveVoucher,
  cliEnable2fa,
  cliRejectVoucher,
  cliWaitForVoucher
} from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import {
  APPROVE_LOGIN_TEXT,
  ENTER_2FA_TEXT,
  enterBackupCode,
  readLockId,
  signInWithPassword,
  waitForLoginAccepted,
  waitForNewLockId
} from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'

/** What the screen says over the date it approves the login by itself. */
const APPROVAL_DATE_TEXT = 'This device will be approved on:'

/**
 * The wallet list's tab, which only a signed-in phone shows. Its whole label:
 * a phone matches a bare text against part of one, and behind the login an
 * iPhone still lists the welcome screen's slide "They're Your Assets".
 */
const ASSETS_TAB: ElementSelector = { text: '^Assets$' }

export default defineHarness({
  id: 'accounts/login/approval',
  title: "The CLI approves or rejects a phone's challenged password login",
  kind: 'e2e',
  covers: [
    'src/actions/LoginActions.tsx',
    'src/cli/engine/routes/otp.ts',
    'src/cli/engine/routes/vouchers.ts',
    'src/components/scenes/LoginScene.tsx',
    'e2e/rigs/edgeCli.ts',
    'e2e/rigs/login.ts',
    'e2e/rigs/pollUntil.ts',
    'e2e/runner/freshAccount.ts',
    'e2e/stack/ipValidation.ts'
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
  showsKeys: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: { cliApproves: 5, cliRejects: 8 },
  scenarios: {
    async cliApproves(ctx) {
      const account = await ctx.freshAccount({ ipValidation: 'enforce' })
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      // Only a 2FA challenge offers the code field:
      await ctx.checkpoint('ip-challenge', {
        on: 'phone',
        expect: [
          { text: APPROVE_LOGIN_TEXT },
          { text: ENTER_2FA_TEXT, absent: true },
          { ...ASSETS_TAB, absent: true }
        ]
      })

      const lockId = await readLockId(ctx, 'phone')
      // Without 2FA the approval would prove nothing: the server lets in an
      // IP with a past success before it looks at the voucher, and the CLI's
      // own logins are successes from the IP the phone shares. With 2FA on,
      // only a code or an approved voucher lets the phone in.
      await cliEnable2fa(ctx)
      await cliApproveVoucher(ctx, lockId)
      await waitForLoginAccepted(ctx, 'phone')
      await dismissModals(ctx, 'phone')
      await ctx.checkpoint('approved', {
        on: 'phone',
        expect: [ASSETS_TAB, { text: APPROVE_LOGIN_TEXT, absent: true }]
      })
    },

    async cliRejects(ctx) {
      const account = await ctx.freshAccount()
      const backupCode = await cliEnable2fa(ctx)
      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      // The code field is near the top and the approval date at the foot, and
      // a checkpoint sees only what is on screen, so each has its own:
      await ctx.checkpoint('challenged', {
        on: 'phone',
        expect: [
          { text: APPROVE_LOGIN_TEXT },
          { text: ENTER_2FA_TEXT },
          { ...ASSETS_TAB, absent: true }
        ]
      })
      const rejected = await readLockId(ctx, 'phone')
      // The rigs read the Lock IDs, not the checkpoints: a phone's navigation
      // bar can cover them (github.com/EdgeApp/edge-react-gui/issues/6391).
      await ctx.checkpoint('first-lock-id', {
        on: 'phone',
        expect: [{ text: APPROVE_LOGIN_TEXT }, { text: APPROVAL_DATE_TEXT }]
      })

      await cliRejectVoucher(ctx, rejected)
      const renewed = await waitForNewLockId(ctx, rejected, 'phone')
      await ctx.checkpoint('rejected', {
        on: 'phone',
        expect: [
          { text: APPROVE_LOGIN_TEXT },
          { text: APPROVAL_DATE_TEXT },
          { ...ASSETS_TAB, absent: true }
        ]
      })
      // Left pending: the code signs in without the CLI's approval.
      await cliWaitForVoucher(ctx, renewed)

      // No checkpoint from here to the sign-in: the field shows the code.
      await enterBackupCode(ctx, backupCode, 'phone')
      await waitForLoginAccepted(ctx, 'phone')
      await dismissModals(ctx, 'phone')
      await ctx.checkpoint('signed-in-by-code', {
        on: 'phone',
        expect: [ASSETS_TAB, { text: APPROVE_LOGIN_TEXT, absent: true }]
      })
    }
  }
})
