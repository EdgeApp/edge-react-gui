import {
  asArray,
  asBoolean,
  asEither,
  asMaybe,
  asNull,
  asObject,
  asOptional,
  asString,
  type Cleaner
} from 'cleaners'

import type { CliOptions, CliResult } from '../core/cliCalls'
import type { EdgeE2eContext, WorldAccount } from '../core/context'
import { CheckpointFailure, HarnessError } from '../core/result'

/**
 * The CLI's exit codes that are not the product's failure: bad arguments
 * (the spec's), and a stack or engine that did not answer.
 */
const NOT_THE_PRODUCT: Record<number, string> = {
  2: 'a usage error',
  6: 'a network error',
  7: 'an engine that did not answer'
}

/**
 * What a failed call said: the message of the CLI's error envelope, which it
 * prints to stderr as pretty JSON, else the first line of its output.
 */
export function cliSaid(answer: CliResult): string {
  const envelope = asMaybe(
    asObject({ error: asObject({ code: asString, message: asString }) })
  )(parseObject(answer.stderr) ?? parseObject(answer.stdout))
  if (envelope != null)
    return `${envelope.error.code}: ${envelope.error.message}`
  return `${answer.stdout}\n${answer.stderr}`.trim().split('\n')[0]
}

function parseObject(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{')) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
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
        `${command} answered an unexpected shape: ${String(
          (error as Error)?.message ?? error
        )}`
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

const asMaybeString = asEither(asString, asNull)

/** `wait-for-all-wallets`: the wallets no plugin could load. */
const asWaitAnswer = asObject({
  unloadedWallets: asArray(
    asObject({
      pluginId: asMaybeString,
      walletType: asMaybeString,
      pluginRegistered: asOptional(asBoolean, true)
    })
  )
})

/** `currency-wallets`: the loaded wallets. */
const asWalletsAnswer = asObject({
  currencyWallets: asArray(asObject({ name: asMaybeString }))
})

/** The names of the signed-in account's wallets, once every one has loaded. */
export async function cliWalletNames(ctx: EdgeE2eContext): Promise<string[]> {
  const loaded = await cliOk(ctx, ['wait-for-all-wallets'], asWaitAnswer)
  const name = (wallet: {
    pluginId: string | null
    walletType: string | null
  }): string => wallet.pluginId ?? wallet.walletType ?? 'unknown'
  // No plugin for the wallet type: the CLI's plugins come from the
  // checkout's config.json, so that is the setup, not the app.
  const unplugged = loaded.unloadedWallets.filter(
    wallet => !wallet.pluginRegistered
  )
  if (unplugged.length > 0)
    throw new HarnessError(
      `edge-cli has no plugin for the ${unplugged
        .map(name)
        .join(
          ', '
        )} wallets: turn them on in this checkout's config.json corePlugins`
    )
  if (loaded.unloadedWallets.length > 0)
    throw new CheckpointFailure(
      `edge-cli could not load ${loaded.unloadedWallets
        .map(name)
        .join(', ')} wallets`
    )
  const listed = await cliOk(ctx, ['currency-wallets'], asWalletsAnswer)
  return listed.currencyWallets.map(wallet => wallet.name ?? '')
}
