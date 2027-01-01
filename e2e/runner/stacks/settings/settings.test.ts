import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { asStackConfig } from '../../../stack/config'
import { execFile } from '../../exec'
import { CHECKOUT } from '../../load'
import {
  TEST_FIREBASE_ADMIN,
  TEST_FIREBASE_KEY_LINE
} from '../../test/fakeMason'
import { readCaptchaModes } from '../captcha'
import type { Coinrank } from '../coinrank'
import type { FixedRates } from '../fixedRates'
import { pinnedServers } from '../stackServers'
import {
  type DeployInput,
  deployScriptOf,
  heredoc,
  PRODUCTION_PUSH_HOST
} from './deploy'
import {
  bootstrapCaddyfileOf,
  caddyfileOf,
  controlConfigOf,
  controlUnitOf,
  daemonUnitOf,
  initScriptOf,
  relayOnlySsh,
  serverUnitOf,
  serviceUnitsOf
} from './droplet'
import {
  ACME_DIR,
  CADDY_ACCESS_LOG,
  challengeFile,
  logOf,
  RABBIT_PORT,
  SRV,
  unitOf
} from './layout'
import {
  changeConfigOf,
  couchUrl,
  edgeServersInternalOf,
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

const servers = pinnedServers()
const secrets: StackSecrets = {
  couchPassword: 'test-couch-password-0001',
  controlToken: 'test-control-token-0001',
  syncApiKey: 'test-sync-api-key-0001',
  pushAdminKey: '0123456789abcdef0123456789abcdef'
}
const FIXED: FixedRates = {
  default: 10000,
  overrides: [
    { rate: 60000, pluginId: 'bitcoin', tokenId: null },
    { rate: 0.9, fiatCurrency: 'iso:EUR' }
  ]
}
const COINRANK: Coinrank = {
  markets: [
    {
      assetId: 'bitcoin',
      currencyCode: 'BTC',
      currencyName: 'Bitcoin',
      rank: 1,
      price: 10000
    }
  ]
}
const CAPTCHA = readCaptchaModes(CHECKOUT)
const IP_API = 'test-ip-api-key-0001'
const CERT_KEY =
  '-----BEGIN PRIVATE KEY-----\ntest-private-key-body-0001\n-----END PRIVATE KEY-----\n'

const defaultsFixture = {
  _id: 'edgeServersInternal',
  data: {
    note: 'kept',
    servers: {
      loginServers: {
        clusters: [
          { location: 'prod', servers: { 'https://login.example.com': true } }
        ]
      },
      infoServers: {
        clusters: [
          { location: 'prod', servers: { 'https://info.example.com': true } }
        ]
      },
      syncServers: {
        clusters: [
          { location: 'prod', servers: { 'https://sync.example.com': true } }
        ]
      },
      ratesServers: {
        clusters: [
          { location: 'prod', servers: { 'https://rates.example.com': true } }
        ]
      },
      logsServers: {
        clusters: [
          { location: 'prod', servers: { 'https://logs.example.com': true } }
        ]
      }
    }
  }
}

const input = (rebuild: DeployInput['rebuild'] = []): DeployInput => ({
  name: 'p01',
  servers,
  rebuild,
  secrets,
  ipApiKey: IP_API,
  certificate: {
    cert: '-----BEGIN CERTIFICATE-----\ntest-cert-body\n-----END CERTIFICATE-----\n',
    key: CERT_KEY
  },
  edgeServersInternal: edgeServersInternalOf(defaultsFixture, 'p01'),
  fixedRates: FIXED,
  coinrank: COINRANK,
  captcha: CAPTCHA
})

/** Answers, per line of a script, whether it is a heredoc body line. */
function heredocBodies(script: string): boolean[] {
  const inside: boolean[] = []
  let marker: string | undefined
  for (const line of script.split('\n')) {
    if (marker != null) {
      if (line === marker) {
        marker = undefined
        inside.push(false)
      } else inside.push(true)
      continue
    }
    const open = /<<'([A-Z0-9_]+)'$/.exec(line)
    if (open != null) marker = open[1]
    inside.push(false)
  }
  assert.equal(marker, undefined, 'every heredoc is closed')
  return inside
}

describe('settings: server configs', () => {
  it('builds the login server config', () => {
    const config: any = loginConfigOf('p01', servers, secrets)
    assert.equal(config.listenPort, 8010)
    assert.equal(config.listenHost, '127.0.0.1')
    assert.deepEqual(config.couchUris.local, {
      url: 'http://127.0.0.1:5984',
      username: 'admin',
      password: secrets.couchPassword
    })
    assert.equal(config.dataCluster, 'local')
    assert.deepEqual(config.logClusters, ['local'])
    assert.equal(config.publicUri, 'https://login.p01.edgetest.co')
    assert.equal(config.redisUri, 'redis://127.0.0.1:6379/0')
  })

  it('builds the login settings document', () => {
    const doc: any = loginSettingsOf('p02', secrets, IP_API, CAPTCHA.off)
    assert.equal(doc._id, 'settings')
    assert.deepEqual(doc.infoServers, ['https://info.p02.edgetest.co'])
    assert.deepEqual(doc.syncServers, ['https://sync.p02.edgetest.co'])
    assert.equal(doc.syncApiKey, secrets.syncApiKey)
    assert.equal(doc.ipApiKey, IP_API)
    assert.equal(doc.ipPerMinute, 600)
    assert.equal(doc.ipPerDay, 20000)
    assert.equal(doc.captchaPerDay, 20000)
    assert.deepEqual(doc.ipValidationBypass, [])
    // The stack starts with no sign-up or password login challenged by rate:
    assert.deepEqual(doc.challengeCreationsPerSecond, { altcha: 1000000000 })
    assert.deepEqual(doc.challengePasswordsPerSecond, { altcha: 1000000000 })
    assert.deepEqual(doc.captchaSiteKeys, {})
    assert.deepEqual(doc.captchaSecrets, {})
  })

  it('builds the sync and info configs', () => {
    const sync: any = syncConfigOf(servers, secrets)
    assert.deepEqual(sync.couchSharding, { q: 1, n: 1 })
    assert.equal(sync.httpPort, 8020)
    assert.equal(
      sync.couchUri,
      `http://admin:${secrets.couchPassword}@127.0.0.1:5984`
    )
    const info: any = infoConfigOf(servers, secrets)
    assert.equal(info.httpPort, 8030)
    assert.equal(info.httpHost, '127.0.0.1')
    assert.equal(info.dbFullpath, couchUrl(secrets))
    assert.deepEqual(syncAccessSettingsOf(), {
      _id: 'access_settings',
      ipWhitelist: {},
      apiKeyWhitelist: {}
    })
  })

  it('builds the change server config with no keys', () => {
    assert.deepEqual(changeConfigOf('p01', servers), {
      instanceCount: 2,
      listenHost: '127.0.0.1',
      listenPort: 8040,
      metricsHost: '127.0.0.1',
      metricsPort: 8041,
      publicUri: 'https://change.p01.edgetest.co',
      alchemyAuthToken: '',
      serviceKeys: {}
    })
  })

  it('builds the rates server config with the given fixed rates', () => {
    assert.deepEqual(ratesConfigOf('p01', servers, secrets, FIXED), {
      couchUri: couchUrl(secrets),
      httpPort: 8050,
      httpHost: '127.0.0.1',
      infoServerAddress: 'https://info.p01.edgetest.co',
      ratesServerAddress: 'http://127.0.0.1:8050',
      slackWebhookUrl: '',
      fixedRates: FIXED
    })
  })

  it('builds the push server config, capture-only, on loopback RabbitMQ', () => {
    const config: any = pushConfigOf(servers, secrets)
    assert.deepEqual(config, {
      listenHost: '127.0.0.1',
      listenPort: 8060,
      amqpUri: `amqp://guest:guest@127.0.0.1:${RABBIT_PORT}?frameMax=8192`,
      couchUri: couchUrl(secrets),
      captureOnly: true
    })
    assert.equal(config.captureOnly, true)
    assert.equal(RABBIT_PORT, 5672)
    // A delivering stack sends:
    assert.equal(
      (pushConfigOf(servers, secrets, true) as any).captureOnly,
      false
    )
    assert.equal(
      (pushConfigOf(servers, secrets, false) as any).captureOnly,
      true
    )
  })

  it("builds a delivering stack's app key document with its Firebase sender", () => {
    assert.deepEqual(pushAppKeyOf('appKey01', TEST_FIREBASE_ADMIN), {
      _id: 'appKey01',
      appId: 'edge',
      admin: false,
      adminsdk: TEST_FIREBASE_ADMIN
    })
  })

  it("builds the push services document on the stack's rates server", () => {
    const doc: any = pushServicesOf(servers)
    assert.deepEqual(doc, {
      _id: 'services',
      ratesServer: 'http://127.0.0.1:8050',
      infuraProjectId: '',
      ipApiKey: '',
      slackUri: null
    })
    assert.equal(doc.ratesServer, `http://127.0.0.1:${servers.rates.port}`)
  })

  it("builds the control server's push admin key document", () => {
    assert.deepEqual(pushControlKeyOf(secrets), {
      _id: secrets.pushAdminKey,
      appId: 'edge-e2e-control',
      admin: true
    })
  })

  it('builds the logs server config on the stack, with no Slack webhook', () => {
    const config: any = logsConfigOf('p01', servers, secrets)
    assert.deepEqual(config, {
      listenHost: '127.0.0.1',
      listenPort: 8080,
      payloadLimitMb: '16mb',
      couchDbFullpath: couchUrl(secrets),
      infoServerAddress: 'https://info.p01.edgetest.co',
      infoServerApiKey: ''
    })
    assert.equal(config.listenPort, servers.logs.port)
    assert.equal('slackWebhookUrl' in config, false)
  })

  it('builds the referral server config with no services', () => {
    assert.deepEqual(referralConfigOf(servers, secrets), {
      listenHost: '127.0.0.1',
      listenPort: 8070,
      couchUri: couchUrl(secrets),
      assetsHostname: '',
      edgeReportsServer: '',
      edgeReportsApiKey: '',
      googleAnalyticsId: '',
      ipApiKey: '',
      posthogProjectApiKey: ''
    })
  })

  it('encodes the couch password in URLs', () => {
    assert.equal(
      couchUrl({ ...secrets, couchPassword: 'p@ss/word' }),
      'http://admin:p%40ss%2Fword@127.0.0.1:5984'
    )
  })

  it('rewrites edgeServersInternal to the stack only', () => {
    const doc: any = edgeServersInternalOf(defaultsFixture, 'p03')
    assert.equal(doc._id, 'edgeServersInternal')
    assert.equal(doc.data.note, 'kept')
    const hostsOf = (list: any): string[] =>
      list.clusters.flatMap((cluster: any) => Object.keys(cluster.servers))
    assert.deepEqual(hostsOf(doc.data.servers.loginServers), [
      'https://login.p03.edgetest.co'
    ])
    assert.deepEqual(hostsOf(doc.data.servers.infoServers), [
      'https://info.p03.edgetest.co'
    ])
    assert.deepEqual(hostsOf(doc.data.servers.syncServers), [
      'https://sync.p03.edgetest.co'
    ])
    assert.deepEqual(doc.data.servers.ratesServers, {
      clusters: [
        {
          location: 'e2e',
          servers: {
            'https://rates.p03.edgetest.co': { username: '', password: '' }
          }
        }
      ]
    })
    assert.deepEqual(hostsOf(doc.data.servers.referralServers), [
      'https://referral.p03.edgetest.co'
    ])
    // The info server names the stack's own logs server, no production one
    // (the app's uploads follow its saved stack, not this list):
    assert.deepEqual(hostsOf(doc.data.servers.logsServers), [
      'https://logs.p03.edgetest.co'
    ])
    assert.equal(JSON.stringify(doc).includes('login.example.com'), false)
    assert.equal(JSON.stringify(doc).includes('logs.example.com'), false)
    assert.equal(JSON.stringify(doc).includes('rates.example.com'), false)
    const empty: any = edgeServersInternalOf(undefined, 'p04')
    assert.deepEqual(hostsOf(empty.data.servers.loginServers), [
      'https://login.p04.edgetest.co'
    ])
  })
})

describe('settings: stack machine files', () => {
  it("keeps the stack's syncApiKey out of every site's access log", () => {
    // login sends it to sync as X-Api-Key; Caddy hides Authorization itself.
    const caddy = caddyfileOf('p01', servers)
    const logs = caddy.match(/\tlog \{[\s\S]*?\n\t\}/g) ?? []
    assert.equal(logs.length, 9)
    for (const log of logs) {
      assert.match(
        log,
        /format filter \{\n\t\t\twrap json\n\t\t\trequest>headers>X-Api-Key delete\n\t\t\}/
      )
      assert.match(log, new RegExp(`output file ${CADDY_ACCESS_LOG}`))
    }
  })

  it('builds the Caddyfile', () => {
    const caddy = caddyfileOf('p01', servers)
    const control: any = controlConfigOf(
      secrets,
      servers,
      FIXED,
      COINRANK,
      CAPTCHA
    )
    assert.equal(control.accessLog, CADDY_ACCESS_LOG)
    assert.equal(CADDY_ACCESS_LOG, '/var/log/caddy/edge-e2e-access.log')
    const sites = caddy
      .split(/\n(?=\S)/)
      .filter(block => /^[a-z].* \{$/m.test(block.split('\n')[0]))
    assert.deepEqual(
      sites.map(block => block.split('\n')[0]),
      [
        'login.p01.edgetest.co {',
        'sync.p01.edgetest.co {',
        'info.p01.edgetest.co {',
        'change.p01.edgetest.co {',
        'rates.p01.edgetest.co {',
        'push.p01.edgetest.co {',
        'referral.p01.edgetest.co {',
        'logs.p01.edgetest.co {',
        'control.p01.edgetest.co {'
      ]
    )
    // No CouchDB site: CouchDB is reached over the relay only.
    assert.ok(!/couch\.|6984/.test(caddy))
    // The challenge site stays, for the next certificate:
    assert.ok(
      caddy.endsWith(
        '\n:80 {\n\troot * /var/lib/edge-e2e/acme\n\tfile_server\n}\n'
      ),
      caddy
    )
    for (const block of sites) {
      assert.ok(
        block.includes(
          '\ttls /etc/caddy/edge-e2e/cert.pem /etc/caddy/edge-e2e/key.pem\n'
        ),
        block
      )
      assert.ok(
        block.includes(`output file ${control.accessLog as string}`),
        block
      )
    }
    const proxies = sites.map(
      block => /reverse_proxy 127\.0\.0\.1:(\d+)/.exec(block)?.[1]
    )
    assert.deepEqual(proxies, [
      '8010',
      '8020',
      '8030',
      '8040',
      '8050',
      '8060',
      '8070',
      '8080',
      '8090'
    ])
    assert.equal(sites.length, 9)
  })

  it('proxies the change server, WebSocket upgrades included', () => {
    const caddy = caddyfileOf('p07', servers)
    const block = caddy
      .split(/\n(?=\S)/)
      .find(site => site.startsWith('change.p07.edgetest.co {'))
    assert.ok(block != null, caddy)
    // reverse_proxy passes Upgrade: websocket through by itself, so the site
    // needs no header rules, only the proxy to the change server's port:
    assert.match(block, /^\treverse_proxy 127\.0\.0\.1:8040$/m)
    assert.equal(/header_up|header_down/.test(block), false)
  })

  it('builds the server units', () => {
    for (const name of [
      'login',
      'sync',
      'info',
      'change',
      'rates',
      'push',
      'referral',
      'logs'
    ] as const) {
      const unit = serverUnitOf(name, servers)
      assert.match(unit, /^Restart=always$/m)
      assert.match(unit, /^User=edge$/m)
      assert.match(
        unit,
        new RegExp(`^StandardOutput=append:${logOf(name)}$`, 'm')
      )
      assert.match(unit, new RegExp(`^WorkingDirectory=${SRV}/${name}$`, 'm'))
      assert.match(
        unit,
        new RegExp(
          `^ExecStart=/opt/edge-e2e/node/24/bin/node ${SRV}/${name}/${servers[name].main}$`,
          'm'
        )
      )
      assert.equal(unit.includes('Environment=CONFIG='), name === 'sync', name)
    }
    assert.match(
      serverUnitOf('sync', servers),
      /^Environment=CONFIG=\/etc\/edge-e2e\/sync\.json$/m
    )
    assert.match(
      serverUnitOf('login', servers),
      /^After=network-online\.target couchdb\.service redis-server\.service\nWants=network-online\.target$/m
    )
    assert.equal(/^ExecStartPre=/m.test(serverUnitOf('login', servers)), false)
  })

  it('runs the logs database setup first, from the config in its directory', () => {
    const logs = serverUnitOf('logs', servers)
    assert.match(
      logs,
      /^WorkingDirectory=\/srv\/edge-e2e\/logs\nEnvironment=NODE_ENV=production\nExecStartPre=\/opt\/edge-e2e\/node\/24\/bin\/node \/srv\/edge-e2e\/logs\/lib\/bin\/setupDatabases\.js\nExecStart=\/opt\/edge-e2e\/node\/24\/bin\/node \/srv\/edge-e2e\/logs\/lib\/indexApi\.js$/m
    )
  })

  it('starts the push server after RabbitMQ, and runs the rates and referral database setups first', () => {
    const push = serverUnitOf('push', servers)
    assert.match(
      push,
      /^After=network-online\.target couchdb\.service redis-server\.service rabbitmq-server\.service$/m
    )
    assert.match(
      push,
      /^Wants=network-online\.target rabbitmq-server\.service$/m
    )
    // The push CLI sets up its databases once, then prints its version:
    assert.match(
      push,
      /^ExecStartPre=\/opt\/edge-e2e\/node\/24\/bin\/node \/srv\/edge-e2e\/push\/lib\/cli\/cli\.js --version$/m
    )
    assert.match(
      serverUnitOf('rates', servers),
      /^ExecStartPre=\/opt\/edge-e2e\/node\/24\/bin\/node \/srv\/edge-e2e\/rates\/lib\/v3\/setupDatabases\.js\nExecStart=\/opt\/edge-e2e\/node\/24\/bin\/node \/srv\/edge-e2e\/rates\/lib\/v3\/index\.js$/m
    )
    assert.match(
      serverUnitOf('referral', servers),
      /^ExecStartPre=\/opt\/edge-e2e\/node\/24\/bin\/node \/srv\/edge-e2e\/referral\/lib\/server\/dbInit\.js$/m
    )
  })

  it("names and logs the push daemons' units edge-e2e-push-<daemon>", () => {
    const daemons = servers.push.daemons ?? []
    assert.deepEqual(
      daemons.map(daemon => daemon.name),
      ['publish', 'price-level', 'price-change']
    )
    for (const daemon of daemons) {
      const unit = daemonUnitOf('push', daemon, servers)
      const name = `edge-e2e-push-${daemon.name}`
      // After the push server, whose ExecStartPre sets up the databases:
      assert.match(
        unit,
        /^After=network-online\.target couchdb\.service redis-server\.service rabbitmq-server\.service edge-e2e-push\.service\nWants=network-online\.target rabbitmq-server\.service edge-e2e-push\.service$/m
      )
      assert.equal(unitOf(`push-${daemon.name}`), name)
      assert.equal(
        logOf(`push-${daemon.name}`),
        `/var/log/edge-e2e/${name}.log`
      )
      assert.match(
        unit,
        new RegExp(
          `^StandardOutput=append:/var/log/edge-e2e/${name}\\.log$`,
          'm'
        )
      )
      assert.match(
        unit,
        new RegExp(
          `^StandardError=append:/var/log/edge-e2e/${name}\\.log$`,
          'm'
        )
      )
      assert.match(unit, /^WorkingDirectory=\/srv\/edge-e2e\/push$/m)
      assert.match(unit, /^User=edge$/m)
      assert.ok(
        unit.includes(
          `\nExecStart=/opt/edge-e2e/node/24/bin/node /srv/edge-e2e/push/${daemon.main}\n`
        ),
        unit
      )
      assert.equal(/^ExecStartPre=/m.test(unit), false)
    }
    assert.deepEqual(serviceUnitsOf(servers), [
      'login',
      'sync',
      'info',
      'change',
      'rates',
      'push',
      'referral',
      'logs',
      'push-publish',
      'push-price-level',
      'push-price-change'
    ])
  })

  it('runs the control unit as root with its config', () => {
    const unit = controlUnitOf()
    assert.equal(/^User=/m.test(unit), false)
    assert.match(unit, /--config \/etc\/edge-e2e\/control\.json$/m)
    assert.match(unit, /^Restart=always$/m)
  })

  it('builds the control config: eleven units, and the rates and push blocks', () => {
    const ports: Record<string, number> = {
      login: 8010,
      sync: 8020,
      info: 8030,
      change: 8040,
      rates: 8050,
      push: 8060,
      referral: 8070,
      logs: 8080
    }
    const config: any = controlConfigOf(
      secrets,
      servers,
      FIXED,
      COINRANK,
      CAPTCHA
    )
    assert.deepEqual(config, {
      port: 8090,
      token: secrets.controlToken,
      couchUrl: couchUrl(secrets),
      worldsDir: '/srv/edge-e2e/worlds',
      units: [
        ...Object.keys(ports).map(name => ({
          name,
          unit: `edge-e2e-${name}`,
          logFile: `/var/log/edge-e2e/edge-e2e-${name}.log`,
          commitFile: `/srv/edge-e2e/${name}/.e2e-commit`,
          port: ports[name]
        })),
        ...['publish', 'price-level', 'price-change'].map(daemon => ({
          name: `push-${daemon}`,
          unit: `edge-e2e-push-${daemon}`,
          logFile: `/var/log/edge-e2e/edge-e2e-push-${daemon}.log`,
          commitFile: '/srv/edge-e2e/push/.e2e-commit'
        }))
      ],
      accessLog: '/var/log/caddy/edge-e2e-access.log',
      rates: {
        configFile: '/srv/edge-e2e/rates/serverConfig.json',
        unit: 'edge-e2e-rates',
        port: 8050,
        defaultFixedRates: FIXED,
        redisUrl: 'redis://127.0.0.1:6379/0',
        defaultCoinrank: COINRANK
      },
      push: {
        url: 'http://127.0.0.1:8060',
        adminKey: secrets.pushAdminKey
      },
      captcha: CAPTCHA
    })
    assert.equal(config.units.length, 11)
    assert.equal(Object.keys(config.captcha).length, 6)
    // The control server takes it as written:
    assert.deepEqual(asStackConfig(config).captcha, CAPTCHA)
  })

  it('serves only the challenge directory before the certificate exists', () => {
    assert.equal(
      bootstrapCaddyfileOf(),
      '{\n\tauto_https off\n}\n\n:80 {\n\troot * /var/lib/edge-e2e/acme\n\tfile_server\n}\n'
    )
    assert.equal(ACME_DIR, '/var/lib/edge-e2e/acme')
    assert.equal(
      challengeFile('tok_en-1'),
      '/var/lib/edge-e2e/acme/.well-known/acme-challenge/tok_en-1'
    )
  })
})

describe('settings: deploy script', () => {
  it("waits until CouchDB accepts the stack's own admin", () => {
    // Found on a real stack: a call right after the restart answered 401.
    assert.match(
      deployScriptOf(input([])),
      /for i in \$\(seq 1 90\); do couch GET \/_all_dbs '' >\/dev\/null 2>&1 && break; sleep 1; done/
    )
  })

  it('waits until every server answers HTTP, not only until its unit is active', () => {
    // Found on a real stack: the info unit was active before info_keys existed.
    assert.match(
      deployScriptOf(input([])),
      /for port in 8010 8020 8030 8040 8050 8060 8070 8080; do/
    )
  })

  it('opens the config, log, certificate and challenge directories to the servers and Caddy', () => {
    // The deploy runs under umask 077 (found on the first real stack: sync could not read its config).
    assert.match(
      deployScriptOf(input([])),
      /\nchmod 755 \/etc\/edge-e2e \/var\/log\/edge-e2e \/etc\/caddy\/edge-e2e \/var\/lib\/edge-e2e\/acme \/var\/lib\/edge-e2e\/acme\/\.well-known \/var\/lib\/edge-e2e\/acme\/\.well-known\/acme-challenge\n/
    )
  })

  it('keeps every secret inside heredoc bodies', () => {
    const script = deployScriptOf(input(['sync']))
    const lines = script.split('\n')
    const inside = heredocBodies(script)
    for (const secret of [
      secrets.couchPassword,
      secrets.controlToken,
      secrets.syncApiKey,
      secrets.pushAdminKey,
      IP_API,
      'test-private-key-body-0001'
    ]) {
      const hits = lines
        .map((line, i) => [line, i] as const)
        .filter(([line]) => line.includes(secret))
      assert.ok(hits.length > 0, secret)
      for (const [line, i] of hits)
        assert.ok(inside[i], `outside a heredoc: ${line}`)
    }
    // The couch password reaches the ini and the netrc:
    assert.ok(script.includes(`admin = ${secrets.couchPassword}\n`))
    assert.ok(
      script.includes(
        `machine 127.0.0.1 login admin password ${secrets.couchPassword}\n`
      )
    )
  })

  it('rebuilds only the listed servers', () => {
    const none = deployScriptOf(input([]))
    assert.equal(none.includes('/root/e2e-src/'), false)
    const sync = deployScriptOf(input(['sync']))
    assert.ok(
      sync.includes(
        'tar -xzf /root/e2e-src/sync.tar.gz -C /srv/edge-e2e/sync.new'
      )
    )
    assert.ok(sync.includes(servers.sync.install))
    assert.equal(sync.includes('/root/e2e-src/login.tar.gz'), false)
    assert.equal(sync.includes('/root/e2e-src/info.tar.gz'), false)
    const both = deployScriptOf(input(['login', 'info']))
    assert.ok(both.includes('/root/e2e-src/login.tar.gz'))
    assert.ok(both.includes('/root/e2e-src/info.tar.gz'))
    assert.equal(both.includes('/root/e2e-src/sync.tar.gz'), false)
  })

  it("keeps the login server off production's push server, before any server starts", () => {
    const script = deployScriptOf(input())
    for (const address of ['127.0.0.1', '::1']) {
      const line = `echo '${address} ${PRODUCTION_PUSH_HOST}' >> /etc/hosts\n`
      const at = script.indexOf(line)
      assert.ok(at > 0, line)
      assert.ok(at < script.indexOf('systemctl'), line)
    }
  })

  it('writes the configs, documents and units, and starts them', () => {
    const script = deployScriptOf(input())
    assert.ok(script.startsWith('#!/bin/bash\nset -euo pipefail\n'))
    for (const file of [
      '/srv/edge-e2e/login/loginServerConfig.json',
      '/etc/edge-e2e/sync.json',
      '/srv/edge-e2e/info/serverConfig.json',
      '/srv/edge-e2e/change/changeServerConfig.json',
      '/srv/edge-e2e/rates/serverConfig.json',
      '/srv/edge-e2e/push/pushServerConfig.json',
      '/srv/edge-e2e/referral/serverConfig.json',
      '/srv/edge-e2e/logs/config.json',
      '/etc/edge-e2e/control.json',
      '/etc/caddy/Caddyfile',
      '/etc/caddy/edge-e2e/cert.pem',
      '/etc/caddy/edge-e2e/key.pem',
      ...[
        'login',
        'sync',
        'info',
        'change',
        'rates',
        'push',
        'referral',
        'logs',
        'push-publish',
        'push-price-level',
        'push-price-change',
        'control'
      ].map(name => `/etc/systemd/system/edge-e2e-${name}.service`)
    ]) {
      assert.match(
        script,
        new RegExp(
          `^cat > ${file.replace(/\./g, '\\.')} <<'E2E_EOF_\\d+'$`,
          'm'
        ),
        file
      )
    }
    for (const db of [
      'login-settings',
      'sync_settings',
      'info_data',
      'push-settings',
      'db_api_keys'
    ]) {
      assert.ok(
        script.includes(
          `couch PUT /${db} '' >/dev/null || true\ncat > /root/e2e-doc.json`
        ),
        db
      )
      assert.ok(
        script.includes(`couch POST /${db} @/root/e2e-doc.json >/dev/null`),
        db
      )
    }
    // Each document's _id is in its body:
    for (const id of [
      '"_id": "settings"',
      '"_id": "access_settings"',
      '"_id": "edgeServersInternal"',
      '"_id": "services"',
      `"_id": "${secrets.pushAdminKey}"`
    ])
      assert.ok(script.includes(id), id)
    assert.ok(script.includes('"captureOnly": true'))
    assert.ok(script.includes('"pluginId": "bitcoin"'))
    assert.ok(
      script.includes(
        'systemctl enable --now redis-server\nsystemctl enable --now rabbitmq-server\n'
      )
    )
    assert.ok(
      script.includes(
        'systemctl enable --now edge-e2e-login edge-e2e-sync edge-e2e-info edge-e2e-change edge-e2e-rates edge-e2e-push edge-e2e-referral edge-e2e-logs edge-e2e-push-publish edge-e2e-push-price-level edge-e2e-push-price-change edge-e2e-control\n'
      )
    )
    assert.ok(
      script.includes(
        'for unit in edge-e2e-login edge-e2e-sync edge-e2e-info edge-e2e-change edge-e2e-rates edge-e2e-push edge-e2e-referral edge-e2e-logs edge-e2e-push-publish edge-e2e-push-price-level edge-e2e-push-price-change edge-e2e-control rabbitmq-server caddy; do'
      )
    )
    assert.ok(
      script.includes('systemctl enable caddy\nsystemctl restart caddy\n')
    )
    assert.ok(
      script.includes(
        `chmod 640 /etc/caddy/edge-e2e/key.pem\nchown root:caddy /etc/caddy/edge-e2e/key.pem`
      )
    )
    assert.ok(script.includes('https://login.p01.edgetest.co'))
    assert.equal(script.includes('login.example.com'), false)
    assert.ok(script.includes('https://rates.p01.edgetest.co'))
    // The info server lists the stack's logs server, not the default's:
    assert.ok(script.includes('https://logs.p01.edgetest.co'))
    assert.equal(script.includes('logs.example.com'), false)
    // The logs server's config, owned by the service user, names no Slack:
    assert.match(
      script,
      /^cat > \/srv\/edge-e2e\/logs\/config\.json <<'E2E_EOF_\d+'\n\{\n {2}"listenHost": "127\.0\.0\.1",\n {2}"listenPort": 8080,/m
    )
    assert.ok(
      script.includes(
        'chmod 600 /srv/edge-e2e/logs/config.json\nchown edge:edge /srv/edge-e2e/logs/config.json\n'
      )
    )
    assert.equal(script.includes('slackWebhookUrl": "http'), false)
    assert.equal(unitOf('control'), 'edge-e2e-control')
    assert.ok(script.trimEnd().endsWith('echo "deploy: ok"'))
  })

  it('delivers pushes through the app key only when the stack delivers', () => {
    const capture = deployScriptOf(input())
    assert.ok(capture.includes('"captureOnly": true'))
    assert.equal(capture.includes('adminsdk'), false)
    assert.equal(capture.includes('"_id": "appKey01"'), false)

    const deliver = deployScriptOf({
      ...input(),
      delivery: { appApiKey: 'appKey01', firebaseAdmin: TEST_FIREBASE_ADMIN }
    })
    assert.ok(deliver.includes('"captureOnly": false'))
    assert.equal(deliver.includes('"captureOnly": true'), false)
    // The app key's row, POSTed from a file, after the control key's:
    const row = deliver.indexOf('"_id": "appKey01"')
    assert.ok(row > deliver.indexOf(`"_id": "${secrets.pushAdminKey}"`))
    assert.ok(deliver.includes('"adminsdk": {'))
    // The service account is only ever in a heredoc's body, never in a command:
    const bodies = heredocBodies(deliver)
    deliver.split('\n').forEach((line, i) => {
      if (line.includes(TEST_FIREBASE_KEY_LINE)) assert.ok(bodies[i], line)
    })
    assert.ok(deliver.includes(TEST_FIREBASE_KEY_LINE))
    const appKeyPost = deliver.indexOf(
      'couch POST /db_api_keys @/root/e2e-doc.json >/dev/null',
      row
    )
    assert.ok(appKeyPost > row)
    // The file that held the key is removed after the last document's POST,
    // and nothing writes it again:
    const rm = '\nrm -f /root/e2e-doc.json\n'
    const removed = deliver.indexOf(rm)
    assert.ok(removed > appKeyPost)
    assert.ok(deliver.lastIndexOf('couch POST /') < removed)
    assert.equal(deliver.indexOf('/root/e2e-doc.json', removed + rm.length), -1)
  })

  it('picks a heredoc marker absent from the text', () => {
    const probe = heredoc('/tmp/a', 'plain')
    const n = Number(/<<'E2E_EOF_(\d+)'/.exec(probe)?.[1])
    assert.equal(
      probe,
      `cat > /tmp/a <<'E2E_EOF_${n}'\nplain\nE2E_EOF_${n}\nchmod 600 /tmp/a\nchown root:root /tmp/a\n`
    )
    const next = `E2E_EOF_${n + 1}`
    const tricky = heredoc('/tmp/b', `${next}\n${next}_X\n`, '644', 'edge:edge')
    const marker = /<<'([^']+)'/.exec(tricky)?.[1] ?? ''
    assert.equal(marker, `${next}_X_X`)
    assert.ok(
      tricky.endsWith(
        `${next}_X\n${marker}\nchmod 644 /tmp/b\nchown edge:edge /tmp/b\n`
      )
    )
    assert.equal(heredocBodies(tricky).filter(Boolean).length, 2)
  })
})

describe('the init script', () => {
  it('starts with #!, opens 80 and 443, and SSH from the master only', () => {
    const script = initScriptOf()
    assert.ok(script.startsWith('#!/bin/bash\n'))
    const lines = script.split('\n')
    const at = (line: string): number => lines.indexOf(line)
    assert.ok(at('ufw --force reset') > 0)
    assert.ok(at('ufw default deny incoming') > at('ufw --force reset'))
    assert.ok(at('ufw allow 80/tcp') > 0)
    assert.ok(at('ufw allow 443/tcp') > 0)
    assert.ok(at(relayOnlySsh()) > at('ufw allow 443/tcp'))
    assert.ok(at('ufw --force enable') > at(relayOnlySsh()))
    assert.match(
      script,
      /apt-daily\.timer apt-daily-upgrade\.timer unattended-upgrades/
    )
    assert.ok(!script.includes('6984'))
    assert.ok(!/ufw allow from \d/.test(script))
    assert.equal(
      relayOnlySsh(),
      // eslint-disable-next-line no-template-curly-in-string
      'if [ -n "${SSH_CLIENT:-}" ]; then ufw allow proto tcp from "${SSH_CLIENT%% *}" to any port 22; else echo \'relay-only ssh: no SSH_CLIENT, so no relay to admit; 22 stays shut\' >&2; fi'
    )
  })

  it('admits the SSH_CLIENT address alone, or nothing without one', async () => {
    const run = async (env: Record<string, string>): Promise<string> => {
      const result = await execFile(
        '/bin/bash',
        ['-c', `ufw() { echo "ufw $*"; }; ${relayOnlySsh()}`],
        { env: { PATH: '/usr/bin:/bin', ...env } }
      )
      return `${result.stdout}${result.stderr}`
    }
    assert.equal(
      await run({ SSH_CLIENT: '198.51.100.7 52311 22' }),
      'ufw allow proto tcp from 198.51.100.7 to any port 22\n'
    )
    assert.match(await run({}), /^relay-only ssh: no SSH_CLIENT/)
  })
})
