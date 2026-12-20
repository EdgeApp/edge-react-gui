import { asBoolean, asObject, asString } from 'cleaners'

import { EXIT } from '../../src/cli/client/exitCodes'
import type { EdgeE2eContext, WorldAccount } from '../core/context'
import { CheckpointFailure } from '../core/result'
import { cliErrorCode, cliLogout, cliOk } from './edgeCli'

type SignIn = Pick<WorldAccount, 'username' | 'password'>

/** `account-info`: what a scenario reads of the account the peer is signed in to. */
const asPeerAccount = asObject({
  loggedIn: asBoolean,
  otpEnabled: asBoolean,
  rootLoginId: asString
})
export type PeerAccount = ReturnType<typeof asPeerAccount>

/** The account the CLI peer is signed in to, as `account-info` answers it. */
export async function peerAccount(ctx: EdgeE2eContext): Promise<PeerAccount> {
  return await cliOk(ctx, ['account-info'], asPeerAccount)
}

/**
 * Signs the CLI peer out and has it forget the account, so that its next
 * login must reach the login server, as a new device's does. Signing out is
 * not enough: core tries the login it saved before it asks the server, so
 * the password alone would let the peer in whatever the server says.
 */
export async function peerForget(ctx: EdgeE2eContext): Promise<void> {
  const { rootLoginId } = await peerAccount(ctx)
  await cliLogout(ctx)
  await cliOk(
    ctx,
    ['forget-account', `--root-login-id=${rootLoginId}`],
    asObject({})
  )
}

/**
 * Checks that the login server refuses the peer's password login for want of
 * the account's 2FA key. Only that refusal passes: a login that succeeds is
 * the app's failure, and any other failed call is what `cliOk` makes of it.
 */
export async function peerLoginRefused(
  ctx: EdgeE2eContext,
  account: SignIn
): Promise<void> {
  const args = ['login-with-password', `--username=${account.username}`]
  const answer = await ctx.cli(args, {
    env: { EDGE_CLI_PASSWORD: account.password }
  })
  if (answer.killed !== true) {
    if (answer.code === EXIT.OK) {
      throw new CheckpointFailure(
        'edge-cli login-with-password signed in without the 2FA key of an account with 2FA on'
      )
    }
    if (answer.code === EXIT.AUTH && cliErrorCode(answer) === 'OTP_REQUIRED') {
      return
    }
  }
  // `cliOk` judges the answer already given; nothing runs a second time:
  await cliOk({ ...ctx, cli: async () => answer }, args, asObject({}))
}

/**
 * Signs the CLI peer in with the account's password and its 2FA key. The key
 * is a run secret, so it goes in the call's environment, as the password
 * does, where the runner hides it from cli.log.
 */
export async function peerSignInWithKey(
  ctx: EdgeE2eContext,
  account: SignIn,
  key: string
): Promise<void> {
  await cliOk(
    ctx,
    ['login-with-password', `--username=${account.username}`],
    asObject({}),
    { env: { EDGE_CLI_PASSWORD: account.password, EDGE_CLI_OTP_KEY: key } }
  )
}
