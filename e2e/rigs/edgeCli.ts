import type { CliOptions } from '../core/cliCalls'
import type { EdgeE2eContext, WorldAccount } from '../core/context'
import { CheckpointFailure } from '../core/result'

/**
 * Runs a CLI call that must succeed and answer JSON, and answers that JSON.
 * The CLI is this checkout's own, so a call that fails is the product's
 * failure, as a checkpoint's is.
 */
export async function cliOk(
  ctx: EdgeE2eContext,
  args: string[],
  opts?: CliOptions
): Promise<any> {
  const answer = await ctx.cli(args, opts)
  if (answer.code === 0 && answer.json !== undefined) return answer.json
  const said = `${answer.stdout}\n${answer.stderr}`.trim().split('\n')[0]
  throw new CheckpointFailure(
    `edge-cli ${args[0] ?? ''} exited ${answer.code}${
      said === '' ? '' : `: ${said}`
    }`
  )
}

/** Signs the CLI in as a world's account, by its password. */
export async function cliSignIn(
  ctx: EdgeE2eContext,
  account: WorldAccount
): Promise<void> {
  await cliOk(ctx, ['login-with-password', `--username=${account.username}`], {
    env: { EDGE_CLI_PASSWORD: account.password }
  })
}

/** The names of the signed-in account's wallets, once every one has loaded. */
export async function cliWalletNames(ctx: EdgeE2eContext): Promise<string[]> {
  const loaded = await cliOk(ctx, ['wait-for-all-wallets'])
  if (
    Array.isArray(loaded?.unloadedWallets) &&
    loaded.unloadedWallets.length > 0
  )
    throw new CheckpointFailure(
      `edge-cli could not load ${loaded.unloadedWallets
        .map((wallet: { pluginId?: string }) => wallet.pluginId)
        .join(', ')} wallets`
    )
  const listed = await cliOk(ctx, ['currency-wallets'])
  return (listed?.currencyWallets ?? []).map(
    (wallet: { name?: string | null }) => wallet.name ?? ''
  )
}
