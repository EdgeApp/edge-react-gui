// The eight servers' config files and the CouchDB documents a stack writes
// before they start. Each is a pure builder; the deploy script delivers the
// results on SSH stdin.

import type { CaptchaSettings } from '../../../stack/captcha'
import type { FixedRates } from '../fixedRates'
import { hostOf, type Service } from '../names'
import type { Servers } from '../stackServers'
import { COUCH_PORT, RABBIT_PORT } from './layout'

export interface StackSecrets {
  couchPassword: string
  controlToken: string
  syncApiKey: string
  /**
   * The control server's admin key on the push server (`db_api_keys`). Held
   * only in the control server's config, never in a handle or a log.
   */
  pushAdminKey: string
}

export const COUCH_ADMIN = 'admin'

export const couchUrl = (secrets: StackSecrets): string =>
  `http://${COUCH_ADMIN}:${encodeURIComponent(
    secrets.couchPassword
  )}@127.0.0.1:${COUCH_PORT}`

export const urlOf = (
  service: Exclude<Service, 'control'>,
  name: string
): string => `https://${hostOf(service, name)}`

/** A server's loopback URL on the stack machine. */
export const loopbackOf = (port: number): string => `http://127.0.0.1:${port}`

/** edge-login-server's loginServerConfig.json (read from its working directory). */
export function loginConfigOf(
  name: string,
  servers: Servers,
  secrets: StackSecrets
): object {
  return {
    instanceCount: 2,
    listenHost: '127.0.0.1',
    listenPort: servers.login.port,
    metricsHost: '127.0.0.1',
    metricsPort: servers.login.port + 1,
    publicUri: urlOf('login', name),
    couchUris: {
      local: {
        url: `http://127.0.0.1:${COUCH_PORT}`,
        username: COUCH_ADMIN,
        password: secrets.couchPassword
      }
    },
    dataCluster: 'local',
    logClusters: ['local'],
    redisUri: 'redis://127.0.0.1:6379/0',
    hasSecrets: true,
    hasArchives: true
  }
}

/** The raised per-IP limits: every run reaches a stack from the bench's few IPs. */
export const STACK_IP_PER_MINUTE = 600
export const STACK_IP_PER_DAY = 20000
/**
 * The CAPTCHAs one IP may leave unanswered in a day (the login server's own
 * default is 5). Past that, a login, username check or sign-up that needs a
 * CAPTCHA is refused without being given one. Only a CAPTCHA that answers such
 * a request counts, not one asked for ahead of it, as the app's username scene
 * does. A wrong answer is an answer; a dismissed CAPTCHA has none.
 */
export const STACK_CAPTCHAS_PER_DAY = 20000

/**
 * login-settings/settings, written before the login server first starts.
 * `captcha` is the CAPTCHA mode the stack starts in.
 */
export function loginSettingsOf(
  name: string,
  secrets: StackSecrets,
  ipApiKey: string,
  captcha: CaptchaSettings
): object {
  return {
    _id: 'settings',
    infoServers: [urlOf('info', name)],
    syncServers: [urlOf('sync', name)],
    syncApiKey: secrets.syncApiKey,
    slackUri: '',
    ipApiKey,
    ipPerMinute: STACK_IP_PER_MINUTE,
    ipPerDay: STACK_IP_PER_DAY,
    captchaPerDay: STACK_CAPTCHAS_PER_DAY,
    ipValidationBypass: [],
    ...captcha
  }
}

/** edge-sync-server's config file (named by CONFIG). */
export function syncConfigOf(servers: Servers, secrets: StackSecrets): object {
  return {
    couchUri: couchUrl(secrets),
    couchSharding: { q: 1, n: 1 },
    httpPort: servers.sync.port,
    instanceCount: 2,
    maxTimestampHistoryAge: 2592000000,
    maxPageSize: 100
  }
}

/** sync_settings/access_settings: no whitelist, so the login server's key is accepted. */
export function syncAccessSettingsOf(): object {
  return { _id: 'access_settings', ipWhitelist: {}, apiKeyWhitelist: {} }
}

/** edge-info-server's serverConfig.json (read from its working directory). */
export function infoConfigOf(servers: Servers, secrets: StackSecrets): object {
  return {
    dbFullpath: couchUrl(secrets),
    httpPort: servers.info.port,
    httpHost: '127.0.0.1',
    infoServerAddress: '',
    infoServerApiKey: ''
  }
}

/**
 * edge-change-server's changeServerConfig.json (read from its working
 * directory). It runs with no Alchemy token and no service keys, so only the
 * chains it polls on public RPC nodes report changes.
 */
export function changeConfigOf(name: string, servers: Servers): object {
  return {
    instanceCount: 2,
    listenHost: '127.0.0.1',
    listenPort: servers.change.port,
    metricsHost: '127.0.0.1',
    metricsPort: servers.change.port + 1,
    publicUri: urlOf('change', name),
    alchemyAuthToken: '',
    serviceKeys: {}
  }
}

/**
 * edge-rates-server's serverConfig.json (read from its working directory).
 * `fixedRates` answers every rate from the config and the stack's
 * `rates_data` history, so no provider engine runs and no provider key
 * exists on the stack.
 */
export function ratesConfigOf(
  name: string,
  servers: Servers,
  secrets: StackSecrets,
  fixedRates: FixedRates
): object {
  return {
    couchUri: couchUrl(secrets),
    httpPort: servers.rates.port,
    httpHost: '127.0.0.1',
    infoServerAddress: urlOf('info', name),
    ratesServerAddress: loopbackOf(servers.rates.port),
    slackWebhookUrl: '',
    fixedRates
  }
}

/**
 * edge-push-server's pushServerConfig.json (read from its working
 * directory). `captureOnly` records each would-be push in `push-captures`
 * instead of sending it, so a capture-only stack (the default) has no
 * Firebase credential; a delivering one sends through the app key's
 * `adminsdk` (`pushAppKeyOf`).
 * RabbitMQ's guest user works on loopback only, and the broker listens on
 * loopback alone. `frameMax=8192`: RabbitMQ 4 refuses the client's default
 * 4096-byte frame, and 3.x (Ubuntu's archive) takes 8192 as well.
 */
export function pushConfigOf(
  servers: Servers,
  secrets: StackSecrets,
  deliver: boolean = false
): object {
  return {
    listenHost: '127.0.0.1',
    listenPort: servers.push.port,
    amqpUri: `amqp://guest:guest@127.0.0.1:${RABBIT_PORT}?frameMax=8192`,
    couchUri: couchUrl(secrets),
    captureOnly: !deliver
  }
}

/** push-settings/services: the price daemons read the stack's own rates server. */
export function pushServicesOf(servers: Servers): object {
  return {
    _id: 'services',
    ratesServer: loopbackOf(servers.rates.port),
    infuraProjectId: '',
    ipApiKey: '',
    slackUri: null
  }
}

/**
 * The app id every key a stack registers is under (the fixture's app pair and
 * the stack's own two), and the app key's push row names: the two must name
 * the same app.
 */
export const APP_KEY_APP_ID = 'edge'

/**
 * db_api_keys/<app key>, on a delivering stack: the app's devices register
 * under its key, and the publish daemon sends to them with its `adminsdk`,
 * the Firebase service account. The control server's key registration keeps
 * the `adminsdk` it finds.
 */
export function pushAppKeyOf(appApiKey: string, firebaseAdmin: object): object {
  return {
    _id: appApiKey,
    appId: APP_KEY_APP_ID,
    admin: false,
    adminsdk: firebaseAdmin
  }
}

/** db_api_keys/<pushAdminKey>: the control server's admin key on the push server. */
export function pushControlKeyOf(secrets: StackSecrets): object {
  return { _id: secrets.pushAdminKey, appId: 'edge-e2e-control', admin: true }
}

/**
 * edge-referral-server's serverConfig.json (read from its working
 * directory). Its optional services stay unset, so its routes answer with no
 * seed.
 */
export function referralConfigOf(
  servers: Servers,
  secrets: StackSecrets
): object {
  return {
    listenHost: '127.0.0.1',
    listenPort: servers.referral.port,
    couchUri: couchUrl(secrets),
    assetsHostname: '',
    edgeReportsServer: '',
    edgeReportsApiKey: '',
    googleAnalyticsId: '',
    ipApiKey: '',
    posthogProjectApiKey: ''
  }
}

/**
 * edge-logs-server's config.json (read from its working directory, by its
 * server and by its database setup, the unit's `pre`). It has no Slack
 * webhook, so a refused upload is only answered, never posted. Every field
 * the server defaults is written, so its config check finds nothing to add
 * and never rewrites the file.
 */
export function logsConfigOf(
  name: string,
  servers: Servers,
  secrets: StackSecrets
): object {
  return {
    listenHost: '127.0.0.1',
    listenPort: servers.logs.port,
    payloadLimitMb: '16mb',
    couchDbFullpath: couchUrl(secrets),
    infoServerAddress: urlOf('info', name),
    infoServerApiKey: ''
  }
}

/** The clusters edgeServersInternal lists for one service on a stack. */
const clusterOf = (url: string, value: unknown = true): object => ({
  clusters: [{ location: 'e2e', servers: { [url]: value } }]
})

/**
 * Rewrites the info server's default edgeServersInternal document so its
 * login, info, sync, rates, referral and logs lists name only the stack's
 * hosts. A rates entry keeps the defaults' shape (an empty username and
 * password).
 */
export function edgeServersInternalOf(defaults: any, name: string): object {
  const data = defaults?.data ?? {}
  const servers = data.servers ?? {}
  return {
    ...defaults,
    _id: 'edgeServersInternal',
    data: {
      ...data,
      servers: {
        ...servers,
        loginServers: clusterOf(urlOf('login', name)),
        infoServers: clusterOf(urlOf('info', name)),
        syncServers: clusterOf(urlOf('sync', name)),
        ratesServers: clusterOf(urlOf('rates', name), {
          username: '',
          password: ''
        }),
        referralServers: clusterOf(urlOf('referral', name)),
        logsServers: clusterOf(urlOf('logs', name))
      }
    }
  }
}
