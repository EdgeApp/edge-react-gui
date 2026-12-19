// The machine-level files: the Caddyfiles, the systemd units, the init
// script Mason runs at creation (the firewall), and the control server's
// config.

import type { CaptchaModes } from '../../../stack/captcha'
import { type Coinrank, STACK_REDIS_URL } from '../coinrank'
import type { FixedRates } from '../fixedRates'
import { hostOf } from '../names'
import {
  nodeOf,
  SERVER_NAMES,
  type ServerDaemon,
  type ServerName,
  type Servers
} from '../stackServers'
import {
  ACME_DIR,
  CADDY_ACCESS_LOG,
  CERT_DIR,
  commitFile,
  CONTROL_CONFIG,
  CONTROL_DIR,
  CONTROL_ENTRY,
  CONTROL_PORT,
  ETC,
  logOf,
  nodeBin,
  serverDir,
  SERVICE_USER,
  type UnitName,
  unitOf,
  WORLDS_DIR
} from './layout'
import { couchUrl, loopbackOf, type StackSecrets } from './servers'

/** The `:80` site: ACME HTTP-01 challenge files, and nothing else. */
const challengeSite = `:80 {\n\troot * ${ACME_DIR}\n\tfile_server\n}\n`

/**
 * The Caddyfile `stack up` starts Caddy with before the deploy, while it
 * issues the stack's certificate: only the `:80` challenge site.
 */
export function bootstrapCaddyfileOf(): string {
  return ['{\n\tauto_https off\n}\n', challengeSite].join('\n')
}

/**
 * The Caddyfile: one TLS site per service on the stack's certificate (the
 * change server's included), every request written to the access log the
 * control server reads, and the `:80` challenge site for the next
 * certificate. reverse_proxy passes the change server's WebSocket upgrades
 * through as they are. CouchDB has no site: it is reached through the relay.
 */
export function caddyfileOf(name: string, servers: Servers): string {
  const tls = `tls ${CERT_DIR}/cert.pem ${CERT_DIR}/key.pem`
  // The login server sends the stack's syncApiKey to sync as X-Api-Key (the
  // push server's marketing routes take their key the same way); Caddy hides
  // Authorization by itself, so drop that header from the log:
  const log = `log {\n\t\toutput file ${CADDY_ACCESS_LOG}\n\t\tformat filter {\n\t\t\twrap json\n\t\t\trequest>headers>X-Api-Key delete\n\t\t}\n\t}`
  const site = (host: string, port: number): string =>
    `${host} {\n\t${tls}\n\t${log}\n\treverse_proxy 127.0.0.1:${port}\n}\n`
  return [
    '{\n\tauto_https disable_redirects\n}\n',
    site(hostOf('login', name), servers.login.port),
    site(hostOf('sync', name), servers.sync.port),
    site(hostOf('info', name), servers.info.port),
    site(hostOf('change', name), servers.change.port),
    site(hostOf('rates', name), servers.rates.port),
    site(hostOf('push', name), servers.push.port),
    site(hostOf('referral', name), servers.referral.port),
    site(hostOf('logs', name), servers.logs.port),
    site(hostOf('control', name), CONTROL_PORT),
    challengeSite
  ].join('\n')
}

/** The units every server and daemon starts after. */
const BASE_AFTER = ['couchdb.service', 'redis-server.service']

/**
 * One unit's text: a server, or one of its daemons (`<server>-<daemon>`),
 * run as the service user from the server's directory. A server's `after`
 * units are started first and wanted; its `pre` runs as ExecStartPre (a
 * server's database setup). A daemon also starts after its server, so the
 * server's `pre` has set up the databases before any daemon sets them up
 * again: run at once, they race to write the same design documents, and the
 * loser exits on CouchDB's conflict.
 */
function nodeUnitOf(
  server: ServerName,
  servers: Servers,
  unit: UnitName,
  description: string,
  main: string,
  pre?: string
): string {
  const spec = servers[server]
  const dir = serverDir(server)
  const node = nodeBin(nodeOf(spec))
  const extra = [
    ...(spec.after ?? []),
    ...(unit === server ? [] : [`${unitOf(server)}.service`])
  ]
  const env = server === 'sync' ? `Environment=CONFIG=${ETC}/sync.json\n` : ''
  const preLine = pre == null ? '' : `ExecStartPre=${node} ${dir}/${pre}\n`
  return `[Unit]
Description=${description}
After=${['network-online.target', ...BASE_AFTER, ...extra].join(' ')}
Wants=${['network-online.target', ...extra].join(' ')}

[Service]
Type=simple
User=${SERVICE_USER}
WorkingDirectory=${dir}
Environment=NODE_ENV=production
${env}${preLine}ExecStart=${node} ${dir}/${main}
Restart=always
RestartSec=2
StandardOutput=append:${logOf(unit)}
StandardError=append:${logOf(unit)}

[Install]
WantedBy=multi-user.target
`
}

/** A server's systemd unit. */
export function serverUnitOf(server: ServerName, servers: Servers): string {
  const spec = servers[server]
  return nodeUnitOf(
    server,
    servers,
    server,
    `Edge e2e ${server} server (${spec.module})`,
    spec.main,
    spec.pre
  )
}

/** A daemon's systemd unit, `edge-e2e-<server>-<daemon>`. */
export function daemonUnitOf(
  server: ServerName,
  daemon: ServerDaemon,
  servers: Servers
): string {
  return nodeUnitOf(
    server,
    servers,
    `${server}-${daemon.name}`,
    `Edge e2e ${server} ${daemon.name} daemon (${servers[server].module})`,
    daemon.main
  )
}

/** Every server's daemons, by unit name (`<server>-<daemon>`). */
export function daemonsOf(
  servers: Servers
): Array<{ server: ServerName; daemon: ServerDaemon; name: UnitName }> {
  return SERVER_NAMES.flatMap(server =>
    (servers[server].daemons ?? []).map(daemon => ({
      server,
      daemon,
      name: `${server}-${daemon.name}` as UnitName
    }))
  )
}

/** Every server and daemon unit's short name, servers first. */
export function serviceUnitsOf(servers: Servers): UnitName[] {
  return [...SERVER_NAMES, ...daemonsOf(servers).map(item => item.name)]
}

/** The control server's systemd unit. It runs as root: its key routes restart the login and info units. */
export function controlUnitOf(): string {
  return `[Unit]
Description=Edge e2e stack control server
After=network-online.target couchdb.service

[Service]
Type=simple
WorkingDirectory=${CONTROL_DIR}
ExecStart=${nodeBin('24')} ${CONTROL_ENTRY} --config ${CONTROL_CONFIG}
Restart=always
RestartSec=2
StandardOutput=append:${logOf('control')}
StandardError=append:${logOf('control')}

[Install]
WantedBy=multi-user.target
`
}

/**
 * The control server's config file. Each server
 * unit's `port` lets /health call it ready only once something answers
 * HTTP there; a daemon has no port. `rates` lets `POST /rates/fixed`
 * rewrite the rates server's config and restart it, and its `redisUrl` and
 * `defaultCoinrank` let the control server write the coinrank the rates
 * server answers (as it starts, and on `POST /rates/coinrank`); `push` lets
 * `POST /push/notify` send through the push server with the stack's admin
 * key, which is held here alone; `captcha` holds the modes
 * `POST /login/captcha` sets.
 */
export function controlConfigOf(
  secrets: StackSecrets,
  servers: Servers,
  defaultFixedRates: FixedRates,
  defaultCoinrank: Coinrank,
  captcha: CaptchaModes
): object {
  return {
    port: CONTROL_PORT,
    token: secrets.controlToken,
    couchUrl: couchUrl(secrets),
    worldsDir: WORLDS_DIR,
    units: [
      ...SERVER_NAMES.map(name => ({
        name,
        unit: unitOf(name),
        logFile: logOf(name),
        commitFile: commitFile(name),
        port: servers[name].port
      })),
      ...daemonsOf(servers).map(({ server, name }) => ({
        name,
        unit: unitOf(name),
        logFile: logOf(name),
        commitFile: commitFile(server)
      }))
    ],
    accessLog: CADDY_ACCESS_LOG,
    rates: {
      configFile: `${serverDir('rates')}/serverConfig.json`,
      unit: unitOf('rates'),
      port: servers.rates.port,
      defaultFixedRates,
      redisUrl: STACK_REDIS_URL,
      defaultCoinrank
    },
    push: {
      url: loopbackOf(servers.push.port),
      adminKey: secrets.pushAdminKey
    },
    captcha
  }
}

/**
 * The ufw line that admits SSH from Mason's master alone. The master runs a
 * machine's init script over its own SSH connection to the machine, and
 * later relay sessions reach it through that same connection, so the
 * address `SSH_CLIENT` names is the master's. Run with no `SSH_CLIENT` (a
 * console), it admits nothing and says so, and the firewall enabled after
 * keeps 22 shut.
 */
export function relayOnlySsh(): string {
  return `if [ -n "\${SSH_CLIENT:-}" ]; then ufw allow proto tcp from "\${SSH_CLIENT%% *}" to any port 22; else echo 'relay-only ssh: no SSH_CLIENT, so no relay to admit; 22 stays shut' >&2; fi`
}

/**
 * A stack machine's init script, the create request's `initScript` (Mason
 * refuses one without `#!`): no apt timers or unattended upgrades, then the
 * firewall: everything incoming denied but 80 and 443 from anywhere and SSH
 * from Mason's master. CouchDB is never opened; it is reached through the
 * relay.
 */
export function initScriptOf(): string {
  return [
    '#!/bin/bash',
    'set -euo pipefail',
    'systemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service >/dev/null 2>&1 || true',
    'ufw --force reset',
    'ufw default deny incoming',
    'ufw default allow outgoing',
    'ufw allow 80/tcp',
    'ufw allow 443/tcp',
    relayOnlySsh(),
    'ufw --force enable',
    ''
  ].join('\n')
}
