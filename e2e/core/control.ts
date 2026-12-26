import type { CaptchaMode } from '../stack/captcha'
import type { CoinrankInput } from '../stack/coinrank'
import type { CouchDoc } from '../stack/couch'
import type { FixedRates } from '../stack/fixedRates'
import type { WorldFiles } from '../stack/world'

export type { CaptchaMode } from '../stack/captcha'
export type { CoinrankInput } from '../stack/coinrank'
export type { FixedRates } from '../stack/fixedRates'

export type StackService = 'login' | 'sync' | 'info' | 'control'
/** Hosts a stack from before the rates, push, referral and logs servers lacks. */
export type NewerStackService = 'rates' | 'push' | 'referral' | 'logs'

/**
 * A running stack, as the runner hands it over. `world build|verify --stack`
 * reads it from a file: this object, or a ledger holding it under `stack`.
 */
export interface StackHandle {
  name: string
  hosts: Record<StackService, string> &
    Partial<Record<NewerStackService, string>>
  control: { url: string; token: string }
  commits: Record<string, string>
}

export interface ControlHealth {
  active: boolean
  units: Record<string, { unit: string; state: string; commit?: string }>
}

export interface ServerLogPage {
  unit: string
  from: number
  to: number
  truncated?: boolean
  text: string
}

/** The stack's control server failed or could not be reached: the stack's fault, not the app's. */
export class ControlError extends Error {
  constructor(message?: string) {
    super(message)
    this.name = 'ControlError'
  }
}

/** The control server's routes, for worlds, the harness and its checkpoints. */
export interface ControlClient {
  health: () => Promise<ControlHealth>
  /** Restores a world from the stack's copy, or from `files` when given. */
  restoreWorld: (
    world: string,
    files?: WorldFiles
  ) => Promise<{ restored: Record<string, number> }>
  find: (db: string, selector: object) => Promise<CouchDoc[]>
  /**
   * Writes documents into a stack database (not a system one, and not
   * `db_api_keys`, which holds a delivering stack's Firebase sender),
   * replacing any with the same `_id`, as a test seeds what a server reads.
   */
  putDocs: (db: string, docs: CouchDoc[]) => Promise<void>
  /** Deletes documents by id; an id the database does not hold is passed over. */
  removeDocs: (db: string, ids: string[]) => Promise<void>
  createApiKey: (key: {
    apiKey: string
    apiSecret: string
    flags?: object
  }) => Promise<void>
  deleteApiKey: (apiKey: string) => Promise<void>
  /** From a byte offset, or `'end'` for only the current end offset. */
  serverLog: (unit: string, since?: number | 'end') => Promise<ServerLogPage>
  /**
   * Sets the stack's fixed rates and waits for the rates server to restart;
   * `null` puts the stack's own back.
   */
  setFixedRates: (fixedRates: FixedRates | null) => Promise<void>
  /**
   * Sets the coinrank the rates server answers (USD prices; other fiats
   * convert through the fixed rates); `null` puts the stack's own back.
   */
  setCoinrank: (coinrank: CoinrankInput | null) => Promise<void>
  /**
   * Puts the login server in a CAPTCHA mode and waits for it to restart, so
   * call it before driving the app; `'off'` is the stack's own. Call it
   * inside the `try` whose `finally` sets `'off'`: one that rejects may
   * already have set the mode.
   */
  captcha: (mode: CaptchaMode) => Promise<void>
  /** Sends a push to a login (base64) through the stack's push server. */
  notifyPush: (push: {
    loginId: string
    title: string
    body: string
  }) => Promise<{ status: number }>
}

function asRecord(raw: unknown, what: string): Record<string, unknown> {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError(`${what} must be an object`)
  }
  return raw as Record<string, unknown>
}

function asText(raw: unknown, what: string): string {
  if (typeof raw !== 'string' || raw === '') {
    throw new TypeError(`${what} must be a non-empty string`)
  }
  return raw
}

/** A full https URL, such as `https://login.p01.edgetest.co`. */
function asUrl(raw: unknown, what: string): string {
  const text = asText(raw, what)
  if (!/^https:\/\/[^/\s]+/.test(text)) {
    throw new TypeError(`${what} must be an https URL`)
  }
  return text
}

function optionalHost(
  hosts: Record<string, unknown>,
  service: NewerStackService
): Partial<Record<NewerStackService, string>> {
  const raw = hosts[service]
  return raw == null ? {} : { [service]: asUrl(raw, `stack.hosts.${service}`) }
}

/** The handle in a parsed file: the file itself, or a ledger's `stack`. */
export function unwrapStack(raw: unknown): Record<string, unknown> {
  const outer = asRecord(raw, 'stack handle')
  return asRecord(outer.stack ?? outer, 'stack handle')
}

export function asStackHandle(raw: unknown): StackHandle {
  const stack = unwrapStack(raw)
  const hosts = asRecord(stack.hosts, 'stack.hosts')
  const control = asRecord(stack.control, 'stack.control')
  return {
    name: asText(stack.name, 'stack.name'),
    hosts: {
      login: asUrl(hosts.login, 'stack.hosts.login'),
      sync: asUrl(hosts.sync, 'stack.hosts.sync'),
      info: asUrl(hosts.info, 'stack.hosts.info'),
      control: asUrl(hosts.control, 'stack.hosts.control'),
      ...optionalHost(hosts, 'rates'),
      ...optionalHost(hosts, 'push'),
      ...optionalHost(hosts, 'referral'),
      ...optionalHost(hosts, 'logs')
    },
    control: {
      url: asText(control.url, 'stack.control.url'),
      token: asText(control.token, 'stack.control.token')
    },
    commits: (stack.commits ?? {}) as Record<string, string>
  }
}

export function makeControlClient(
  control: StackHandle['control'],
  fetchImpl: typeof fetch = fetch
): ControlClient {
  const base = control.url.replace(/\/$/, '')

  async function call<T>(
    method: string,
    path: string,
    body?: unknown
  ): Promise<T> {
    // The path only in messages: short, and never a query.
    const where = `Control ${method} ${path.split('?')[0]}`
    let response: Response
    let text: string
    try {
      response = await fetchImpl(base + path, {
        method,
        headers: {
          authorization: `Bearer ${control.token}`,
          'content-type': 'application/json'
        },
        body: body == null ? undefined : JSON.stringify(body)
      })
      text = await response.text()
    } catch (error: unknown) {
      throw new ControlError(`${where}: ${String(error)}`)
    }
    if (!response.ok) {
      throw new ControlError(`${where}: ${response.status} ${text}`)
    }
    try {
      return JSON.parse(text) as T
    } catch {
      throw new ControlError(`${where}: the reply is not JSON`)
    }
  }

  return {
    health: async () => await call<ControlHealth>('GET', '/health'),
    restoreWorld: async (world, files) =>
      await call<{ restored: Record<string, number> }>(
        'POST',
        '/world/restore',
        {
          world,
          files
        }
      ),
    find: async (db, selector) =>
      (
        await call<{ docs: CouchDoc[] }>('POST', '/couch/find', {
          db,
          selector
        })
      ).docs,
    putDocs: async (db, docs) => {
      await call<unknown>('POST', '/couch/docs', { db, docs })
    },
    removeDocs: async (db, ids) => {
      await call<unknown>('POST', '/couch/remove', { db, ids })
    },
    createApiKey: async key => {
      await call<unknown>('POST', '/login/api-keys', key)
    },
    deleteApiKey: async apiKey => {
      await call<unknown>(
        'DELETE',
        `/login/api-keys/${encodeURIComponent(apiKey)}`
      )
    },
    serverLog: async (unit, since = 0) =>
      await call<ServerLogPage>(
        'GET',
        `/server-log?unit=${encodeURIComponent(unit)}&since=${since}`
      ),
    setFixedRates: async fixedRates => {
      await call<unknown>('POST', '/rates/fixed', { fixedRates })
    },
    setCoinrank: async coinrank => {
      await call<unknown>('POST', '/rates/coinrank', { coinrank })
    },
    captcha: async mode => {
      await call<unknown>('POST', '/login/captcha', { mode })
    },
    notifyPush: async push =>
      await call<{ status: number }>('POST', '/push/notify', push)
  }
}
