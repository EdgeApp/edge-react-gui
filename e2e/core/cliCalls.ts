import { GLOBAL_FLAGS, matchFlag } from '../../src/cli/flagTable'
import {
  FROM_ENV,
  keyMaterialEnvFor,
  SECRET_FLAG_ENV,
  WRITE_CREDENTIAL_ENV
} from '../../src/cli/secretFlags'
import { HarnessError } from './result'

/**
 * What one CLI call answered. `json` is its stdout parsed, when that is a
 * JSON object or array. `killed` is set when the runner ended the call at
 * its time limit.
 */
export interface CliResult {
  code: number
  stdout: string
  stderr: string
  killed?: boolean
  json?: unknown
}

export interface CliOptions {
  /**
   * `EDGE_CLI_*` variables for this call. A password, PIN or key goes here
   * (`EDGE_CLI_PASSWORD`, `EDGE_CLI_PIN`, …), never in the arguments.
   */
  env?: Record<string, string>
}

/**
 * The runner's side of `ctx.cli`: runs the checkout's built CLI against the
 * run's stack, with its own data directory and the stack's `cli` key.
 */
export interface CliRunner {
  run: (
    args: string[],
    env: Record<string, string>
  ) => Promise<Omit<CliResult, 'json'>>
}

/**
 * Secret flags, taken from the CLI's own tables so a flag added there is
 * refused here too: every credential flag, every write-side credential, and
 * `--session`, whose id is the bearer credential of the engine's routes.
 */
const SECRET_FLAGS = new Set([
  ...Object.keys(SECRET_FLAG_ENV),
  ...Object.values(WRITE_CREDENTIAL_ENV).flatMap(flags => Object.keys(flags)),
  'session'
])

/**
 * `--api-key` (`-k`): no command takes it, and nothing remembers its value,
 * so the key would reach `ps` and cli.log's command line. The key is the
 * runner's to choose (the stack's `cli` key), so it has a refusal of its own.
 */
const API_KEY_FLAG = 'api-key'
const API_KEY_REFUSAL =
  "ctx.cli: --api-key is the runner's: every session signs with the stack's cli key"

/**
 * `--out` writes a file wherever it points, outside the run directory, the
 * only place a scenario writes.
 */
const REFUSED_COMMAND_FLAGS = new Set(['out'])

/**
 * Commands that print an account's or a wallet's keys, or the PIN: their
 * answers would reach cli.log. `get-wallet-info` answers the wallet's `keys`
 * object, and `admin-repo-get` a repo's decrypted text, which for a wallet
 * repo is its keys. `enable-otp` is left out on purpose, though it prints the
 * key `otp-key` does: a scenario needs the backup code it answers, and the
 * runner hides that value in everything it writes.
 */
export const KEY_EXPORT_COMMANDS = new Set([
  'all-keys',
  'get-display-private-key',
  'get-raw-private-key',
  'get-login-key',
  'otp-key',
  'get-wallet-info',
  'get-pin',
  'admin-repo-get'
])

/**
 * The CLI's commands that broadcast a transaction, and the two that only
 * build one, `sweep-private-keys` and `accelerate`, since a spec has no use
 * for either but to send it. Those that build or sign any other,
 * `make-spend` and `sign-tx`, send nothing without `broadcast-tx`.
 */
export const SPEND_COMMANDS = new Set([
  'spend',
  'spend-max',
  'sweep-private-keys',
  'approve-swap-quote',
  'broadcast-tx',
  'accelerate',
  'split'
])

/**
 * Commands whose positional is a repo's sync key, which would reach `ps` and
 * cli.log's command line (`admin-repo-get` is refused above as well).
 */
const SYNC_KEY_COMMANDS = new Set([
  'admin-repo-get',
  'admin-repo-list',
  'admin-repo-set',
  'admin-repo-delete',
  'admin-sync-repo'
])

/**
 * Variables that would change the key the CLI signs with, which is the
 * runner's to choose: the engine reads `EDGE_CLI_API_KEY` as `-k`, and
 * `EDGE_CLI_FORCE_KEYS_JSON` decides the signer outside `--stack`.
 */
const RUNNER_ENV = ['EDGE_CLI_API_KEY', 'EDGE_CLI_FORCE_KEYS_JSON']

/**
 * Why a call's arguments or variables are refused, or undefined.
 *
 * The first argument must be a command: the global flags (the servers, the
 * data directory, the key, the app id that picks a second engine) go before
 * it, so none can be passed. Commands that print keys or the PIN, and
 * those that take a sync key on their command line, are refused. After the
 * command, secret flags are refused, and so are every single-dash argument
 * and every flag with a capital letter, which the CLI takes none of and
 * would echo; a flag that carries key material on this command
 * (`KEY_MATERIAL_ENV`, per command: `--spend-info` is key material on
 * `sweep-private-keys` and an ordinary spend elsewhere) is accepted only as
 * `@env`, which reads the call's `EDGE_CLI_*` variable; and `--out` is
 * refused.
 */
export function cliCallProblem(
  args: string[],
  env: Record<string, string>
): string | undefined {
  for (const arg of args) {
    if (typeof arg !== 'string')
      return `ctx.cli: ${String(arg)} is not a string`
  }
  const [command, ...rest] = args
  if (command == null || !/^[a-z][a-z0-9-]*$/.test(command)) {
    // Never quoted: a misplaced flag may carry a secret.
    return `ctx.cli: the first argument must be a command, not ${
      command == null ? 'nothing' : command.startsWith('-') ? 'a flag' : 'that'
    }: the runner sets every global flag`
  }
  if (KEY_EXPORT_COMMANDS.has(command)) {
    return `ctx.cli: ${command} prints keys or the PIN, which would be logged`
  }
  if (SYNC_KEY_COMMANDS.has(command)) {
    return `ctx.cli: ${command} takes a sync key on its command line, which would be logged`
  }
  for (const [index, arg] of rest.entries()) {
    // A secret global flag's short spelling, bare or `-p=value`, by the
    // CLI's own matcher (never quoting the argument, which holds the value):
    const global = matchFlag(GLOBAL_FLAGS, arg)
    if (
      global?.short != null &&
      !arg.startsWith('--') &&
      global.long.slice(2) === API_KEY_FLAG
    ) {
      return API_KEY_REFUSAL
    }
    if (
      global?.short != null &&
      !arg.startsWith('--') &&
      SECRET_FLAGS.has(global.long.slice(2))
    ) {
      return `ctx.cli: ${global.short} is a secret flag: pass secrets as EDGE_CLI_* variables`
    }
    // No command takes a single-dash argument, so the CLI would only echo
    // it back in its usage error, as `-psecret` would be:
    if (/^-[^-]/.test(arg)) {
      return 'ctx.cli: a single-dash argument after the command is refused: the CLI takes none there, and would echo it'
    }
    if (!arg.startsWith('--')) continue
    const [flag, ...valueParts] = arg.slice(2).split('=')
    // No command declares a flag with a capital letter, and the lookups
    // below are lowercase, so a capitalised secret flag (`--Password=…`,
    // `--Import-Text=<seed>`) would slip past them onto the command line that
    // `ps` and cli.log show: refused here, unquoted, before those checks.
    if (flag !== flag.toLowerCase()) {
      return 'ctx.cli: a flag with a capital letter is refused: the CLI takes none, and its value would reach the logged command line'
    }
    if (flag === API_KEY_FLAG) return API_KEY_REFUSAL
    if (SECRET_FLAGS.has(flag)) {
      return `ctx.cli: --${flag} is a secret flag: pass secrets as EDGE_CLI_* variables`
    }
    // `--flag=value`, or `--flag value` as the CLI also takes it:
    const value = valueParts.length > 0 ? valueParts.join('=') : rest[index + 1]
    if (keyMaterialEnvFor(command, flag) != null && value !== FROM_ENV) {
      return `ctx.cli: --${flag} carries key material: give it as --${flag}=${FROM_ENV}, with the value in its EDGE_CLI_* variable`
    }
    if (REFUSED_COMMAND_FLAGS.has(flag)) {
      return `ctx.cli: --${flag} writes outside the run directory`
    }
  }
  for (const [name, value] of Object.entries(env)) {
    if (!/^EDGE_CLI_[A-Z0-9_]+$/.test(name) || RUNNER_ENV.includes(name)) {
      return `ctx.cli: ${name} is not an EDGE_CLI_* variable a scenario may set`
    }
    if (typeof value !== 'string') return `ctx.cli: ${name} is not a string`
  }
}

/** Stdout as JSON when it is an object or an array, else undefined. */
export function parseCliJson(stdout: string): unknown {
  const text = stdout.trim()
  if (!text.startsWith('{') && !text.startsWith('[')) return
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** One `ctx.cli` call: checks it, runs it, and logs its exit code. */
export async function callCli(
  runner: CliRunner,
  args: string[],
  opts: CliOptions,
  log: (line: string) => void
): Promise<CliResult> {
  const env = { ...(opts.env ?? {}) }
  const problem = cliCallProblem(args, env)
  if (problem != null) throw new HarnessError(problem)
  const answer = await runner.run([...args], env)
  log(
    `cli ${args[0]}: exit ${answer.code}${
      answer.killed === true ? ' (killed at its time limit)' : ''
    }`
  )
  const json = parseCliJson(answer.stdout)
  return json == null ? { ...answer } : { ...answer, json }
}
