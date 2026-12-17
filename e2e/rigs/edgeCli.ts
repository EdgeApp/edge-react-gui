import {
  asArray,
  asEither,
  asMaybe,
  asNull,
  asObject,
  asString,
  type Cleaner
} from 'cleaners'

import { EXIT } from '../../src/cli/client/exitCodes'
import { errorMessage } from '../../src/util/errorMessage'
import { type CliOptions, type CliResult, parseCliJson } from '../core/cliCalls'
import type { EdgeE2eContext, WorldAccount } from '../core/context'
import { CheckpointFailure, HarnessError } from '../core/result'

/**
 * The CLI's exit codes that are not the product's failure: bad arguments
 * (the spec's), and a stack or engine that did not answer.
 */
const NOT_THE_PRODUCT: Record<number, string> = {
  [EXIT.USAGE]: 'a usage error',
  [EXIT.NETWORK]: 'a network error',
  [EXIT.ENGINE]: 'an engine that did not answer'
}

/** The CLI's error envelope. */
const asErrorEnvelope = asMaybe(
  asObject({ error: asObject({ code: asString, message: asString }) })
)

/**
 * The JSON block stderr starts with, when it does: the CLI prints its error
 * envelope as pretty JSON, from a `{` line through the first `}` line, and
 * then, for a usage error, the command's usage.
 */
function leadingJson(stderr: string): unknown {
  const lines = stderr.trimStart().split('\n')
  if (lines[0]?.trimEnd() !== '{') return parseCliJson(stderr)
  const end = lines.findIndex(line => line.trimEnd() === '}')
  return end < 0 ? undefined : parseCliJson(lines.slice(0, end + 1).join('\n'))
}

/**
 * What a failed call said: the message of the CLI's error envelope, which it
 * prints at the start of stderr; else, for a crash, Node's `…Error: …`
 * line, which follows the frame and source lines it prints first; else the
 * first line of its output.
 */
export function cliSaid(answer: CliResult): string {
  const envelope = asErrorEnvelope(leadingJson(answer.stderr) ?? answer.json)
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
 * is the product's failure, as a checkpoint's is; but a call the runner
 * killed at its time limit, a usage error (the spec's arguments) and a
 * stack or engine that did not answer are harness errors.
 */
export async function cliOk<T>(
  ctx: EdgeE2eContext,
  args: string[],
  asAnswer: Cleaner<T>,
  opts?: CliOptions
): Promise<T> {
  const answer = await ctx.cli(args, opts)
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
  const said = cliSaid(answer)
  const detail = said === '' ? '' : `: ${said}`
  const notOurs = NOT_THE_PRODUCT[answer.code]
  if (notOurs != null)
    throw new HarnessError(
      `${command} exited ${answer.code}, ${notOurs}${detail}`
    )
  throw new CheckpointFailure(`${command} exited ${answer.code}${detail}`)
}

/** Signs the CLI in as a world's account, by its password. */
export async function cliSignIn(
  ctx: EdgeE2eContext,
  account: WorldAccount
): Promise<void> {
  await cliOk(
    ctx,
    ['login-with-password', `--username=${account.username}`],
    asObject({}),
    { env: { EDGE_CLI_PASSWORD: account.password } }
  )
}

/** Signs the CLI out of its session. */
export async function cliLogout(ctx: EdgeE2eContext): Promise<void> {
  await cliOk(ctx, ['logout'], asObject({}))
}

const asStringOrNull = asEither(asString, asNull)

/** A wallet `wait-for-all-wallets` says core built no API for. */
const asUnloadedWallet = asObject({
  pluginId: asStringOrNull,
  // '' when its key names no type:
  walletType: asString
})

/**
 * `wait-for-all-wallets`: the active wallets that did not load. A wallet
 * whose plugin is off is not among them (core leaves it out of the active
 * wallets), which is why the runner refuses a checkout with no corePlugins.
 */
const asWaitAnswer = asObject({ unloadedWallets: asArray(asUnloadedWallet) })

/** `currency-wallets`: the loaded wallets. */
const asWalletsAnswer = asObject({
  currencyWallets: asArray(asObject({ name: asStringOrNull }))
})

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
