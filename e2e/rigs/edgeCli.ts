import {
  asArray,
  asBoolean,
  asDate,
  asEither,
  asMaybe,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString,
  type Cleaner
} from 'cleaners'
import { base16, base64 } from 'rfc4648'

import { EXIT } from '../../src/cli/client/exitCodes'
import { asErrorBody } from '../../src/cli/engine/errors'
import {
  asAccountUsername,
  asLoginMethod,
  asPendingEdgeLogin,
  type PendingEdgeLogin
} from '../../src/cli/engine/schemas'
import { errorMessage } from '../../src/util/errorMessage'
import { edgeLoginLinkOf } from '../core/appLinks'
import { type CliOptions, type CliResult, parseCliJson } from '../core/cliCalls'
import type { EdgeE2eContext, WorldAccount } from '../core/context'
import { CheckpointFailure, HarnessError } from '../core/result'
import { pollUntil, type WaitClock } from './pollUntil'

/**
 * How long a phone has to show what the CLI changed, which takes two syncs:
 * the CLI's, since its change is only local until then, and the phone's.
 * Core syncs a login, an account and a wallet every 30 s, the first time 30
 * to 60 s after it opens, so each can take up to 60 s.
 */
export const PHONE_SYNC_MS = 120000

/**
 * How long the CLI has to list what a phone changed, by the same two syncs;
 * at most one of them is the first since its account or wallet opened. A
 * pending voucher takes only the CLI's login sync, which this covers: the
 * login server makes it as it refuses the phone's login.
 */
export const PEER_SYNC_MS = 90000

/** The pause between two looks at what the CLI lists. */
export const PEER_POLL_MS = 2000

/**
 * The CLI's exit codes that are not the product's failure: bad arguments
 * (the spec's), and a request that got no answer from the network (exit 6:
 * the stack did not answer, or a broadcast went unanswered). Not
 * exit 7: an engine that dies or hangs at boot is this checkout's engine
 * failing.
 */
const NOT_THE_PRODUCT: Record<number, string> = {
  [EXIT.USAGE]: 'a usage error',
  [EXIT.NETWORK]: 'a network error'
}

/**
 * Exit 6 envelope codes that are this checkout's engine failing, though the
 * CLI files them under network: the engine closed the connection mid-call,
 * or never answered within the client's deadline.
 */
const ENGINE_FAILED_CODES = new Set(['CONNECTION_CLOSED', 'REQUEST_TIMEOUT'])

/**
 * Why a failure is not the product's, by its exit code and its error code;
 * nothing when it is the product's.
 */
export function notTheProduct(
  exitCode: number,
  errorCode: string = ''
): string | undefined {
  return ENGINE_FAILED_CODES.has(errorCode)
    ? undefined
    : NOT_THE_PRODUCT[exitCode]
}

/** The CLI's error envelope, by the engine's own declaration of it. */
const asErrorEnvelope = asMaybe(asErrorBody)

/**
 * The JSON block in stderr: the CLI prints its error envelope as pretty
 * JSON, from a `{` line through the next `}` line, after any warning the
 * client printed first (a locale mismatch, say) and before, for a usage
 * error, the command's usage. Without a `{` line, all of stderr; with one
 * that never closes, nothing.
 */
function leadingJson(stderr: string): unknown {
  const lines = stderr.split('\n').map(line => line.trimEnd())
  const start = lines.indexOf('{')
  if (start < 0) return parseCliJson(stderr)
  const end = lines.indexOf('}', start)
  return end < 0
    ? undefined
    : parseCliJson(lines.slice(start, end + 1).join('\n'))
}

/** The CLI's error envelope a failed call printed, if it printed one. */
function envelopeOf(answer: CliResult): ReturnType<typeof asErrorEnvelope> {
  return asErrorEnvelope(leadingJson(answer.stderr) ?? answer.json)
}

/** The code of the CLI's error envelope in a failed call, if it printed one. */
export function cliErrorCode(answer: CliResult): string | undefined {
  return envelopeOf(answer)?.error.code
}

/**
 * What a failed call said: the message of the CLI's error envelope, wherever
 * it is in stderr; else, for a crash, Node's `…Error: …`
 * line, which follows the frame and source lines it prints first; else the
 * first line of its output.
 */
export function cliSaid(answer: CliResult): string {
  const envelope = envelopeOf(answer)
  if (envelope != null)
    return `${envelope.error.code}: ${envelope.error.message}`
  const lines = `${answer.stdout}\n${answer.stderr}`
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
  return (
    lines.find(line => /^[A-Za-z]*Error(?: \[[A-Z_]+\])?: /.test(line)) ??
    lines[0] ??
    ''
  )
}

/**
 * Runs a CLI call that must succeed and answer JSON of the given shape, and
 * answers it cleaned. The CLI is this checkout's own, so a call that fails
 * is the product's failure, as a checkpoint's is, and so is an engine that
 * did not boot (exit 7), closed the connection mid-call or never answered
 * within the runner's `--timeout=270`; but a call the runner killed at its
 * time limit (which a call that first had to start its engine can reach
 * before the CLI's own bound), a usage error (exit 2, the spec's arguments)
 * and a request that got no answer (exit 6) are harness errors.
 */
export async function cliOk<T>(
  ctx: EdgeE2eContext,
  args: string[],
  asAnswer: Cleaner<T>,
  opts?: CliOptions
): Promise<T> {
  return cliJudge(args, await ctx.cli(args, opts), asAnswer)
}

/** What `cliOk` makes of the answer a call has already given. */
export function cliJudge<T>(
  args: string[],
  answer: CliResult,
  asAnswer: Cleaner<T>,
  opts: { withheld?: boolean } = {}
): T {
  const command = `edge-cli ${args[0] ?? ''}`
  if (answer.killed === true)
    throw new HarnessError(`${command} was killed at its time limit`)
  if (answer.code === 0) {
    if (answer.json == null)
      throw new CheckpointFailure(`${command} exited 0 without a JSON answer`)
    try {
      return asAnswer(answer.json)
    } catch (error) {
      throw new CheckpointFailure(
        `${command} answered an unexpected shape: ${errorMessage(error)}`
      )
    }
  }
  throw callFailed(command, answer, opts.withheld === true)
}

/**
 * `cliOk` for a call on a standing wallet: a failure names the command, its
 * exit code and the CLI's error code, and never what the CLI said, which
 * can name the wallet's transactions or addresses.
 */
async function cliOkWithheld<T>(
  ctx: EdgeE2eContext,
  args: string[],
  asAnswer: Cleaner<T>
): Promise<T> {
  return cliJudge(args, await ctx.cli(args), asAnswer, { withheld: true })
}

/**
 * What a call that exited non-zero is: a harness error for a usage error
 * and a request that got no answer (unless the engine itself failed), else
 * the product's failure, each naming what the CLI said, or only its error
 * code when what it said is `withheld`.
 */
function callFailed(
  command: string,
  answer: CliResult,
  withheld = false
): Error {
  const said = withheld ? cliErrorCode(answer) ?? '' : cliSaid(answer)
  const detail = said === '' ? '' : `: ${said}`
  const notOurs = notTheProduct(answer.code, cliErrorCode(answer))
  if (notOurs != null)
    return new HarnessError(
      `${command} exited ${answer.code}, ${notOurs}${detail}`
    )
  return new CheckpointFailure(`${command} exited ${answer.code}${detail}`)
}

/**
 * The password sign-in's arguments and options: `cliSignIn` and
 * `cliSignInRefused` make the same call, so a refused sign-in fails on
 * exactly the call a scenario's own sign-in makes, and the two cannot drift
 * apart.
 */
function passwordLogin(account: Pick<WorldAccount, 'username' | 'password'>): {
  args: string[]
  opts: CliOptions
} {
  return {
    args: ['login-with-password', `--username=${account.username}`],
    opts: { env: { EDGE_CLI_PASSWORD: account.password } }
  }
}

/**
 * Signs the CLI in to a world's account or a fresh one, by its password, and
 * by its 2FA key when it has one. Both go in the call's environment, where
 * the runner hides them from cli.log.
 */
export async function cliSignIn(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  otpKey?: string
): Promise<void> {
  const { args, opts } = passwordLogin(account)
  await cliOk(ctx, args, asObject({}), {
    env: {
      ...opts.env,
      ...(otpKey == null ? {} : { EDGE_CLI_OTP_KEY: otpKey })
    }
  })
}

/**
 * A password sign-in that must be refused with the error `code`, such as
 * `PASSWORD_ERROR` for a password the account no longer has. A sign-in that
 * goes through, and a refusal with another code, are the product's failure;
 * a call the runner killed, a usage error and a request that got no answer
 * are the harness's, as in `cliOk`.
 */
export async function cliSignInRefused(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  code: string
): Promise<void> {
  const command = 'edge-cli login-with-password'
  const { args, opts } = passwordLogin(account)
  const answer = await ctx.cli(args, opts)
  if (answer.killed === true)
    throw new HarnessError(`${command} was killed at its time limit`)
  if (answer.code === 0)
    throw new CheckpointFailure(
      `${command} signed in, where it must be refused with ${code}`
    )
  if (cliErrorCode(answer) === code) return
  const failed = callFailed(command, answer)
  if (failed instanceof HarnessError) throw failed
  throw new CheckpointFailure(`${failed.message}, not ${code}`)
}

/** Signs the CLI out of its session. */
export async function cliLogout(ctx: EdgeE2eContext): Promise<void> {
  await cliOk(ctx, ['logout'], asObject({}))
}

const asStringOrNull = asEither(asString, asNull)

/** A wallet `wait-for-all-wallets` says core built no API for. */
const asUnloadedWallet = asObject({
  pluginId: asStringOrNull,
  // '' when core has no key for the wallet:
  walletType: asString
})

/**
 * `wait-for-all-wallets`: the active wallets that did not load. A wallet
 * whose plugin is off is not among them (core leaves it out of the active
 * wallets). The runner refuses only a checkout with no `corePlugins` at all;
 * one that turns a plugin off (a fresh checkout's `corePlugins: {}`) passes
 * it, so a scenario that reads wallets calls `cliRequirePlugins` first.
 */
const asWaitAnswer = asObject({ unloadedWallets: asArray(asUnloadedWallet) })

/** `currency-wallets`: the loaded wallets. */
const asWalletsAnswer = asObject({
  currencyWallets: asArray(asObject({ name: asStringOrNull }))
})

/** `engine-config`: the plugins the engine turned on. */
const asEngineConfigAnswer = asObject({ plugins: asArray(asString) })

/**
 * Checks the CLI turned on each plugin: core hides a wallet whose plugin is
 * off, so a world wallet missing from the CLI's list would otherwise read as
 * the app's failure. A plugin that is off is the setup's: most turn on from
 * the checkout's `config.json` `corePlugins`, but the CLI never loads the
 * privacy coins (`CLI_DISABLED_PLUGINS`), and the app's plugin table keeps
 * some off whatever `config.json` says, so a scenario cannot ask for those.
 */
export async function cliRequirePlugins(
  ctx: EdgeE2eContext,
  pluginIds: string[]
): Promise<void> {
  const { plugins } = await cliOk(ctx, ['engine-config'], asEngineConfigAnswer)
  const off = pluginIds.filter(pluginId => !plugins.includes(pluginId))
  if (off.length > 0)
    throw new HarnessError(
      `edge-cli has no ${off.join(
        ', '
      )} plugin on: turn it on in this checkout's config.json corePlugins, unless the CLI never loads it (CLI_DISABLED_PLUGINS in src/cli/engine/makeCoreContext.ts) or src/util/corePluginsTable.ts keeps it off`
    )
}

/** The names of the signed-in account's wallets, once every one has loaded. */
export async function cliWalletNames(ctx: EdgeE2eContext): Promise<string[]> {
  const loaded = await cliOk(ctx, ['wait-for-all-wallets'], asWaitAnswer)
  const name = (wallet: ReturnType<typeof asUnloadedWallet>): string =>
    wallet.pluginId ??
    (wallet.walletType === '' ? 'unknown' : wallet.walletType)
  if (loaded.unloadedWallets.length > 0)
    throw new CheckpointFailure(
      `edge-cli could not load ${loaded.unloadedWallets
        .map(name)
        .join(', ')} wallets`
    )
  const listed = await cliOk(ctx, ['currency-wallets'], asWalletsAnswer)
  return listed.currencyWallets.map(wallet => wallet.name ?? '')
}

/**
 * Reads what the CLI lists until `find` picks something out of it, for up to
 * `PEER_SYNC_MS`. Running out is the product's failure, and names what was
 * expected and what the CLI listed last.
 */
async function pollPeer<L, T>(
  expected: string,
  list: () => Promise<L>,
  find: (listed: L) => T | undefined,
  clock?: WaitClock
): Promise<T> {
  return await pollUntil(list, find, {
    timeoutMs: PEER_SYNC_MS,
    intervalMs: PEER_POLL_MS,
    failure: last =>
      `edge-cli lists no ${expected} within ${
        PEER_SYNC_MS / 1000
      } s: it last listed ${JSON.stringify(last)}`,
    clock
  })
}

/**
 * Waits until the signed-in account's wallets, as the CLI lists them, hold
 * one with this name: a change made on a phone reaches the CLI by a sync.
 */
export async function cliWaitForWalletName(
  ctx: EdgeE2eContext,
  name: string,
  clock?: WaitClock
): Promise<void> {
  await pollPeer(
    `wallet named ${name}`,
    async () => await cliWalletNames(ctx),
    names => names.find(listed => listed === name),
    clock
  )
}

/** `create-currency-wallet`: the new wallet, of which only its id is read. */
const asCreatedWallet = asObject({ walletId: asString })

export interface CliWalletChanges {
  /** Makes a wallet of a type such as `wallet:bitcoin`; answers its id. */
  create: (walletType: string, name: string) => Promise<string>
  rename: (walletId: string, name: string) => Promise<void>
  archive: (walletId: string) => Promise<void>
}

/** The changes the CLI makes to the wallets of its signed-in account. */
export function cliWalletChanges(ctx: EdgeE2eContext): CliWalletChanges {
  return {
    async create(walletType, name) {
      const { walletId } = await cliOk(
        ctx,
        [
          'create-currency-wallet',
          `--wallet-type=${walletType}`,
          `--name=${name}`
        ],
        asCreatedWallet
      )
      return walletId
    },
    async rename(walletId, name) {
      await cliOk(
        ctx,
        ['rename-wallet', `--wallet-id=${walletId}`, `--name=${name}`],
        asObject({})
      )
    },
    async archive(walletId) {
      await cliOk(
        ctx,
        ['change-wallet-states', `--wallet-id=${walletId}`, '--archived=true'],
        asObject({})
      )
    }
  }
}

/**
 * The Lock ID a phone's Approve Login screen shows for a voucher: the first
 * 8 hex digits of its id, which the CLI lists in base64.
 */
export function lockIdOf(voucherId: string): string {
  return base16.stringify(base64.parse(voucherId)).toLowerCase().slice(0, 8)
}

/** A voucher's id, checked to be the base64 `lockIdOf` reads. */
const asVoucherId: Cleaner<string> = raw => {
  const voucherId = asString(raw)
  base64.parse(voucherId)
  return voucherId
}

/**
 * `pending-vouchers`: the logins waiting for approval. Each has the date it
 * is approved by itself, which the phone shows too.
 */
const asVouchersAnswer = asObject({
  pendingVouchers: asArray(
    asObject({ voucherId: asVoucherId, activates: asDate })
  )
})

/**
 * Waits until the signed-in account's pending vouchers, as the CLI lists
 * them, hold the one whose Lock ID a phone shows, and answers its id. Core
 * refreshes that list on its login sync.
 */
export async function cliWaitForVoucher(
  ctx: EdgeE2eContext,
  lockId: string,
  clock?: WaitClock
): Promise<string> {
  const voucher = await pollPeer(
    `pending voucher with the Lock ID ${lockId}`,
    async () => {
      const answer = await cliOk(ctx, ['pending-vouchers'], asVouchersAnswer)
      return answer.pendingVouchers.map(({ voucherId }) => ({
        voucherId,
        lockId: lockIdOf(voucherId)
      }))
    },
    vouchers => vouchers.find(listed => listed.lockId === lockId),
    clock
  )
  return voucher.voucherId
}

/** Approves the login a phone shows this Lock ID for. */
export async function cliApproveVoucher(
  ctx: EdgeE2eContext,
  lockId: string,
  clock?: WaitClock
): Promise<void> {
  const voucherId = await cliWaitForVoucher(ctx, lockId, clock)
  await cliOk(
    ctx,
    ['approve-voucher', `--voucher-id=${voucherId}`],
    asObject({})
  )
}

/** Rejects the login a phone shows this Lock ID for. */
export async function cliRejectVoucher(
  ctx: EdgeE2eContext,
  lockId: string,
  clock?: WaitClock
): Promise<void> {
  const voucherId = await cliWaitForVoucher(ctx, lockId, clock)
  await cliOk(
    ctx,
    ['reject-voucher', `--voucher-id=${voucherId}`],
    asObject({})
  )
}

/** `enable-otp`: the account's 2FA secret, null when 2FA is still off. */
const asEnableOtpAnswer = asObject({ otpKey: asString })

/**
 * Turns on 2FA for the CLI's signed-in account and answers its backup code.
 * The runner hides the code in everything it writes, but a screenshot would
 * show it, so take none while it is on a screen.
 */
export async function cliEnable2fa(ctx: EdgeE2eContext): Promise<string> {
  const { otpKey } = await cliOk(ctx, ['enable-otp'], asEnableOtpAnswer)
  return otpKey
}

/**
 * `account-info`: who the CLI's session is, and how it was reached, by the
 * engine's own declarations of those fields. `loginMethod` is the engine's
 * record of the login that made the session (`edge` for an Edge login), not
 * core's `edgeLogin`, which an Edge login of the CLI's own app id leaves
 * false.
 */
const asAccountInfo = asObject({
  username: asAccountUsername,
  loginMethod: asLoginMethod,
  isDuressAccount: asBoolean,
  canDuressLogin: asBoolean,
  recoveryKey: asStringOrNull
})

export type CliAccountInfo = ReturnType<typeof asAccountInfo>

/**
 * `account-info` for the CLI's session, cleaned to what scenarios read. The
 * runner hides `recoveryKey` in everything it writes, as any key field.
 */
export async function cliAccountInfo(
  ctx: EdgeE2eContext
): Promise<CliAccountInfo> {
  return await cliOk(ctx, ['account-info'], asAccountInfo)
}

/** `engine-sessions`: a bare array, one entry per session the engine holds. */
const asSessionsAnswer = asArray(asObject({}))

/** How many sessions the CLI's engine holds, of any account. */
export async function cliSessionCount(ctx: EdgeE2eContext): Promise<number> {
  const sessions = await cliOk(ctx, ['engine-sessions'], asSessionsAnswer)
  return sessions.length
}

/**
 * What a scenario needs of a pending Edge login (`asPendingEdgeLogin`, the
 * engine's answer to `request-edge-login` and `poll-edge-login`): its handle
 * and its link.
 */
export type CliEdgeLoginRequest = Pick<PendingEdgeLogin, 'pendingId' | 'uri'>

/**
 * Opens an Edge login request from the CLI, signed in or not, and answers
 * its handle and the link a phone opens to answer it. `--no-wait` returns
 * at once; `poll-edge-login` follows it from there. The request must be
 * pending, and its link the lobby's.
 */
export async function cliRequestEdgeLogin(
  ctx: EdgeE2eContext
): Promise<CliEdgeLoginRequest> {
  const pending = await cliOk(
    ctx,
    ['request-edge-login', '--no-wait'],
    asPendingEdgeLogin
  )
  if (pending.state !== 'pending')
    throw new CheckpointFailure(
      `edge-cli request-edge-login answered state ${pending.state}, not pending`
    )
  const link = edgeLoginLinkOf(pending.lobbyId)
  if (pending.uri !== link)
    throw new CheckpointFailure(
      `edge-cli request-edge-login answered the link ${pending.uri}, not the lobby's ${link}`
    )
  return { pendingId: pending.pendingId, uri: pending.uri }
}

/** One look at a pending Edge login. */
async function pollEdgeLogin(
  ctx: EdgeE2eContext,
  pendingId: string
): Promise<PendingEdgeLogin> {
  return await cliOk(ctx, ['poll-edge-login', pendingId], asPendingEdgeLogin)
}

/** A pending Edge login as a failure names it: its state and any error. */
const edgeLoginSaid = (pending: PendingEdgeLogin): string =>
  pending.error == null
    ? `state ${pending.state}`
    : `state ${pending.state} (${pending.error})`

/**
 * Waits until the phone has granted the CLI's Edge login, which then holds
 * a session of the account the phone is signed in to. A login that errors
 * or closes fails at once, and so does a session of another account.
 */
export async function cliWaitForEdgeLogin(
  ctx: EdgeE2eContext,
  pendingId: string,
  username: string,
  clock?: WaitClock
): Promise<void> {
  await pollUntil(
    async () => await pollEdgeLogin(ctx, pendingId),
    pending => {
      if (
        pending.state === 'error' ||
        pending.state === 'closed' ||
        (pending.state === 'done' && pending.error != null)
      )
        throw new CheckpointFailure(
          `edge-cli's Edge login ended in ${edgeLoginSaid(pending)}`
        )
      if (pending.state !== 'done' || pending.session == null) return
      if (pending.session.username !== username)
        throw new CheckpointFailure(
          `edge-cli's Edge login signed in to ${
            pending.session.username ?? 'an account with no username'
          }, not ${username}`
        )
      return pending
    },
    {
      timeoutMs: PEER_SYNC_MS,
      intervalMs: PEER_POLL_MS,
      failure: last =>
        `edge-cli's Edge login is not done within ${
          PEER_SYNC_MS / 1000
        } s: it is last in ${edgeLoginSaid(last)}`,
      clock
    }
  )
}

/**
 * How long a denied Edge login is watched for a session that must not come.
 * A grant reaches the CLI's poll within seconds, as the phone's reply lands
 * in the lobby the CLI's core is already watching.
 */
export const EDGE_LOGIN_HOLD_MS = 20000

/**
 * Checks that the CLI's Edge login stays pending, with no session, for
 * `EDGE_LOGIN_HOLD_MS`: after a phone denies it, nothing may sign the CLI
 * in. Fails at the first look where it has moved on.
 */
export async function cliEdgeLoginHeld(
  ctx: EdgeE2eContext,
  pendingId: string,
  clock: WaitClock = {}
): Promise<void> {
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock
  const deadline = now() + EDGE_LOGIN_HOLD_MS
  for (;;) {
    const pending = await pollEdgeLogin(ctx, pendingId)
    if (pending.state !== 'pending' || pending.session != null)
      throw new CheckpointFailure(
        `edge-cli's denied Edge login left pending: it is in ${edgeLoginSaid(
          pending
        )}${pending.session == null ? '' : ', with a session'}`
      )
    if (now() >= deadline) return
    await sleep(PEER_POLL_MS)
  }
}

/** Cancels the CLI's pending Edge login, and any session it made. */
export async function cliCancelEdgeLogin(
  ctx: EdgeE2eContext,
  pendingId: string
): Promise<void> {
  await cliOk(ctx, ['cancel-request', pendingId], asObject({}))
}

/**
 * The recovery key of the CLI's account, once its `account-info` has one:
 * a phone that sets recovery questions changes the login, which reaches the
 * CLI on its login sync, every 30 s. The runner hides the key in everything
 * it writes, as any key field, and no failure here quotes it.
 */
export async function cliRecoveryKey(
  ctx: EdgeE2eContext,
  clock?: WaitClock
): Promise<string> {
  return await pollUntil(
    async () => await cliAccountInfo(ctx),
    info => info.recoveryKey ?? undefined,
    {
      timeoutMs: PEER_SYNC_MS,
      intervalMs: PEER_POLL_MS,
      failure: () =>
        `edge-cli's account-info has no recovery key within ${
          PEER_SYNC_MS / 1000
        } s`,
      clock
    }
  )
}

/**
 * Waits until the CLI's account can open its duress login by PIN: core's
 * `canDuressLogin`, which turns true once the duress login and its PIN key
 * reach the CLI's copy of the login. A phone that sets a duress PIN changes
 * the login on the server, and the CLI hears of it from a login's reply: a
 * password login answers from its cached copy first and applies the
 * server's reply after, or the login sync does, every 30 s.
 */
export async function cliWaitForDuressLogin(
  ctx: EdgeE2eContext,
  clock?: WaitClock
): Promise<void> {
  await pollUntil(
    async () => await cliAccountInfo(ctx),
    info => (info.canDuressLogin ? info : undefined),
    {
      timeoutMs: PEER_SYNC_MS,
      intervalMs: PEER_POLL_MS,
      failure: () =>
        `edge-cli's account-info has no duress login within ${
          PEER_SYNC_MS / 1000
        } s`,
      clock
    }
  )
}

/**
 * Signs the CLI in by a PIN, which works only for an account whose login the
 * CLI's data directory holds, with a PIN login on. The PIN goes in
 * `EDGE_CLI_PIN`, never in the arguments. Core tries the account's PIN login
 * first, then its duress login, so a duress PIN opens the duress account.
 */
export async function cliSignInWithPin(
  ctx: EdgeE2eContext,
  username: string,
  pin: string
): Promise<void> {
  await cliOk(
    ctx,
    ['login-with-pin', `--username-or-login-id=${username}`],
    asObject({}),
    { env: { EDGE_CLI_PIN: pin } }
  )
}

/** `get-addresses`: the wallet's receive addresses, of which only the text is read. */
const asAddressesAnswer = asObject({
  addresses: asArray(asObject({ publicAddress: asString }))
})

/** The first receive address of a wallet of the CLI's signed-in account. */
export async function cliReceiveAddress(
  ctx: EdgeE2eContext,
  walletId: string
): Promise<string> {
  const { addresses } = await cliOk(
    ctx,
    ['get-addresses', `--wallet-id=${walletId}`],
    asAddressesAnswer
  )
  const [first] = addresses
  if (first == null)
    throw new CheckpointFailure(
      `edge-cli get-addresses answered no address for wallet ${walletId}`
    )
  return first.publicAddress
}

/** `get-num-transactions`: how many transactions the wallet knows of. */
const asNumTransactions = asObject({ numTransactions: asNumber })

async function countTransactions(
  ctx: EdgeE2eContext,
  walletId: string
): Promise<number> {
  const { numTransactions } = await cliOkWithheld(
    ctx,
    ['get-num-transactions', `--wallet-id=${walletId}`],
    asNumTransactions
  )
  return numTransactions
}

/**
 * Waits until a wallet of the CLI's signed-in account knows of at least
 * `atLeast` transactions, as many as it held when its key was stored (its
 * count only grows), for up to `timeoutMs` (`PEER_SYNC_MS`) after the CLI
 * loaded it. A failure names the count it saw last, never a transaction.
 */
export async function cliWaitForTransactions(
  ctx: EdgeE2eContext,
  walletId: string,
  atLeast: number,
  clock?: WaitClock,
  timeoutMs: number = PEER_SYNC_MS
): Promise<number> {
  return await pollUntil(
    async () => await countTransactions(ctx, walletId),
    count => (count >= atLeast ? count : undefined),
    {
      timeoutMs,
      intervalMs: PEER_POLL_MS,
      failure: count =>
        `edge-cli's wallet knows of ${count} transactions within ${Math.round(
          timeoutMs / 1000
        )} s, not the ${atLeast} it held`,
      clock
    }
  )
}

/** How many looks in a row must give one count before it is settled. */
export const SETTLED_LOOKS = 6

/**
 * The same, for a caller that needs the exact count: the wallet may have gained
 * transactions since its key was stored, so it also waits until the count has
 * stopped growing.
 */
export async function cliSettledTransactions(
  ctx: EdgeE2eContext,
  walletId: string,
  atLeast: number,
  clock?: WaitClock
): Promise<number> {
  const timeoutMs = PEER_SYNC_MS + SETTLED_LOOKS * PEER_POLL_MS
  let last: number | undefined
  let same = 0
  return await pollUntil(
    async () => await countTransactions(ctx, walletId),
    count => {
      same = count === last ? same + 1 : 1
      last = count
      return count >= atLeast && same >= SETTLED_LOOKS ? count : undefined
    },
    {
      timeoutMs,
      intervalMs: PEER_POLL_MS,
      failure: count =>
        `edge-cli's wallet knows of ${count} transactions after ${Math.round(
          timeoutMs / 1000
        )} s, not a settled count of at least ${atLeast}`,
      clock
    }
  )
}

/**
 * `get-transactions`: of each transaction only its id and its notes are
 * read. The answer holds addresses, which no rig prints.
 */
const asTxsAnswer = asObject({
  transactions: asArray(
    asObject({
      txid: asString,
      metadata: asOptional(asObject({ notes: asOptional(asString) }))
    })
  )
})

/** A transaction as `get-transactions` lists it. */
type ListedTx = ReturnType<typeof asTxsAnswer>['transactions'][number]

/**
 * A wallet's transaction by its id, or undefined when the wallet lists none
 * of that id. It is looked up by id, not by being the newest, so a
 * transaction that reaches a shared wallet on chain meanwhile changes
 * nothing: `--search-string` (which core matches against each transaction's
 * id, among its other fields) narrows the list, the exact id picks from it,
 * and `--spam-threshold=0` keeps the spam filter from hiding it.
 */
async function txById(
  ctx: EdgeE2eContext,
  walletId: string,
  txid: string
): Promise<ListedTx | undefined> {
  const { transactions } = await cliOkWithheld(
    ctx,
    [
      'get-transactions',
      `--wallet-id=${walletId}`,
      `--search-string=${txid}`,
      '--spam-threshold=0'
    ],
    asTxsAnswer
  )
  return transactions.find(tx => tx.txid === txid)
}

/**
 * The id of a wallet's newest transaction, the one a phone lists first. Both
 * hide small receives by default: pass `showSpam` for a phone that shows them.
 * Never log it: it is a real transaction's.
 */
export async function cliNewestTxid(
  ctx: EdgeE2eContext,
  walletId: string,
  { showSpam = false }: { showSpam?: boolean } = {}
): Promise<string> {
  const { transactions } = await cliOkWithheld(
    ctx,
    [
      'get-transactions',
      `--wallet-id=${walletId}`,
      '--limit=1',
      ...(showSpam ? ['--spam-threshold=0'] : [])
    ],
    asTxsAnswer
  )
  const [newest] = transactions
  if (newest == null)
    throw new CheckpointFailure(
      'edge-cli get-transactions listed no transaction for the wallet'
    )
  return newest.txid
}

/** What `save-tx-metadata` writes; a field left out is left as it is. */
export interface CliTxMetadata {
  name?: string
  category?: string
  notes?: string
}

/**
 * Saves metadata on a transaction of a wallet, as one JSON field. A failure
 * quotes nothing the CLI said, which can name the transaction.
 */
export async function cliSaveTxMetadata(
  ctx: EdgeE2eContext,
  walletId: string,
  txid: string,
  metadata: CliTxMetadata
): Promise<void> {
  await cliOkWithheld(
    ctx,
    [
      'save-tx-metadata',
      `--wallet-id=${walletId}`,
      `--txid=${txid}`,
      `--metadata=${JSON.stringify(metadata)}`
    ],
    asObject({})
  )
}

/**
 * What a transaction lacks, for a failure: its notes are quoted only when
 * they are one of `quotable` (a note the scenario itself wrote), and its id
 * never.
 */
function notesLacked(
  tx: ListedTx | undefined,
  quotable: string[] = []
): string {
  if (tx == null) return 'the wallet lists no transaction of its id'
  const had = tx.metadata?.notes
  return had != null && quotable.includes(had)
    ? `it has the notes "${had}"`
    : 'it has other notes'
}

/**
 * `wallet-sync`: syncs a wallet's data store with the sync server and
 * returns once it has, so a change the CLI saved (such as transaction
 * metadata) is on the server, and one the server has is in the CLI's
 * store, by the time it answers.
 */
export async function cliWalletSync(
  ctx: EdgeE2eContext,
  walletId: string
): Promise<void> {
  await cliOkWithheld(
    ctx,
    ['wallet-sync', `--wallet-id=${walletId}`],
    asObject({})
  )
}

/**
 * How long the CLI has to read a phone's notes by new logins: the phone
 * pushes its change on its next wallet sync, 30 to 60 s after the save, and
 * each try is a whole login that loads the wallet again.
 */
export const PEER_RELOGIN_MS = 180000

/** The pause between two of those logins. */
export const PEER_RELOGIN_PAUSE_MS = 10000

/**
 * Waits, by new logins, until the wallet's transaction `txid` has these
 * notes. The CLI is signed in when it is called. A signed-in session of
 * edge-core-js never reads a
 * changed transaction file again (EdgeApp/edge-core-js#759), and a login
 * that has synced before reads the wallet from local storage and pulls the
 * store in the background, so a change that lands after the wallet loaded
 * stays unseen. So each try is a real new login: sign out (only while
 * signed in: after a refused sign-in the CLI has no session, and its
 * `logout` would be a usage error), sign in, wait for
 * the wallets and the history (for no longer than the time left), then
 * `wallet-sync` so the store has what the server holds, and read the
 * transaction by its id. A try that fails as the product does counts as one
 * that did not see the notes; any other failure, such as a usage error, is
 * thrown at once. It tries until `PEER_RELOGIN_MS` has passed,
 * and fails with the time that passed and what the last try read: a note
 * in `quotable` by its text, any other only as "other notes", or how that
 * try failed.
 */
export async function cliTxNotesByNewLogins(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  wallet: { walletId: string; txid: string; transactions: number },
  notes: string,
  opts: { quotable?: string[]; clock?: WaitClock } = {}
): Promise<void> {
  const { walletId, txid, transactions } = wallet
  const { quotable, clock = {} } = opts
  const {
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = clock
  const started = now()
  const deadline = started + PEER_RELOGIN_MS
  let signedIn = true
  for (let tries = 1; ; ++tries) {
    let lacked: string
    try {
      if (signedIn) {
        await cliLogout(ctx)
        signedIn = false
      }
      await cliSignIn(ctx, account)
      signedIn = true
      await cliWalletNames(ctx)
      await cliWaitForTransactions(
        ctx,
        walletId,
        transactions,
        clock,
        Math.max(0, Math.min(PEER_SYNC_MS, deadline - now()))
      )
      await cliWalletSync(ctx, walletId)
      const tx = await txById(ctx, walletId, txid)
      if (tx?.metadata?.notes === notes) return
      lacked = notesLacked(tx, quotable)
    } catch (error) {
      if (!(error instanceof CheckpointFailure)) throw error
      lacked = `new login ${tries} failed: ${error.message}`
    }
    if (now() >= deadline) {
      throw new CheckpointFailure(
        `edge-cli's transaction does not have the notes "${notes}" after ${tries} new logins in ${Math.round(
          (now() - started) / 1000
        )} s: ${lacked}`
      )
    }
    await sleep(PEER_RELOGIN_PAUSE_MS)
  }
}

/** `query-transactions`: only each id is read, and whether there is more. */
const asQueryAnswer = asObject({
  transactions: asArray(asObject({ txid: asString })),
  cursor: asOptional(asString)
})
const asSummaryAnswer = asObject({ count: asNumber })

/** How many transactions a page holds when `cliQueryAgrees` pages. */
const QUERY_PAGE = 2

/** A chain's own asset, without which a query counts token transfers too. */
const MAIN_ASSET = '--token-id=null'

/**
 * Checks that the account-wide commands answer the wallet's `count`
 * transactions of its main asset: `summarize-transactions`,
 * `query-transactions` in one page, and in pages of two with none twice.
 *
 * It pages by the cursor each page answers, until one answers none. A cursor
 * holds a real transaction's id, so no failure quotes one, and the runner
 * withholds the value of `--after` from cli.log.
 */
export async function cliQueryAgrees(
  ctx: EdgeE2eContext,
  walletId: string,
  count: number
): Promise<void> {
  const scope = [`--wallet-id=${walletId}`, MAIN_ASSET]
  const differs = (command: string, got: number): CheckpointFailure =>
    new CheckpointFailure(
      `edge-cli ${command} answered ${got} transactions, not the wallet's ${count}`
    )

  const summary = await cliOkWithheld(
    ctx,
    ['summarize-transactions', ...scope],
    asSummaryAnswer
  )
  if (summary.count !== count)
    throw differs('summarize-transactions', summary.count)

  const whole = await cliOkWithheld(
    ctx,
    // One more than it should answer, since the default is 50:
    ['query-transactions', ...scope, `--limit=${count + 1}`],
    asQueryAnswer
  )
  const ids = whole.transactions.map(({ txid }) => txid)
  if (ids.length !== count) throw differs('query-transactions', ids.length)

  const paged: string[] = []
  let cursor: string | undefined
  let pages = 0
  // One page too many is enough to tell that they do not end:
  do {
    const page = await cliOkWithheld(
      ctx,
      [
        'query-transactions',
        ...scope,
        `--limit=${QUERY_PAGE}`,
        ...(cursor == null ? [] : [`--after=${cursor}`])
      ],
      asQueryAnswer
    )
    paged.push(...page.transactions.map(({ txid }) => txid))
    cursor = page.cursor
    ++pages
  } while (cursor != null && pages <= count / QUERY_PAGE)
  if (
    cursor != null ||
    paged.length !== count ||
    paged.some((txid, at) => txid !== ids[at])
  )
    throw new CheckpointFailure(
      `edge-cli query-transactions in pages of ${QUERY_PAGE} answered ${
        paged.length
      } transactions, ${
        new Set(paged).size
      } of them different, not the same ${count} in the same order${
        cursor == null ? '' : ', and did not end'
      }`
    )
}

/**
 * Checks that a search over the whole account finds the one transaction
 * `txid`. A failure says how many it found, and never which.
 */
export async function cliQueryFindsOnly(
  ctx: EdgeE2eContext,
  search: string,
  txid: string
): Promise<void> {
  const { transactions } = await cliOkWithheld(
    ctx,
    ['query-transactions', `--search-string=${search}`],
    asQueryAnswer
  )
  if (transactions.length === 1 && transactions[0].txid === txid) return
  throw new CheckpointFailure(
    `edge-cli query-transactions found ${
      transactions.length
    } transactions for "${search}", ${
      transactions.some(tx => tx.txid === txid) ? 'with' : 'without'
    } the one that has it, not that one alone`
  )
}
