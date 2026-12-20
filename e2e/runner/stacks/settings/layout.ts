// Where things live on a stack machine. One place, so the image script, the
// deploy script, the units and the control server's config agree.

import type { ServerName } from '../stackServers'

export const SRV = '/srv/edge-e2e'
export const ETC = '/etc/edge-e2e'
export const LOGS = '/var/log/edge-e2e'
export const CADDY_ACCESS_LOG = '/var/log/caddy/edge-e2e-access.log'
export const CERT_DIR = '/etc/caddy/edge-e2e'
export const NODE_ROOT = '/opt/edge-e2e/node'
export const SERVICE_USER = 'edge'
export const COUCH_PORT = 5984
export const CONTROL_PORT = 8090
/** RabbitMQ, the push server's broker, on loopback alone. */
export const RABBIT_PORT = 5672

export const serverDir = (name: ServerName): string => `${SRV}/${name}`
export const commitFile = (name: ServerName): string =>
  `${SRV}/${name}/.e2e-commit`
/** A unit's short name: a server, `control`, or `<server>-<daemon>`. */
export type UnitName = ServerName | 'control' | `${ServerName}-${string}`
export const unitOf = (name: UnitName): string => `edge-e2e-${name}`
export const logOf = (name: UnitName): string => `${LOGS}/${unitOf(name)}.log`
export const nodeBin = (major: string): string =>
  `${NODE_ROOT}/${major}/bin/node`
export const CONTROL_DIR = `${SRV}/control`
export const CONTROL_ENTRY = `${CONTROL_DIR}/e2e/stack/server.js`
export const WORLDS_DIR = `${SRV}/worlds`
export const CONTROL_CONFIG = `${ETC}/control.json`
/** The stack's handle (its StackRecord), written last, once the stack is healthy. */
export const HANDLE_FILE = `${ETC}/handle.json`
/** Caddy's `:80` site serves ACME HTTP-01 challenge files from here. */
export const ACME_DIR = '/var/lib/edge-e2e/acme'
export const challengeFile = (token: string): string =>
  `${ACME_DIR}/.well-known/acme-challenge/${token}`
