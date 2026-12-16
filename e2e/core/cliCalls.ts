import { HarnessError } from './result'

/** What one CLI call answered. `json` is its stdout parsed, when that is JSON. */
export interface CliResult {
  code: number
  stdout: string
  stderr: string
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
  ) => Promise<{ code: number; stdout: string; stderr: string }>
}

/**
 * Flags the runner sets on every call (the servers, the data directory, the
 * key), and flags that would put a secret on the command line.
 */
const REFUSED_FLAGS = [
  '-t',
  '--test',
  '--fake',
  '--stack',
  '-d',
  '--directory',
  '-k',
  '--api-key',
  '-c',
  '--config',
  '-p',
  '--password',
  '--pin',
  '--login-key',
  '--otp-key',
  '--recovery-key',
  '--data-key'
]

/** Variables the runner sets itself. */
const RUNNER_ENV = ['EDGE_CLI_API_KEY', 'EDGE_CLI_FORCE_KEYS_JSON']

/** Why a call's arguments or variables are refused, or undefined. */
export function cliCallProblem(
  args: string[],
  env: Record<string, string>
): string | undefined {
  for (const arg of args) {
    if (typeof arg !== 'string')
      return `ctx.cli: ${String(arg)} is not a string`
    const flag = arg.split('=')[0]
    if (REFUSED_FLAGS.includes(flag)) {
      return `ctx.cli: ${flag} is the runner's to set, or a secret: pass secrets as EDGE_CLI_* variables`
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
  log(`cli ${args[0] ?? ''}: exit ${answer.code}`)
  const json = parseCliJson(answer.stdout)
  return json === undefined ? { ...answer } : { ...answer, json }
}
