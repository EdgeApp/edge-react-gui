// The runner machine's settings, `~/.config/edge-e2e/local.json` (or the
// file EDGE_E2E_CONFIG names). It holds no credentials and names no server of
// ours: the Mason target and both keys come from mason.ts, and the testing
// secrets from Mason (testingSecrets.ts). Unknown keys are ignored; a missing file
// means every default. A stack's handle copy and logs live under the cache
// root (`cacheRoot`), derived from HOME, not a setting.

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { Blocked } from './errors'

export interface RunnerConfig {
  deviceWaitMinutes: number
  buildTimeoutMinutes: number
  excludeDevices: string[]
  apps: Record<string, string>
  /** The Edge dev Space's public address (its key, bucket and region come from DEV_SPACE). */
  devSpace: { publicBase: string }
  /** The module cache. */
  cacheDir: string
  /** A stack's Mason TTL, in minutes (`stack up --ttl` overrides it). */
  stackTtlMinutes: number
  /** A stack machine's least cores and memory. */
  stackCores: number
  stackMemoryGb: number
  /** The window each device lease is taken for, and renewed to. */
  leaseSeconds: number
  /** Where each run's directory is made. */
  runsDir: string
  /** Builds downloaded from the builds server, one folder per build id. */
  buildsDir: string
  /**
   * Module → the git URL or path its cache clone fetches instead of
   * GitHub. Empty on a runner machine; a fake bench points the GUI at a
   * local repository so a run needs no network.
   */
  moduleRemotes: Record<string, string>
  /**
   * EVM plugin id → the two public RPC servers asked how many transactions a
   * secret world's wallet has sent, the second when the first fails
   * (spendReaders.ts).
   */
  evmRpcServers: Record<string, string[]>
}

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.HOME ?? homedir(), '.config', 'edge-e2e')
}

/** The runner's cache root, `~/.cache/edge-e2e`. */
export function cacheRoot(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.HOME ?? homedir(), '.cache', 'edge-e2e')
}

/** Where `stack handle` and `run --stack` copy a stack's handle, mode 0600. */
export const stackCacheDir = (env: NodeJS.ProcessEnv = process.env): string =>
  join(cacheRoot(env), 'stacks')

/** Where `stack down` copies a stack's logs back to. */
export const stackLogsDir = (env: NodeJS.ProcessEnv = process.env): string =>
  join(cacheRoot(env), 'stack-logs')

export function defaultConfig(
  env: NodeJS.ProcessEnv = process.env
): RunnerConfig {
  const root = cacheRoot(env)
  return {
    deviceWaitMinutes: 20,
    buildTimeoutMinutes: 90,
    excludeDevices: [],
    apps: {},
    devSpace: { publicBase: 'https://balls.edge.app' },
    cacheDir: join(root, 'modules'),
    stackTtlMinutes: 1440,
    stackCores: 4,
    stackMemoryGb: 8,
    leaseSeconds: 7200,
    runsDir: join(root, 'runs'),
    buildsDir: join(root, 'builds'),
    moduleRemotes: {},
    evmRpcServers: {
      ethereum: [
        'https://ethereum-rpc.publicnode.com',
        'https://cloudflare-eth.com'
      ],
      base: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org']
    }
  }
}

/** The settings file's path. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.EDGE_E2E_CONFIG ?? join(configDir(env), 'local.json')
}

/** Reads the settings, filling defaults. Bad JSON blocks, naming the file. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): RunnerConfig {
  return readConfigFile(env)
}

function readConfigFile(env: NodeJS.ProcessEnv): RunnerConfig {
  const path = configPath(env)
  const defaults = defaultConfig(env)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    return defaults
  }
  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    // Not the parser's message: it quotes the text around the bad token,
    // which may be an RPC server's URL with a key in its path.
    throw new Blocked(`${path} is not valid JSON`)
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Blocked(`${path} must hold a JSON object`)
  }
  const out: any = { ...defaults }
  for (const key of Object.keys(defaults) as Array<keyof RunnerConfig>) {
    if (parsed[key] === undefined) continue
    const fallback: any = defaults[key]
    out[key] =
      fallback != null &&
      typeof fallback === 'object' &&
      !Array.isArray(fallback)
        ? { ...fallback, ...parsed[key] }
        : parsed[key]
  }
  const excludeDevices: unknown = out.excludeDevices
  if (
    !Array.isArray(excludeDevices) ||
    excludeDevices.some((id: unknown) => typeof id !== 'string')
  ) {
    throw new Blocked(`${path}: excludeDevices must be a list of device ids`)
  }
  if (!(Number(out.leaseSeconds) >= 60)) {
    throw new Blocked(`${path}: leaseSeconds must be at least 60`)
  }
  for (const key of ['stackTtlMinutes', 'stackCores', 'stackMemoryGb']) {
    if (!(Number.isInteger(out[key]) && out[key] >= 1))
      throw new Blocked(`${path}: ${key} must be a whole number above 0`)
  }
  const { evmRpcServers } = parsed
  if (
    evmRpcServers !== undefined &&
    (evmRpcServers == null ||
      typeof evmRpcServers !== 'object' ||
      Array.isArray(evmRpcServers))
  ) {
    throw new Blocked(`${path}: evmRpcServers must map plugin ids to servers`)
  }
  for (const [pluginId, servers] of Object.entries(out.evmRpcServers)) {
    if (!isServerPair(servers)) {
      // The value is not quoted, since a URL may hold a key:
      throw new Blocked(
        `${path}: evmRpcServers.${pluginId} must be two https URLs on different hosts, with no user, query or fragment`
      )
    }
  }
  return out
}

/**
 * Two `https` URLs on different hosts, with no user, query or fragment. A key
 * in the path is not seen, so nothing may print more of one than its host.
 */
function isServerPair(raw: unknown): boolean {
  if (!Array.isArray(raw) || raw.length !== 2) return false
  const hosts = raw.map(text => {
    if (typeof text !== 'string' || /[?#@]/.test(text)) return undefined
    try {
      const { host, protocol } = new URL(text)
      return protocol === 'https:' ? host : undefined
    } catch {
      return undefined
    }
  })
  return hosts.every(host => host != null) && hosts[0] !== hosts[1]
}
