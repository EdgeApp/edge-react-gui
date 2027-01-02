// The deploy script `stack up` sends on `mason ssh`'s stdin. Every file it writes is a
// quoted heredoc, so no secret is ever in an argument, and nothing expands.
// It rebuilds any server at another ref, writes each server's config and the
// CouchDB documents they read at boot, then the units, the control server's
// config and the Caddyfile, and starts them.

import type { CaptchaModes } from '../../../stack/captcha'
import type { Coinrank } from '../coinrank'
import type { FixedRates } from '../fixedRates'
import { serverInstallOf, UPLOAD_DIR } from '../image'
import { SERVER_NAMES, type ServerName, type Servers } from '../stackServers'
import {
  caddyfileOf,
  controlConfigOf,
  controlUnitOf,
  daemonsOf,
  daemonUnitOf,
  serverUnitOf,
  serviceUnitsOf
} from './droplet'
import {
  ACME_DIR,
  CADDY_ACCESS_LOG,
  CERT_DIR,
  COUCH_PORT,
  ETC,
  LOGS,
  serverDir,
  SERVICE_USER,
  unitOf
} from './layout'
import {
  changeConfigOf,
  COUCH_ADMIN,
  infoConfigOf,
  loginConfigOf,
  loginSettingsOf,
  logsConfigOf,
  pushAppKeyOf,
  pushConfigOf,
  pushControlKeyOf,
  pushServicesOf,
  ratesConfigOf,
  referralConfigOf,
  type StackSecrets,
  syncAccessSettingsOf,
  syncConfigOf
} from './servers'

/**
 * The push server edge-login-server calls, whatever its settings:
 * `sendNotification` in its src/util/services/notifications.ts.
 */
export const PRODUCTION_PUSH_HOST = 'notif1.edge.app'

let markers = 0
/** A quoted heredoc writing `text` to `path`. The marker cannot occur in the text. */
export function heredoc(
  path: string,
  text: string,
  mode = '600',
  owner = 'root:root'
): string {
  let marker = `E2E_EOF_${++markers}`
  while (text.includes(marker)) marker = `${marker}_X`
  return `cat > ${path} <<'${marker}'\n${text}${
    text.endsWith('\n') ? '' : '\n'
  }${marker}\nchmod ${mode} ${path}\nchown ${owner} ${path}\n`
}

export interface DeployInput {
  name: string
  servers: Servers
  /** Servers whose source was uploaded to /root/e2e-src to rebuild at another ref. */
  rebuild: ServerName[]
  secrets: StackSecrets
  ipApiKey: string
  certificate: { cert: string; key: string }
  /** The info server's default edgeServersInternal, rewritten to the stack. */
  edgeServersInternal: object
  /** The stack's fixed rates, for the rates server and the control server's default. */
  fixedRates: FixedRates
  /** The stack's coinrank, which the control server writes into Redis. */
  coinrank: Coinrank
  /** The CAPTCHA modes: the login server starts in `off`, and the control server sets any. */
  captcha: CaptchaModes
  /**
   * A delivering stack's push sender: the app key and the Firebase service
   * account its `db_api_keys` row carries. Absent, the push server is
   * capture-only.
   */
  delivery?: { appApiKey: string; firebaseAdmin: object }
}

const json = (value: object): string => `${JSON.stringify(value, null, 2)}\n`

/** The deploy script. */
export function deployScriptOf(input: DeployInput): string {
  const { name, servers, secrets } = input
  const owner = `${SERVICE_USER}:${SERVICE_USER}`
  const couch = `http://127.0.0.1:${COUCH_PORT}`
  const rebuild = input.rebuild
    .map(server =>
      serverInstallOf(server, servers, `${UPLOAD_DIR}/${server}.tar.gz`)
    )
    .join('\n')
  const docs: Array<[string, object]> = [
    [
      'login-settings',
      loginSettingsOf(name, secrets, input.ipApiKey, input.captcha.off)
    ],
    ['sync_settings', syncAccessSettingsOf()],
    ['info_data', input.edgeServersInternal],
    ['push-settings', pushServicesOf(servers)],
    ['db_api_keys', pushControlKeyOf(secrets)],
    ...(input.delivery == null
      ? []
      : ([
          [
            'db_api_keys',
            pushAppKeyOf(input.delivery.appApiKey, input.delivery.firebaseAdmin)
          ]
        ] as Array<[string, object]>))
  ]
  // Each document is POSTed with its _id in the body, so no id (the push
  // admin key is one) is ever in a command line:
  const docLines = docs
    .map(
      ([db, doc]) =>
        `couch PUT /${db} '' >/dev/null || true\n${heredoc(
          `/root/e2e-doc.json`,
          json(doc)
        )}couch POST /${db} @/root/e2e-doc.json >/dev/null`
    )
    .join('\n')
  const units = serviceUnitsOf(servers).map(unitOf)
  return `#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
cloud-init status --wait >/dev/null 2>&1 || true
mkdir -p ${ETC} ${LOGS} ${CERT_DIR} /var/log/caddy ${ACME_DIR}/.well-known/acme-challenge
# The deploy runs under umask 077; the servers' user and Caddy must reach their files:
chmod 755 ${ETC} ${LOGS} ${CERT_DIR} ${ACME_DIR} ${ACME_DIR}/.well-known ${ACME_DIR}/.well-known/acme-challenge
chown caddy:caddy /var/log/caddy

# The login server has production's push server written into its code, and calls
# it when a login waits for approval. Here the name leads back to the stack:
echo '127.0.0.1 ${PRODUCTION_PUSH_HOST}' >> /etc/hosts
echo '::1 ${PRODUCTION_PUSH_HOST}' >> /etc/hosts

# The stack's certificate:
${heredoc(
  `${CERT_DIR}/cert.pem`,
  input.certificate.cert,
  '644',
  'root:caddy'
)}${heredoc(`${CERT_DIR}/key.pem`, input.certificate.key, '640', 'root:caddy')}
# CouchDB's admin, this stack's own:
${heredoc(
  '/opt/couchdb/etc/local.d/zz-e2e.ini',
  `[admins]\n${COUCH_ADMIN} = ${secrets.couchPassword}\n\n[chttpd]\nbind_address = 127.0.0.1\nport = ${COUCH_PORT}\n`,
  '640',
  'couchdb:couchdb'
)}${heredoc(
    '/root/.e2e-couch.netrc',
    `machine 127.0.0.1 login ${COUCH_ADMIN} password ${secrets.couchPassword}\n`
  )}
couch() { curl -fsS --netrc-file /root/.e2e-couch.netrc -X "$1" -H 'content-type: application/json' \${3:+--data-binary "$3"} "${couch}$2"; }
systemctl restart couchdb
# CouchDB can answer before it takes this stack's admin, so wait for the admin itself:
for i in $(seq 1 90); do couch GET /_all_dbs '' >/dev/null 2>&1 && break; sleep 1; done
couch GET /_all_dbs '' >/dev/null || { echo "CouchDB never accepted this stack's admin"; exit 1; }
systemctl enable --now redis-server
systemctl enable --now rabbitmq-server

# Servers at another ref than the image's:
${rebuild}

# Each server's own config:
${heredoc(
  `${serverDir('login')}/loginServerConfig.json`,
  json(loginConfigOf(name, servers, secrets)),
  '600',
  owner
)}${heredoc(
    `${ETC}/sync.json`,
    json(syncConfigOf(servers, secrets)),
    '600',
    owner
  )}${heredoc(
    `${serverDir('info')}/serverConfig.json`,
    json(infoConfigOf(servers, secrets)),
    '600',
    owner
  )}${heredoc(
    `${serverDir('change')}/changeServerConfig.json`,
    json(changeConfigOf(name, servers)),
    '600',
    owner
  )}${heredoc(
    `${serverDir('rates')}/serverConfig.json`,
    json(ratesConfigOf(name, servers, secrets, input.fixedRates)),
    '600',
    owner
  )}${heredoc(
    `${serverDir('push')}/pushServerConfig.json`,
    json(pushConfigOf(servers, secrets, input.delivery != null)),
    '600',
    owner
  )}${heredoc(
    `${serverDir('referral')}/serverConfig.json`,
    json(referralConfigOf(servers, secrets)),
    '600',
    owner
  )}${heredoc(
    `${serverDir('logs')}/config.json`,
    json(logsConfigOf(name, servers, secrets)),
    '600',
    owner
  )}
# The documents the servers read at boot:
${docLines}
rm -f /root/e2e-doc.json

# Units, the control server and Caddy:
${SERVER_NAMES.map(server =>
  heredoc(
    `/etc/systemd/system/${unitOf(server)}.service`,
    serverUnitOf(server, servers),
    '644'
  )
).join('')}${daemonsOf(servers)
    .map(({ server, daemon, name }) =>
      heredoc(
        `/etc/systemd/system/${unitOf(name)}.service`,
        daemonUnitOf(server, daemon, servers),
        '644'
      )
    )
    .join('')}${heredoc(
    `/etc/systemd/system/${unitOf('control')}.service`,
    controlUnitOf(),
    '644'
  )}${heredoc(
    `${ETC}/control.json`,
    json(
      controlConfigOf(
        secrets,
        servers,
        input.fixedRates,
        input.coinrank,
        input.captcha
      )
    )
  )}${heredoc('/etc/caddy/Caddyfile', caddyfileOf(name, servers), '644')}
touch ${CADDY_ACCESS_LOG} && chown caddy:caddy ${CADDY_ACCESS_LOG}
systemctl daemon-reload
systemctl enable --now ${units.join(' ')} ${unitOf('control')}
caddy validate --config /etc/caddy/Caddyfile >/dev/null
systemctl enable caddy
systemctl restart caddy

for i in $(seq 1 90); do
  if systemctl is-active --quiet ${[
    ...units,
    unitOf('control'),
    'rabbitmq-server',
    'caddy'
  ].join(' ')}; then break; fi
  sleep 2
done
for unit in ${[...units, unitOf('control'), 'rabbitmq-server', 'caddy'].join(
    ' '
  )}; do
  if ! systemctl is-active --quiet "$unit"; then
    echo "unit $unit is not active"; journalctl -u "$unit" -n 30 --no-pager || true; exit 1
  fi
done

# An active unit is not yet a ready server: each listens only once its
# databases exist, so wait until each one answers HTTP.
answers() { [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$1/")" != "000" ]; }
for port in ${SERVER_NAMES.map(name => servers[name].port).join(' ')}; do
  for i in $(seq 1 90); do answers "$port" && break; sleep 2; done
  if ! answers "$port"; then echo "nothing answers on port $port"; exit 1; fi
done
echo "deploy: ok"
`
}
