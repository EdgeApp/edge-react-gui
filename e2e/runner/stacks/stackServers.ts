// The stack's servers: `servers.json`, read and checked.

import serversJson from './servers.json'

export type ServerName =
  | 'login'
  | 'sync'
  | 'info'
  | 'change'
  | 'rates'
  | 'push'
  | 'referral'
  | 'logs'
export const SERVER_NAMES: ServerName[] = [
  'login',
  'sync',
  'info',
  'change',
  'rates',
  'push',
  'referral',
  'logs'
]

/** A process a server runs beside its HTTP server, as its own unit. */
export interface ServerDaemon {
  /** `[a-z-]+`, unique within its server; the unit is `edge-e2e-<server>-<name>`. */
  name: string
  /** Its node entry, relative to the server's directory. */
  main: string
}

export interface ServerSpec {
  module: string
  commit: string
  port: number
  install: string
  build: string
  main: string
  databases: string[]
  node?: string
  /** A node entry run as the unit's ExecStartPre (a database setup). */
  pre?: string
  /** Processes run beside the server, each its own unit. */
  daemons?: ServerDaemon[]
  /** Extra systemd units the server starts after (and wants). */
  after?: string[]
}

const DAEMON_NAME = /^[a-z-]+$/

export type Servers = Record<ServerName, ServerSpec>

/** The pinned servers. */
export function pinnedServers(json: any = serversJson): Servers {
  const out: any = {}
  for (const name of SERVER_NAMES) {
    const spec = json[name]
    if (spec == null) throw new Error(`servers.json has no ${name} server`)
    if (!/^[0-9a-f]{40}$/.test(spec.commit))
      throw new Error(`servers.json: ${name}'s commit must be a full sha`)
    checkDaemons(name, spec.daemons ?? [])
    out[name] = spec
  }
  checkDatabases(out)
  return out
}

/** Refuses a daemon name outside `[a-z-]+`, or one used twice in a server. */
function checkDaemons(server: string, daemons: ServerDaemon[]): void {
  const seen = new Set<string>()
  for (const daemon of daemons) {
    if (typeof daemon?.name !== 'string' || !DAEMON_NAME.test(daemon.name))
      throw new Error(
        `servers.json: ${server}'s daemon ${String(
          daemon?.name
        )} must be named [a-z-]+`
      )
    if (seen.has(daemon.name))
      throw new Error(
        `servers.json: ${server} names the daemon ${daemon.name} twice`
      )
    seen.add(daemon.name)
  }
}

/** The module name to server name map, for `--with`. */
export function serverOfModule(
  servers: Servers,
  module: string
): ServerName | undefined {
  return SERVER_NAMES.find(name => servers[name].module === module)
}

function overlaps(a: string, b: string): boolean {
  const prefixA = a.endsWith('*') ? a.slice(0, -1) : undefined
  const prefixB = b.endsWith('*') ? b.slice(0, -1) : undefined
  if (prefixA != null && prefixB != null)
    return prefixA.startsWith(prefixB) || prefixB.startsWith(prefixA)
  if (prefixA != null) return b.startsWith(prefixA)
  if (prefixB != null) return a.startsWith(prefixB)
  return a === b
}

/** Refuses two servers declaring the same database name. */
export function checkDatabases(
  servers: Record<string, { databases: string[] }>
): void {
  const names = Object.keys(servers)
  for (let i = 0; i < names.length; ++i) {
    for (let j = i + 1; j < names.length; ++j) {
      for (const a of servers[names[i]].databases) {
        for (const b of servers[names[j]].databases) {
          if (overlaps(a, b)) {
            throw new Error(
              `${names[i]} and ${names[j]} both declare the CouchDB database ${
                a === b ? a : `${a} / ${b}`
              }`
            )
          }
        }
      }
    }
  }
}

/** The Node major a server runs on. */
export const nodeOf = (spec: ServerSpec): string => spec.node ?? '24'
