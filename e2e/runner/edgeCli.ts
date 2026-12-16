// The checkout's own CLI for a scenario's `ctx.cli`, never one installed
// elsewhere:
//
//   - `buildEdgeCli` runs the checkout's `npm run build:cli` once, before the
//     run procures anything, and answers the bundle `lib/edgeCli.js`;
//   - `open` gives one scenario a session on its stack: a short private home
//     (the engine's socket lives under it, and macOS caps a socket's path at
//     104 bytes), a data directory, a `keys.json` holding the API-key
//     fixture's `cli` pair, which every stack registers, and a `config.json`
//     of the checkout's own `corePlugins`, `swapPlugins` and `BETA_FEATURES`.
//     A stack's info server gives every key an empty layer, so that file is
//     what turns on the plugins that need keys, as the app's does. Each call is
//     `node lib/edgeCli.js --stack <name> -d <data> …`, run with no other
//     variable of the runner's than PATH, so the work and tester keys never
//     reach it, and is written to `<runDir>/cli.log` through `hide`, with
//     each sessionId's token hidden too;
//   - `close` stops the session's engine and removes its home.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { HarnessFault } from './errors'
import type { Exec, ExecResult } from './exec'
import { hide } from './redact'
import type { ApiKeyPair } from './stacks/baseline'

/** How long the CLI's build may take. */
export const CLI_BUILD_MS = 5 * 60_000
/** How long one CLI call may take: a login or a sync waits on the stack. */
export const CLI_CALL_MS = 5 * 60_000

export interface CliSession {
  run: (
    args: string[],
    env: Record<string, string>
  ) => Promise<{ code: number; stdout: string; stderr: string }>
  close: () => Promise<void>
}

export interface EdgeCli {
  /** The built bundle, `<checkout>/lib/edgeCli.js`. */
  bundle: string
  /** The checkout's plugin settings for the CLI's `config.json`; empty when it has none. */
  appConfig: Record<string, unknown>
  open: (options: {
    stackName: string
    runDir: string
    key: ApiKeyPair
  }) => CliSession
}

export interface EdgeCliDeps {
  exec: Exec
  say: (line: string) => void
  /** Where a session's home goes; the OS temporary directory by default. */
  tmp?: string
  /** Ends a process by pid; `process.kill` by default. */
  kill?: (pid: number) => void
}

/** The last lines of a failed child's output, for its error. */
function tailOf(answer: ExecResult): string {
  const text = `${answer.stdout}\n${answer.stderr}`.trim().split('\n')
  return hide(text.slice(-12).join('\n'))
}

/** Builds the checkout's CLI and answers it; a failed build is a fault. */
export async function buildEdgeCli(
  checkout: string,
  deps: EdgeCliDeps
): Promise<EdgeCli> {
  deps.say('building the CLI from this checkout (npm run build:cli)')
  const built = await deps.exec('npm', ['run', '-s', 'build:cli'], {
    cwd: checkout,
    timeoutMs: CLI_BUILD_MS
  })
  const bundle = join(checkout, 'lib', 'edgeCli.js')
  if (built.code !== 0)
    throw new HarnessFault(
      `npm run build:cli failed (exit ${built.code}):\n${tailOf(built)}`
    )
  if (!existsSync(bundle))
    throw new HarnessFault(`npm run build:cli wrote no ${bundle}`)
  const appConfig = cliAppConfig(checkout)
  if (appConfig.corePlugins == null)
    deps.say(
      'the checkout has no config.json corePlugins: the CLI turns on only the plugins that need no keys'
    )
  return {
    bundle,
    appConfig,
    open: options => openSession(bundle, appConfig, options, deps)
  }
}

/**
 * The fields of the checkout's `config.json` the CLI reads (`appConfig.ts`):
 * which plugins it turns on, and with what. A missing or unreadable file
 * answers none.
 */
export function cliAppConfig(checkout: string): Record<string, unknown> {
  const file = join(checkout, 'config.json')
  if (!existsSync(file)) return {}
  let parsed: any
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
  const out: Record<string, unknown> = {}
  for (const field of ['corePlugins', 'swapPlugins', 'BETA_FEATURES']) {
    if (parsed?.[field] != null) out[field] = parsed[field]
  }
  return out
}

/**
 * A `sessionId` is the bearer credential of the engine's account routes, so
 * the transcript keeps only its prefix.
 */
export function hideSessions(text: string): string {
  return text.replace(/\bsess_[1-9A-HJ-NP-Za-km-z]+/g, 'sess_<hidden>')
}

/** The pids of the engines a session's home recorded in their `engine.json`. */
export function enginePids(home: string): number[] {
  const runs = join(home, '.edge-cli', 'run')
  if (!existsSync(runs)) return []
  const pids: number[] = []
  for (const profile of readdirSync(runs)) {
    const file = join(runs, profile, 'engine.json')
    if (!existsSync(file)) continue
    try {
      const pid = JSON.parse(readFileSync(file, 'utf8'))?.pid
      if (Number.isInteger(pid) && pid > 0) pids.push(pid)
    } catch {}
  }
  return pids
}

function openSession(
  bundle: string,
  appConfig: Record<string, unknown>,
  options: { stackName: string; runDir: string; key: ApiKeyPair },
  deps: EdgeCliDeps
): CliSession {
  const home = mkdtempSync(join(deps.tmp ?? tmpdir(), 'e2e-cli-'))
  const data = join(home, 'data')
  mkdirSync(data, { recursive: true, mode: 0o700 })
  writeFileSync(
    join(home, 'keys.json'),
    JSON.stringify({
      edgeApiKey: options.key.apiKey,
      edgeApiSecret: options.key.apiSecret
    }),
    { mode: 0o600 }
  )
  writeFileSync(join(home, 'config.json'), JSON.stringify(appConfig), {
    mode: 0o600
  })
  const log = join(options.runDir, 'cli.log')
  const transcript = (text: string): void => {
    appendFileSync(log, hideSessions(hide(text)))
  }
  const env = (extra: Record<string, string>): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    // The key comes from keys.json, so the native signer is not needed:
    EDGE_CLI_FORCE_KEYS_JSON: '1',
    ...extra
  })
  const call = async (
    args: string[],
    extra: Record<string, string>
  ): Promise<ExecResult> => {
    transcript(
      `$ edge-cli ${args.join(' ')}${
        Object.keys(extra).length > 0
          ? `   (with ${Object.keys(extra).sort().join(', ')})`
          : ''
      }\n`
    )
    const answer = await deps.exec(
      process.execPath,
      [bundle, '--stack', options.stackName, '-d', data, ...args],
      { cwd: home, env: env(extra), timeoutMs: CLI_CALL_MS }
    )
    transcript(
      `${answer.stdout}${answer.stderr === '' ? '' : answer.stderr}${
        answer.stdout.endsWith('\n') || answer.stdout === '' ? '' : '\n'
      }[exit ${answer.code}]\n\n`
    )
    return answer
  }

  let closed = false
  return {
    async run(args, extra) {
      if (closed) throw new HarnessFault('the CLI session is closed')
      const { code, stdout, stderr } = await call(args, extra)
      return { code, stdout, stderr }
    },
    async close() {
      if (closed) return
      closed = true
      if (enginePids(home).length > 0) {
        const stopped = await call(['engine-stop'], {})
        // An engine that did not stop on request is ended by its pid:
        if (stopped.code !== 0) {
          for (const pid of enginePids(home)) {
            try {
              ;(deps.kill ?? (p => process.kill(p)))(pid)
            } catch {}
          }
        }
      }
      rmSync(home, { recursive: true, force: true })
    }
  }
}
