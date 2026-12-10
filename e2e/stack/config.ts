import { readFileSync } from 'node:fs'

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
