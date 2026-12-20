// The runner's client of a stack's control server (edge-react-gui
// e2e/stack/, behind `control.<name>.edgetest.co` and a per-stack bearer
// token): health, fixture-key registration, world restore and capture, and a
// login's IP validation.

import { withoutCredentials } from '../../core/worlds'
import type { WorldAccount, WorldFiles } from '../../stack/world'

export interface ControlTarget {
  url: string
  token: string
}

export interface UnitHealth {
  unit: string
  state: string
  commit?: string
}

export interface Health {
  active: boolean
  units: Record<string, UnitHealth>
}

export interface ControlClient {
  health: () => Promise<Health>
  registerKey: (key: {
    apiKey: string
    apiSecret: string
    appId?: string
    flags?: object
  }) => Promise<unknown>
  /** Restores a world from the stack's copy, or from `files` when given. */
  restoreWorld: (world: string, files?: WorldFiles) => Promise<unknown>
  /** Every document the accounts own, by database. */
  captureWorld: (
    accounts: Array<Pick<WorldAccount, 'loginId' | 'loginIds' | 'repos'>>
  ) => Promise<{ couch: WorldFiles['couch'] }>
  /**
   * Has the login server let a login (base64) in from any IP, or challenge
   * its next password login from a new device.
   */
  ipValidation: (
    loginId: string,
    mode: 'bypass' | 'enforce'
  ) => Promise<unknown>
}

export function controlClient(
  target: ControlTarget,
  fetchFn: typeof fetch = fetch
): ControlClient {
  const call = async (
    method: string,
    path: string,
    body?: unknown
  ): Promise<any> => {
    const response = await fetchFn(`${target.url.replace(/\/$/, '')}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${target.token}`,
        ...(body == null ? {} : { 'content-type': 'application/json' })
      },
      body: body == null ? undefined : JSON.stringify(body)
    })
    const text = await response.text()
    if (!response.ok) {
      throw new Error(
        `the control server answered ${method} ${path} with ${
          response.status
        }: ${text.slice(0, 200)}`
      )
    }
    return text === '' ? {} : JSON.parse(text)
  }
  return {
    health: async () => await call('GET', '/health'),
    registerKey: async key => await call('POST', '/login/api-keys', key),
    restoreWorld: async (world, files) =>
      await call('POST', '/world/restore', { world, files }),
    captureWorld: async accounts =>
      await call('POST', '/world/capture', { accounts }),
    ipValidation: async (loginId, mode) =>
      await call('POST', '/login/ipValidation', { loginId, mode })
  }
}

/**
 * Answers the first of the servers that does not answer through its HTTPS
 * host yet, or undefined when all do. A unit systemd calls active may still
 * be starting (a key route restarts login and info), and Caddy then answers
 * 502, 503 or 504.
 */
export async function notAnswering(
  hosts: string[],
  fetchFn: typeof fetch = fetch
): Promise<string | undefined> {
  for (const host of hosts) {
    try {
      const response = await fetchFn(`${host.replace(/\/$/, '')}/`)
      await response.arrayBuffer()
      if ([502, 503, 504].includes(response.status))
        return `${host} answers ${response.status}`
    } catch (error) {
      return `${host}: ${(error as Error).message}`
    }
  }
  return undefined
}

/**
 * Polls /health until every unit is active and, when `hosts` are given,
 * until each of them answers through Caddy. Answers the last /health reply.
 */
export async function waitHealthy(
  client: ControlClient,
  options: {
    tries: number
    pause: () => Promise<void>
    hosts?: string[]
    fetchFn?: typeof fetch
  }
): Promise<Health> {
  let last: unknown
  for (let i = 0; i < options.tries; ++i) {
    try {
      const health = await client.health()
      const active =
        health.active &&
        Object.values(health.units ?? {}).every(unit => unit.state === 'active')
      const silent = active
        ? await notAnswering(options.hosts ?? [], options.fetchFn)
        : undefined
      if (active && silent == null) return health
      last = silent ?? health
    } catch (error) {
      last = (error as Error).message
    }
    await options.pause()
  }
  throw new Error(
    `the stack never became healthy: ${
      typeof last === 'string' ? last : JSON.stringify(last)
    }`
  )
}

/**
 * Restores each world a scenario declares, in order: a secret one from
 * `secret`, sent without its credentials, and any other from the stack's copy.
 */
export async function restoreWorlds(
  client: ControlClient,
  worlds: string[],
  say: (line: string) => void,
  secret: Record<string, WorldFiles> = {}
): Promise<void> {
  for (const world of worlds) {
    const files = secret[world]
    await client.restoreWorld(
      world,
      files == null ? undefined : withoutCredentials(files)
    )
    say(`Restored the world ${world}.`)
  }
}
