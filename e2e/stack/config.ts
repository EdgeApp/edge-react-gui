import { readFileSync } from 'node:fs'

import { asCaptchaModes, type CaptchaModes } from './captcha.ts'
import { asCoinrank, type Coinrank } from './coinrank.ts'
import { asFixedRates, type FixedRates } from './fixedRates.ts'

/**
 * One server the stack runs as a systemd unit.
 * `commitFile` holds the commit the unit was built from, rewritten by
 * `stack up` whenever it rebuilds the server at another ref.
 */
export interface StackUnit {
  name: string
  unit: string
  logFile: string
  commitFile?: string
  /** The local port it serves HTTP on; a unit is ready once that answers. */
  port?: number
}

/**
 * The control server's settings, written by the runner's `stack up`
 * and named on the command line with `--config <file>`.
 */
export interface StackConfig {
  port: number
  /** The bearer token every route requires. */
  token: string
  /** CouchDB's URL, with its admin credentials. */
  couchUrl: string
  /** The directory holding one folder per world (`couch/<db>.jsonl`, `accounts.json`). */
  worldsDir: string
  units: StackUnit[]
  /** Caddy's access log, readable as the `caddy` unit's log. */
  accessLog?: string
  /** The rates server, whose fixed rates `POST /rates/fixed` sets. */
  rates?: StackRates
  /** The push server, which `POST /push/notify` sends through. */
  push?: StackPush
  /** The modes `POST /login/captcha` sets. A stack from before them has none. */
  captcha?: CaptchaModes
}

export interface StackRates {
  /** The rates server's `serverConfig.json`. */
  configFile: string
  /** Its systemd unit, restarted to read a new config. */
  unit: string
  /** The local port it answers on once restarted. */
  port: number
  /** The stack's own fixed rates, which `{ fixedRates: null }` puts back. */
  defaultFixedRates: FixedRates
  /**
   * The Redis the rates server reads coinrank from, and the stack's own
   * coinrank, written there as the control server starts and put back by
   * `{ coinrank: null }`. A stack from before coinrank has neither.
   */
  coinrank?: { redisUrl: string; defaultCoinrank: Coinrank }
}

export interface StackPush {
  /** The push server's loopback URL. */
  url: string
  /** The stack's admin key on it. Held only here, never in a handle or log. */
  adminKey: string
}

function asString(raw: unknown, name: string): string {
  if (typeof raw !== 'string' || raw === '') {
    throw new TypeError(`config: ${name} must be a non-empty string`)
  }
  return raw
}

function asOptionalString(raw: unknown, name: string): string | undefined {
  return raw == null ? undefined : asString(raw, name)
}

function asPort(raw: unknown, name: string): number {
  const port = asOptionalPort(raw, name)
  if (port == null)
    throw new TypeError(`config: ${name} must be a positive integer`)
  return port
}

function asOptionalRates(raw: unknown): StackRates | undefined {
  if (raw == null) return
  const obj = raw as Record<string, unknown>
  let defaultFixedRates: FixedRates
  try {
    defaultFixedRates = asFixedRates(
      obj.defaultFixedRates,
      'rates.defaultFixedRates'
    )
  } catch (error: unknown) {
    throw new TypeError(`config: ${(error as Error).message}`)
  }
  let coinrank: StackRates['coinrank']
  if (obj.redisUrl != null || obj.defaultCoinrank != null) {
    try {
      coinrank = {
        redisUrl: asString(obj.redisUrl, 'rates.redisUrl'),
        defaultCoinrank: asCoinrank(
          obj.defaultCoinrank,
          'rates.defaultCoinrank'
        )
      }
    } catch (error: unknown) {
      const { message } = error as Error
      throw new TypeError(
        message.startsWith('config: ') ? message : `config: ${message}`
      )
    }
  }
  return {
    configFile: asString(obj.configFile, 'rates.configFile'),
    unit: asString(obj.unit, 'rates.unit'),
    port: asPort(obj.port, 'rates.port'),
    defaultFixedRates,
    ...(coinrank == null ? {} : { coinrank })
  }
}

function asOptionalPush(raw: unknown): StackPush | undefined {
  if (raw == null) return
  const obj = raw as Record<string, unknown>
  return {
    url: asString(obj.url, 'push.url'),
    adminKey: asString(obj.adminKey, 'push.adminKey')
  }
}

function asOptionalCaptcha(raw: unknown): CaptchaModes | undefined {
  if (raw == null) return
  try {
    return asCaptchaModes(raw)
  } catch (error: unknown) {
    throw new TypeError(`config: ${(error as Error).message}`)
  }
}

function asOptionalPort(raw: unknown, name: string): number | undefined {
  if (raw == null) return
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
    throw new TypeError(`config: ${name} must be a positive integer`)
  }
  return raw
}

/** Checks a parsed config file, naming the first field that is wrong. */
export function asStackConfig(raw: unknown): StackConfig {
  if (raw == null || typeof raw !== 'object') {
    throw new TypeError('config: expected an object')
  }
  const obj = raw as Record<string, unknown>
  const { port, units } = obj
  if (typeof port !== 'number' || !Number.isInteger(port) || port <= 0) {
    throw new TypeError('config: port must be a positive integer')
  }
  if (!Array.isArray(units)) {
    throw new TypeError('config: units must be an array')
  }
  return {
    port,
    token: asString(obj.token, 'token'),
    couchUrl: asString(obj.couchUrl, 'couchUrl'),
    worldsDir: asString(obj.worldsDir, 'worldsDir'),
    accessLog: asOptionalString(obj.accessLog, 'accessLog'),
    rates: asOptionalRates(obj.rates),
    push: asOptionalPush(obj.push),
    captcha: asOptionalCaptcha(obj.captcha),
    units: units.map((unit: unknown, i): StackUnit => {
      const row = (unit ?? {}) as Record<string, unknown>
      return {
        name: asString(row.name, `units[${i}].name`),
        unit: asString(row.unit, `units[${i}].unit`),
        logFile: asString(row.logFile, `units[${i}].logFile`),
        commitFile: asOptionalString(row.commitFile, `units[${i}].commitFile`),
        port: asOptionalPort(row.port, `units[${i}].port`)
      }
    })
  }
}

export function loadStackConfig(path: string): StackConfig {
  return asStackConfig(JSON.parse(readFileSync(path, 'utf8')))
}
