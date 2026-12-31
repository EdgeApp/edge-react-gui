// Fakes for the stack tests: a relay (an exec standing in for the pinned
// `mason` binary's `ssh`, `scp` and `ssh-config`, and for rsync and git, each
// machine reached only with its owner's key, as Mason's relay does); an
// in-memory Space; an ACME client that issues a self-signed certificate
// through HTTP-01 challenges; a fetch that plays a stack's control and login
// servers; the pool's address pairs; and a local git repository standing in
// for the server modules.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import acme from 'acme-client'

import type { CacheContext } from '../compositions/cache'
import { defaultConfig, type RunnerConfig } from '../config'
import { Blocked } from '../errors'
import {
  type Exec,
  execFile,
  type ExecOptions,
  type ExecResult,
  relayRemote,
  type Remote
} from '../exec'
import { LIVE_STATES, type MachineState } from '../machines'
import type { LifecycleRule, SpaceKey, SpacesClient } from '../spaces'
import { checkoutCaptchaPath } from '../stacks/captcha'
import type { AcmeClient } from '../stacks/certs'
import { pairNameOf, POOL } from '../stacks/names'
import { HANDLE_FILE } from '../stacks/settings/layout'
import type { Servers } from '../stacks/stackServers'
import type { Space } from '../testingSecrets'
import type { FakeMason } from './fakeMason'

/** The path the fake relay answers as the pinned `mason` binary. */
export const FAKE_MASON_BIN = '/fake/mason-cli/bin/mason'

export interface RelayCall {
  file: string
  args: string[]
  input?: string
  /** The work key the call ran with (MASON_API_KEY). */
  key?: string
  /** For `mason ssh`: the machine and the command. */
  machine?: string
  command?: string
}

export interface FakeRelay {
  /** Stands in for the pinned mason binary, rsync and git. */
  exec: Exec
  calls: RelayCall[]
  /** Each machine's files, by machine id, then path. */
  files: Map<string, Map<string, string>>
  /** The answer for an ssh command, by a substring of it. */
  sshAnswers: Array<{ match: string; result: Partial<ExecResult> }>
  /** ssh `true` fails this many times before answering. */
  sshFailures: number
  /** Every scp fails. */
  scpFails: boolean
  /** The GUI checkout's e2e/stack has uncommitted changes. */
  dirtyCheckout: boolean
  /** The relay of machine ids on one work key, as relayRemote makes it. */
  relayFor: (key: string) => (machineId: string) => Remote
  /** Serves the machines' ACME challenge files over HTTP, else asks `next`. */
  fetchFn: (next: typeof fetch) => typeof fetch
  /** A machine's file, written as the stack would. */
  put: (machine: string, path: string, text: string) => void
}

/** The info server's default edgeServersInternal, as its source holds it. */
export const INFO_DEFAULTS = {
  _id: 'edgeServersInternal',
  data: {
    servers: {
      loginServers: {
        clusters: [
          { location: 'us', servers: { 'https://login.example.com': true } }
        ]
      },
      infoServers: {
        clusters: [
          { location: 'us', servers: { 'https://info.example.com': true } }
        ]
      },
      syncServers: {
        clusters: [
          { location: 'us', servers: { 'https://sync.example.com': true } }
        ]
      },
      ratesServers: {
        clusters: [
          {
            location: 'us',
            servers: {
              'https://rates.example.com': { username: 'u', password: 'p' }
            }
          }
        ]
      }
    }
  }
}

const CHALLENGE =
  /'(\/var\/lib\/edge-e2e\/acme\/\.well-known\/acme-challenge\/[A-Za-z0-9_-]+)'/

export function fakeRelay(mason: FakeMason): FakeRelay {
  const blockDir = mkdtempSync(join(tmpdir(), 'edge-e2e-relay-'))
  const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '' })
  const filesOf = (machine: string): Map<string, string> => {
    let files = relay.files.get(machine)
    if (files == null) {
      files = new Map()
      relay.files.set(machine, files)
    }
    return files
  }
  /** The machine, if `key` may reach it through the relay: its owner, while it lives. */
  const reach = (id: string, key: string | undefined): boolean => {
    const machine = mason.machines.find(item => item.id === id)
    return (
      machine != null &&
      machine.owner === key &&
      LIVE_STATES.includes(machine.state as MachineState)
    )
  }
  const refused = (id: string): ExecResult => ({
    code: 255,
    stdout: '',
    stderr: `mason: Mason answered 404: No test machine ${id}`
  })
  const ssh = (id: string, command: string, input?: string): ExecResult => {
    const files = filesOf(id)
    if (command === 'true' && relay.sshFailures > 0) {
      relay.sshFailures--
      return { code: 255, stdout: '', stderr: 'Connection refused' }
    }
    const answer = relay.sshAnswers.find(item => command.includes(item.match))
    if (answer != null)
      return { code: 0, stdout: '', stderr: '', ...answer.result }
    if (command === `cat ${HANDLE_FILE}`) {
      const text = files.get(HANDLE_FILE)
      return text == null
        ? {
            code: 1,
            stdout: '',
            stderr: `cat: ${HANDLE_FILE}: No such file or directory`
          }
        : ok(text)
    }
    if (command === `test -f ${HANDLE_FILE}`)
      return { code: files.has(HANDLE_FILE) ? 0 : 1, stdout: '', stderr: '' }
    if (command.includes(`cat > ${HANDLE_FILE}.new`)) {
      files.set(HANDLE_FILE, input ?? '')
      return ok()
    }
    const challenge = CHALLENGE.exec(command)
    if (challenge != null) {
      if (command.startsWith('rm -f')) files.delete(challenge[1])
      else files.set(challenge[1], input ?? '')
      return ok()
    }
    if (command.includes('cat > /etc/caddy/Caddyfile')) {
      files.set('/etc/caddy/Caddyfile', input ?? '')
      return ok()
    }
    if (command.includes('edgeServersInternal.json'))
      return ok(JSON.stringify(INFO_DEFAULTS))
    if (command.includes('/root/e2e-deploy.sh')) return ok('deploy: ok\n')
    return ok()
  }
  const relay: FakeRelay = {
    calls: [],
    files: new Map(),
    sshAnswers: [],
    sshFailures: 0,
    scpFails: false,
    dirtyCheckout: false,
    put: (machine, path, text) => filesOf(machine).set(path, text),
    exec: async (file: string, args: string[], options: ExecOptions = {}) => {
      const input = options.input == null ? undefined : String(options.input)
      const key = options.env?.MASON_API_KEY
      const call: RelayCall = { file, args, input, key }
      relay.calls.push(call)
      if (file === FAKE_MASON_BIN) {
        const [verb, ...rest] = args
        if (verb === 'ssh-config')
          return ok('Host tm-*\n  ProxyCommand mason ssh --proxy %h\n')
        if (verb === 'ssh') {
          const [id] = rest
          const dash = rest.indexOf('--')
          const command = dash < 0 ? '' : rest.slice(dash + 1).join(' ')
          call.machine = id
          call.command = command
          if (!reach(id, key)) return refused(id)
          return ssh(id, command, input)
        }
        if (verb === 'scp') {
          const [from, to] = rest
          const remoteSide = from.startsWith('tm-') ? from : to
          const id = remoteSide.slice(0, remoteSide.indexOf(':'))
          call.machine = id
          if (!reach(id, key)) return refused(id)
          if (relay.scpFails)
            return { code: 1, stdout: '', stderr: 'No such file' }
          if (from.startsWith('tm-')) writeFileSync(to, `copied from ${from}\n`)
          return ok()
        }
        return { code: 2, stdout: '', stderr: `the fake mason has no ${verb}` }
      }
      if (file === 'rsync') {
        const destination = args[args.length - 1]
        const id = destination.slice(0, destination.indexOf('@'))
        call.machine = id
        if (!reach(id, key)) return refused(id)
        return ok()
      }
      if (file === 'git' && args[0] === 'rev-parse')
        return ok(`${'c0de'.repeat(10)}\n`)
      if (file === 'git' && args[0] === 'status')
        return ok(relay.dirtyCheckout ? ' M e2e/stack/routes.ts\n' : '')
      return { code: 127, stdout: '', stderr: `the fake exec has no ${file}` }
    },
    relayFor: key => machineId =>
      relayRemote(
        machineId,
        { MASON_URL: 'https://mason.example.test', MASON_API_KEY: key },
        relay.exec,
        { masonBin: async () => FAKE_MASON_BIN, blockDir: () => blockDir }
      ),
    fetchFn: next =>
      (async (input: any, init?: any) => {
        const url = new URL(String(input))
        if (
          url.protocol === 'http:' &&
          url.pathname.startsWith('/.well-known/acme-challenge/')
        ) {
          const path = `/var/lib/edge-e2e/acme${url.pathname}`
          for (const files of relay.files.values()) {
            const text = files.get(path)
            if (text != null) return new Response(text, { status: 200 })
          }
          return new Response('not found', { status: 404 })
        }
        return await next(input, init)
      }) as typeof fetch
  }
  return relay
}

/** The pool's address pairs in a fake Mason: p01 … p32 (or the first `count`), free. */
export function addPool(mason: FakeMason, count = POOL.length): void {
  for (const name of POOL.slice(0, count))
    mason.pairs.push({
      name: pairNameOf(name),
      ip: `192.0.2.${Number(name.slice(1))}`,
      account: 'fixture-account',
      region: 'fixture-1',
      state: 'free'
    })
}

/** Answers a stack host's address from the fake Mason's pairs. */
export const lookupIn =
  (mason: FakeMason) =>
  async (host: string): Promise<string | undefined> =>
    mason.pairs.find(
      pair => pair.name === `*.${host.split('.').slice(1).join('.')}`
    )?.ip

/** An in-memory Space. */
/** A Space as Mason's TESTING_SPACE or DEV_SPACE parses (fixture names only). */
export const fixtureSpace = (accessKey: string, secretKey: string): Space => ({
  key: { accessKey, secretKey },
  bucket: 'fixture-bucket',
  region: 'fixture-1',
  endpoint: 'https://fixture-1.digitaloceanspaces.com'
})

export const TESTING_SPACE = fixtureSpace(
  'TESTACCESS',
  'test-space-secret-0001'
)
export const DEV_SPACE = fixtureSpace('DEVACCESS', 'test-dev-secret-0001')

/** The refusal a missing secret raises, as testingSecrets.ts words it. */
export const notInMason = (name: string, masonName: string): Blocked =>
  new Blocked(
    `secret ${name} is not among Mason's fixture-project secrets (${masonName})`
  )

interface FakePut {
  name: string
  contentType?: string
  acl: string
  /** Only when the caller wants it tried again. */
  retries?: true
}

export function fakeSpaces(): SpacesClient & {
  objects: Map<string, Buffer>
  buckets: Set<string>
  /** Every write, with its content type and ACL. */
  puts: FakePut[]
  /** Every object read. */
  gets: string[]
  /** The rules, by bucket. */
  lifecycles: Map<string, Array<LifecycleRule | undefined>>
  /**
   * Runs before each call that a key signs, with its method and the object, the
   * prefix or `?lifecycle`. One that throws has the call fail with nothing done.
   */
  onCall: (method: string, name: string) => void
} {
  const objects = new Map<string, Buffer>()
  const buckets = new Set<string>(['fixture-bucket'])
  const puts: FakePut[] = []
  const gets: string[] = []
  const lifecycles = new Map<string, Array<LifecycleRule | undefined>>()
  const need = (key: SpaceKey, method: string, name: string): void => {
    if (key.accessKey === '' || key.secretKey === '')
      throw new Error('unsigned')
    spaces.onCall(method, name)
  }
  const spaces: ReturnType<typeof fakeSpaces> = {
    objects,
    buckets,
    puts,
    gets,
    lifecycles,
    onCall: () => {},
    bucketExists: async bucket => buckets.has(bucket),
    createBucket: async (key, bucket) => {
      need(key, 'PUT', '')
      buckets.add(bucket)
    },
    getObject: async (key, bucket, object) => {
      need(key, 'GET', object)
      gets.push(`${bucket}/${object}`)
      return objects.get(`${bucket}/${object}`)
    },
    putObject: async (key, bucket, object, body, contentType, options) => {
      need(key, 'PUT', object)
      puts.push({
        name: `${bucket}/${object}`,
        contentType,
        acl: options?.acl ?? 'private',
        ...(options?.retries === true ? { retries: true } : {})
      })
      objects.set(`${bucket}/${object}`, Buffer.from(body))
    },
    objectExists: async (key, bucket, object) => {
      need(key, 'HEAD', object)
      return objects.has(`${bucket}/${object}`)
    },
    deleteObject: async (key, bucket, object) => {
      need(key, 'DELETE', object)
      objects.delete(`${bucket}/${object}`)
    },
    listObjects: async (key, bucket, prefix) => {
      need(key, 'LIST', prefix)
      return [...objects.keys()]
        .filter(name => name.startsWith(`${bucket}/${prefix}`))
        .map(name => name.slice(bucket.length + 1))
    },
    getLifecycle: async (key, bucket) => {
      need(key, 'GET', '?lifecycle')
      return lifecycles.get(bucket) ?? []
    },
    setLifecycle: async (key, bucket, rule) => {
      need(key, 'PUT', '?lifecycle')
      lifecycles.set(bucket, [rule])
    }
  }
  return spaces
}

// node-forge comes with acme-client and has no types here:

const forge: any = require('node-forge')

/** A self-signed PEM certificate valid until `notAfter`, naming `altNames` too. */
export function selfSignedPem(
  commonName: string,
  notAfter: Date,
  altNames: string[] = []
): string {
  const keys = forge.pki.rsa.generateKeyPair(1024)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(notAfter.getTime() - 90 * 24 * 3600 * 1000)
  cert.validity.notAfter = notAfter
  const attrs = [{ name: 'commonName', value: commonName }]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  if (altNames.length > 0)
    cert.setExtensions([
      {
        name: 'subjectAltName',
        altNames: altNames.map(value => ({ type: 2, value }))
      }
    ])
  cert.sign(keys.privateKey)
  return forge.pki.certificateToPem(cert)
}

export interface FakeAcme {
  acmeFor: (accountKey: string) => AcmeClient
  issued: number
  accountKeys: string[]
  /** The names each issued certificate's request asked for. */
  requested: string[][]
  /** The challenge types offered first, per issue. */
  priorities: string[][]
}

/**
 * An ACME client that answers each name of the request with an HTTP-01
 * challenge through the runner's create and remove functions, then issues a
 * self-signed certificate naming exactly the requested names.
 */
export function fakeAcme(now: () => Date, days = 90): FakeAcme {
  const fake: FakeAcme = {
    issued: 0,
    accountKeys: [],
    requested: [],
    priorities: [],
    acmeFor: accountKey => {
      fake.accountKeys.push(accountKey)
      return {
        auto: async options => {
          const domains = acme.crypto.readCsrDomains(options.csr)
          const names = [
            ...new Set([domains.commonName, ...(domains.altNames ?? [])])
          ].filter((name): name is string => name != null)
          fake.requested.push(names)
          fake.priorities.push(options.challengePriority)
          const challenges = names.map((name, i) => ({
            authz: { identifier: { type: 'dns', value: name } },
            challenge: { type: 'http-01', token: `token-${fake.issued}-${i}` },
            keyAuthorization: `token-${fake.issued}-${i}.thumbprint`
          }))
          for (const item of challenges)
            await options.challengeCreateFn(
              item.authz,
              item.challenge,
              item.keyAuthorization
            )
          for (const item of challenges)
            await options.challengeRemoveFn(
              item.authz,
              item.challenge,
              item.keyAuthorization
            )
          fake.issued++
          return selfSignedPem(
            domains.commonName ?? names[0],
            new Date(now().getTime() + days * 24 * 3600 * 1000),
            names
          )
        }
      }
    }
  }
  return fake
}

export interface FakeStack {
  fetchFn: typeof fetch
  requests: Array<{
    method: string
    url: string
    body?: any
    authorization?: string
  }>
  /** Control replies to /health with these unit states. */
  unitState: string
  /** The commit /health reports for each unit. */
  commits: Record<string, string>
  /** Login replies with this status_code. */
  loginStatus: number
}

/** A fetch playing a stack's control server and login server. */
export function fakeStack(): FakeStack {
  const stack: FakeStack = {
    requests: [],
    unitState: 'active',
    commits: {},
    loginStatus: 0,
    fetchFn: (async (input: any, init: any = {}) => {
      const url = String(input)
      const method = init.method ?? 'GET'
      const body = init.body == null ? undefined : JSON.parse(init.body)
      stack.requests.push({
        method,
        url,
        body,
        authorization: init.headers?.authorization
      })
      const reply = (status: number, value: unknown): Response =>
        new Response(JSON.stringify(value), {
          status,
          headers: { 'content-type': 'application/json' }
        })
      if (url.endsWith('/health')) {
        const units: any = {}
        for (const name of ['login', 'sync', 'info', 'change']) {
          units[name] = {
            unit: `edge-e2e-${name}`,
            state: stack.unitState,
            commit: stack.commits[name]
          }
        }
        return reply(200, { active: stack.unitState === 'active', units })
      }
      if (url.endsWith('/login/api-keys'))
        return reply(200, { restarted: ['edge-e2e-info'] })
      if (url.endsWith('/world/restore'))
        return reply(200, { restored: body?.world })
      if (url.includes('/api/v2/login/'))
        return reply(200, {
          status_code: stack.loginStatus,
          message: 'ok',
          results: {}
        })
      return reply(404, { message: 'no route' })
    }) as typeof fetch
  }
  return stack
}

export interface ServerRepo {
  path: string
  head: string
  /** A branch with an extra commit: jon/infoChange. */
  branchCommit: string
  servers: Servers
  serversJsonText: string
  cache: (dir: string) => CacheContext
}

/** One local git repository standing in for every server module. */
export function serverRepo(): ServerRepo {
  const path = mkdtempSync(join(tmpdir(), 'edge-e2e-servers-'))
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim()
  git('init', '--quiet', '--initial-branch=master')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  mkdirSync(join(path, 'src', 'defaultJson', 'dbInfo'), { recursive: true })
  writeFileSync(
    join(path, 'src', 'defaultJson', 'dbInfo', 'edgeServersInternal.json'),
    JSON.stringify({
      _id: 'edgeServersInternal',
      data: {
        servers: {
          loginServers: {
            clusters: [
              {
                location: 'us',
                servers: { 'https://login.example.com': true }
              }
            ]
          },
          infoServers: {
            clusters: [
              { location: 'us', servers: { 'https://info.example.com': true } }
            ]
          },
          syncServers: {
            clusters: [
              { location: 'us', servers: { 'https://sync.example.com': true } }
            ]
          },
          ratesServers: {
            clusters: [
              {
                location: 'us',
                servers: {
                  'https://rates.example.com': { username: 'u', password: 'p' }
                }
              }
            ]
          }
        }
      }
    })
  )
  writeFileSync(join(path, 'package.json'), '{"name":"server"}\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'first')
  const head = git('rev-parse', 'HEAD')
  git('checkout', '--quiet', '-b', 'jon/infoChange')
  writeFileSync(join(path, 'CHANGE'), 'a visible change\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'change')
  const branchCommit = git('rev-parse', 'HEAD')
  git('checkout', '--quiet', 'master')
  const servers: Servers = {
    login: {
      module: 'edge-login-server',
      commit: head,
      port: 8010,
      install: 'npm ci --ignore-scripts',
      build: 'npm run build',
      main: 'lib/index.js',
      databases: ['login-*']
    },
    sync: {
      module: 'edge-sync-server',
      commit: head,
      port: 8020,
      install: 'npx --yes yarn@1 install --frozen-lockfile --ignore-scripts',
      build: 'npx --yes yarn@1 build.lib',
      main: 'lib/index.js',
      databases: ['sync_settings', 'sync_store']
    },
    info: {
      module: 'edge-info-server',
      commit: head,
      port: 8030,
      install: 'npm ci --ignore-scripts',
      build: 'npm run build',
      main: 'lib/indexInfo.js',
      databases: ['info_data', 'info_keys']
    },
    change: {
      module: 'edge-change-server',
      commit: head,
      port: 8040,
      install: 'npx --yes yarn@1 install --frozen-lockfile --ignore-scripts',
      build: 'npx --yes yarn@1 build',
      main: 'lib/index.js',
      databases: []
    },
    rates: {
      module: 'edge-rates-server',
      commit: head,
      port: 8050,
      install: 'npx --yes yarn@1 install --frozen-lockfile --ignore-scripts',
      build: 'npx --yes yarn@1 build.lib',
      main: 'lib/v3/index.js',
      pre: 'lib/v3/setupDatabases.js',
      databases: ['rates_settings', 'rates_data']
    },
    push: {
      module: 'edge-push-server',
      commit: head,
      port: 8060,
      install: 'npx --yes yarn@1 install --frozen-lockfile --ignore-scripts',
      build: 'npx --yes yarn@1 build',
      main: 'lib/server/index.js',
      after: ['rabbitmq-server.service'],
      daemons: [
        { name: 'publish', main: 'lib/daemons/publishDaemon.js' },
        { name: 'price-level', main: 'lib/daemons/priceLevelDaemon.js' },
        { name: 'price-change', main: 'lib/daemons/priceChangeDaemon.js' }
      ],
      databases: ['push-*', 'db_api_keys', 'db_devices', 'db_user_settings']
    },
    referral: {
      module: 'edge-referral-server',
      commit: head,
      port: 8070,
      install: 'npx --yes yarn@1 install --frozen-lockfile --ignore-scripts',
      build: 'npx --yes yarn@1 build.server',
      main: 'lib/server/indexReferral.js',
      pre: 'lib/server/dbInit.js',
      databases: ['referral_*']
    },
    logs: {
      module: 'edge-logs-server',
      commit: head,
      port: 8080,
      install: 'npx --yes yarn@1 install --frozen-lockfile --ignore-scripts',
      build: 'npx --yes yarn@1 build.lib',
      main: 'lib/indexApi.js',
      pre: 'lib/bin/setupDatabases.js',
      databases: ['logs_records', 'logs_login']
    }
  }
  return {
    path,
    head,
    branchCommit,
    servers,
    serversJsonText: JSON.stringify(servers),
    cache: dir => ({
      dir,
      exec: execFile,
      say: () => undefined,
      remoteFor: () => path
    })
  }
}

/** A GUI checkout with the control server, a world, the API-key fixture's app pair, `fixture-key-1`, and the CAPTCHA modes. */
export function guiCheckout(): { path: string; apiKeysPath: string } {
  const path = mkdtempSync(join(tmpdir(), 'edge-e2e-gui-'))
  mkdirSync(join(path, 'e2e', 'stack'), { recursive: true })
  writeFileSync(
    join(path, 'e2e', 'stack', 'server.js'),
    "import './server.ts'\n"
  )
  mkdirSync(join(path, 'e2e', 'fixtures', 'worlds', 'hello'), {
    recursive: true
  })
  writeFileSync(
    join(path, 'e2e', 'fixtures', 'worlds', 'hello', 'accounts.json'),
    '[]\n'
  )
  mkdirSync(join(path, 'e2e', 'fixtures', 'stack'), { recursive: true })
  const apiKeysPath = join(path, 'e2e', 'fixtures', 'stack', 'apiKeys.json')
  const app = { apiKey: 'fixture-key-1', apiSecret: '1'.repeat(64) }
  writeFileSync(apiKeysPath, JSON.stringify({ app }))
  copyFileSync(
    checkoutCaptchaPath(join(__dirname, '..', '..', '..')),
    checkoutCaptchaPath(path)
  )
  return { path, apiKeysPath }
}

/** A runner config rooted in a temp HOME. */
export function testConfig(): RunnerConfig {
  const home = mkdtempSync(join(tmpdir(), 'edge-e2e-home-'))
  return defaultConfig({ HOME: home })
}

// ---- compositions and builds ----------------------------------------------

/** Git with a fixed identity and none of the developer's own settings. */
export const FIXTURE_GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com'
}

export function fixtureGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: FIXTURE_GIT_ENV
  }).trim()
}

/** Writes files and commits them, answering the commit. */
export function commitFiles(
  cwd: string,
  files: Record<string, string | object>,
  message: string
): string {
  for (const [name, value] of Object.entries(files)) {
    const path = join(cwd, name)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(
      path,
      typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`
    )
  }
  fixtureGit(cwd, 'add', '-A')
  fixtureGit(cwd, 'commit', '--quiet', '--no-gpg-sign', '-m', message)
  return fixtureGit(cwd, 'rev-parse', 'HEAD')
}

export const E2E_MASONFILE = `export function setup(m) {
  m.workflow('build', {
    params: {
      e2e: { type: 'boolean', default: false },
      maestro: { type: 'boolean', default: false }
    }
  })
}
`
/** A GUI Masonfile whose e2e builds are the develop app unless asked for production. */
export const DEVELOP_MASONFILE = `export function setup(m) {
  m.workflow('build', {
    params: {
      e2e: { type: 'boolean', default: false },
      maestro: { type: 'boolean', default: false },
      production: { type: 'boolean', default: false }
    }
  })
}
`
export const OLD_MASONFILE = `export function setup(m) {
  m.workflow('build', { params: { maestro: { type: 'boolean', default: false } } })
}
`

/** A module Masonfile carrying the pack workflow. */
export const PACK_MASONFILE = `export function setup(m) {
  m.workflow('build', {
    params: {
      pack: {
        type: 'boolean',
        default: false,
        description: 'Pack this commit and upload it to balls.edge.app'
      },
      pins: {
        type: 'text',
        default: '{}',
        description: 'JSON map of package name to tarball URL, pinned before packing'
      },
      pinsIntegrity: {
        type: 'text',
        default: '{}',
        description: "JSON map of each pinned package to its tarball's sha512 integrity"
      }
    }
  })
}
`
/** A pack workflow from before pinsIntegrity: packed locally. */
export const PINS_ONLY_MASONFILE = `export function setup(m) {
  m.workflow('build', {
    params: {
      pack: { type: 'boolean', default: false },
      pins: { type: 'text', default: '{}' }
    }
  })
}
`
/** A Masonfile with a pack param but no pins: not the pack workflow. */
export const PACK_ONLY_MASONFILE = `export function setup(m) {
  m.workflow('build', { params: { pack: { type: 'boolean', default: false } } })
}
`

export const M2_CORE_URL =
  'https://balls.edge.app/edge-core-js-2.55.1-450381de.tgz'
const registryTarball = (name: string, version: string): string =>
  `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`
/** A registry version's integrity: sha512 of its name, for a stable fixture. */
export const registryIntegrity = (name: string, version: string): string =>
  `sha512-${createHash('sha512').update(`${name}@${version}`).digest('base64')}`

export interface ModuleWorld {
  base: string
  /** Each module's origin: a bare repository for the GUI, a working one otherwise. */
  origins: Record<string, string>
  /** The GUI's working repository, which pushes to its bare origin. */
  guiWork: string
  commits: Record<string, string>
  registry: Record<string, any>
  cache: (dir?: string, token?: string) => CacheContext
  /** Moves the GUI's origin branch to a new commit (another machine pushed). */
  pushGui: (branch: string, files: Record<string, string | object>) => string
}

/**
 * Local origins for the modules a composition names: the GUI (bare, so
 * build branches can be pushed to it), edge-core-js, edge-sync-client,
 * edge-currency-accountbased, zcash-native and edge-login-ui-rn. Each
 * module's `paul/masonPack` (accountbased's `paul/masonPackWide`, on
 * `paul/widen`) adds the pack workflow's Masonfile.
 */
export function moduleWorld(): ModuleWorld {
  const base = mkdtempSync(join(tmpdir(), 'edge-e2e-world-'))
  const commits: Record<string, string> = {}
  const origins: Record<string, string> = {}
  const repo = (name: string): string => {
    const path = join(base, name)
    mkdirSync(path)
    fixtureGit(path, 'init', '--quiet', '--initial-branch=master')
    origins[name] = path
    return path
  }

  // The GUI: master and paul/e2eStackSwitch carry the e2e param; develop does not.
  const guiWork = repo('gui-work')
  const guiPkg = {
    name: 'edge-react-gui',
    version: '4.40.0',
    dependencies: {
      'edge-core-js': '^2.55.1',
      'edge-currency-accountbased': '^4.108.0',
      'edge-login-ui-rn': '^3.0.0',
      'zcash-native': '^0.1.1'
    },
    devDependencies: { 'zcash-native': '^0.1.1' },
    peerDependencies: { 'zcash-native': '*' }
  }
  const guiLock = {
    name: 'edge-react-gui',
    lockfileVersion: 3,
    packages: {
      '': { name: 'edge-react-gui', version: '4.40.0' },
      'node_modules/edge-core-js': { version: '2.55.1', resolved: M2_CORE_URL },
      'node_modules/edge-currency-accountbased': {
        version: '4.108.0',
        resolved: registryTarball('edge-currency-accountbased', '4.108.0'),
        peerDependencies: { 'zcash-native': '^0.1.1' }
      },
      'node_modules/edge-login-ui-rn': {
        version: '3.0.0',
        resolved: registryTarball('edge-login-ui-rn', '3.0.0')
      },
      'node_modules/zcash-native': {
        version: '0.1.1',
        resolved: registryTarball('zcash-native', '0.1.1')
      },
      'node_modules/edge-sync-client': { version: '0.2.8' },
      'node_modules/some-lib/node_modules/odd-peer': {
        version: '1.0.0',
        peerDependencies: { 'edge-core-js': 'github:EdgeApp/edge-core-js' }
      }
    }
  }
  commits.guiOld = commitFiles(
    guiWork,
    {
      'package.json': guiPkg,
      'package-lock.json': guiLock,
      'Masonfile.ts': OLD_MASONFILE
    },
    'old gui'
  )
  fixtureGit(guiWork, 'branch', 'develop')
  commits.gui = commitFiles(guiWork, { 'Masonfile.ts': E2E_MASONFILE }, 'm2')
  fixtureGit(guiWork, 'branch', 'paul/e2eStackSwitch')
  fixtureGit(guiWork, 'tag', 'v4.40.0')
  origins['edge-react-gui'] = join(base, 'edge-react-gui.git')
  execFileSync(
    'git',
    ['clone', '--quiet', '--bare', guiWork, origins['edge-react-gui']],
    {
      env: FIXTURE_GIT_ENV
    }
  )
  fixtureGit(guiWork, 'remote', 'add', 'origin', origins['edge-react-gui'])
  fixtureGit(guiWork, 'fetch', '--quiet', 'origin')

  const core = repo('edge-core-js')
  commits.core = commitFiles(
    core,
    {
      'package.json': {
        name: 'edge-core-js',
        version: '2.56.0',
        main: './lib/index.js',
        dependencies: { 'edge-sync-client': '^0.2.9' }
      }
    },
    'core'
  )
  fixtureGit(core, 'checkout', '--quiet', '-b', 'jon/fixLogin')
  commits.coreFix = commitFiles(core, { 'fix.txt': 'fixed\n' }, 'fix')
  fixtureGit(core, 'checkout', '--quiet', 'master')

  const sync = repo('edge-sync-client')
  commits.sync = commitFiles(
    sync,
    { 'package.json': { name: 'edge-sync-client', version: '0.2.9' } },
    'sync'
  )
  fixtureGit(sync, 'branch', 'paul/sync')

  const accountbased = repo('edge-currency-accountbased')
  commits.accountbased = commitFiles(
    accountbased,
    {
      'package.json': {
        name: 'edge-currency-accountbased',
        version: '4.109.0',
        dependencies: { 'zcash-native': '^0.1.1' },
        devDependencies: { 'zcash-native': '^0.1.1' },
        optionalDependencies: { 'zcash-native': '^0.1.1' },
        peerDependencies: { 'zcash-native': '^0.1.1' }
      }
    },
    'accountbased'
  )
  fixtureGit(accountbased, 'checkout', '--quiet', '-b', 'paul/widen')
  commits.accountbasedWide = commitFiles(
    accountbased,
    {
      'package.json': {
        name: 'edge-currency-accountbased',
        version: '4.109.1',
        dependencies: { 'zcash-native': '^0.1.1 || ^0.2.0' },
        peerDependencies: { 'zcash-native': '^0.1.1 || ^0.2.0' }
      }
    },
    'widen'
  )
  fixtureGit(accountbased, 'checkout', '--quiet', '-b', 'paul/noZcash')
  commits.accountbasedNoZcash = commitFiles(
    accountbased,
    {
      'package.json': {
        name: 'edge-currency-accountbased',
        version: '4.109.2',
        peerDependencies: { 'zcash-native': '*' }
      }
    },
    'no zcash'
  )
  fixtureGit(accountbased, 'checkout', '--quiet', 'master')

  const zcash = repo('zcash-native')
  commits.zcashOld = commitFiles(
    zcash,
    { 'package.json': { name: 'zcash-native', version: '0.1.1' } },
    '0.1.1'
  )
  fixtureGit(zcash, 'branch', 'paul/nodePlugins')
  commits.zcash = commitFiles(
    zcash,
    { 'package.json': { name: 'zcash-native', version: '0.2.0' } },
    '0.2.0'
  )

  const loginUi = repo('edge-login-ui-rn')
  commits.loginUi = commitFiles(
    loginUi,
    { 'package.json': { name: 'edge-login-ui-rn', version: '3.0.0' } },
    'login ui'
  )
  fixtureGit(loginUi, 'branch', 'paul/same')

  // Branches whose commits carry the pack workflow:
  const withWorkflow = (
    path: string,
    from: string,
    branch: string,
    masonfile = PACK_MASONFILE
  ): string => {
    fixtureGit(path, 'checkout', '--quiet', '-b', branch, from)
    const commit = commitFiles(path, { 'Masonfile.ts': masonfile }, branch)
    fixtureGit(path, 'checkout', '--quiet', 'master')
    return commit
  }
  commits.coreMason = withWorkflow(core, commits.core, 'paul/masonPack')
  commits.corePackOnly = withWorkflow(
    core,
    commits.core,
    'paul/packOnly',
    PACK_ONLY_MASONFILE
  )
  commits.corePinsOnly = withWorkflow(
    core,
    commits.core,
    'paul/pinsOnly',
    PINS_ONLY_MASONFILE
  )
  commits.syncMason = withWorkflow(sync, commits.sync, 'paul/masonPack')
  commits.zcashMason = withWorkflow(zcash, commits.zcash, 'paul/masonPack')
  commits.zcashOldMason = withWorkflow(
    zcash,
    commits.zcashOld,
    'paul/masonPackOld'
  )
  commits.accountbasedMason = withWorkflow(
    accountbased,
    commits.accountbasedWide,
    'paul/masonPackWide'
  )

  const entry = (name: string, version: string, extra: object = {}): any => ({
    name,
    version,
    dist: {
      tarball: registryTarball(name, version),
      integrity: registryIntegrity(name, version)
    },
    ...extra
  })
  const registry: Record<string, any> = {
    'edge-core-js/2.55.1': entry('edge-core-js', '2.55.1', {
      gitHead: commits.core
    }),
    'edge-core-js/2.57.0': entry('edge-core-js', '2.57.0', {
      dependencies: { 'edge-sync-client': '^0.2.9' }
    }),
    'edge-currency-accountbased/4.108.0': entry(
      'edge-currency-accountbased',
      '4.108.0',
      { peerDependencies: { 'zcash-native': '^0.1.1' } }
    ),
    'edge-currency-accountbased/4.110.0': entry(
      'edge-currency-accountbased',
      '4.110.0',
      { peerDependencies: { 'zcash-native': '^0.2.0' } }
    ),
    'zcash-native/0.1.1': entry('zcash-native', '0.1.1'),
    'zcash-native/0.2.0': entry('zcash-native', '0.2.0'),
    'edge-login-ui-rn/3.0.0': entry('edge-login-ui-rn', '3.0.0', {
      gitHead: commits.loginUi
    }),
    'edge-login-ui-rn/3.1.0': entry('edge-login-ui-rn', '3.1.0')
  }

  return {
    base,
    origins,
    guiWork,
    commits,
    registry,
    cache: (dir = mkdtempSync(join(tmpdir(), 'edge-e2e-mcache-')), token) => ({
      dir,
      exec: execFile,
      token,
      say: () => undefined,
      remoteFor: module => origins[module] ?? join(base, 'missing', module)
    }),
    pushGui: (branch, files) => {
      fixtureGit(guiWork, 'checkout', '--quiet', '-B', branch, commits.gui)
      const commit = commitFiles(guiWork, files, `push ${branch}`)
      fixtureGit(
        guiWork,
        'push',
        '--quiet',
        '--force',
        'origin',
        `HEAD:refs/heads/${branch}`
      )
      fixtureGit(guiWork, 'checkout', '--quiet', 'master')
      return commit
    }
  }
}

export interface FakeRegistry {
  fetchFn: typeof fetch
  urls: string[]
}

/**
 * A fetch playing the npm registry (from `entries`) and the dev Space's
 * public base (from `served`, by object name).
 */
export function fakeRegistry(
  entries: Record<string, any>,
  served: (name: string) => Buffer | undefined = () => undefined
): FakeRegistry {
  const fake: FakeRegistry = {
    urls: [],
    fetchFn: (async (input: any) => {
      const url = String(input)
      fake.urls.push(url)
      const registry = /^https:\/\/registry\.npmjs\.org\/(.+)$/.exec(url)
      if (registry != null) {
        const value = entries[registry[1].replace('%2f', '/')]
        return value == null
          ? new Response('{"error":"not found"}', { status: 404 })
          : new Response(JSON.stringify(value), { status: 200 })
      }
      const ball = /^https:\/\/balls\.edge\.app\/(.+)$/.exec(url)
      const bytes = ball == null ? undefined : served(ball[1])
      return bytes == null
        ? new Response('missing', { status: 404 })
        : new Response(bytes, { status: 200 })
    }) as typeof fetch
  }
  return fake
}

export interface ScriptedCall {
  file: string
  args: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** For `sh -c`: the command after its PATH prefix. */
  command?: string
}

export interface ScriptedExec {
  exec: Exec
  calls: ScriptedCall[]
  /** Commands `command -v` does not find. */
  missing: Set<string>
  /** The version `xcodebuild -version` answers. */
  xcode: string
  /** A command (by substring) that fails, with its output. */
  fail?: { match: string; code: number; output: string }
  /** Answers for git calls, by a substring of the joined args, before real git runs. */
  gitAnswers: Array<{ match: string; result: ExecResult }>
}

const PATH_PREFIX = /^(?:export SDKROOT=.*?; )?export PATH="[^"]*:\$PATH"; /

/**
 * Real git; npm, npx and shell steps scripted: `npm install
 * --package-lock-only` rewrites the lockfile, an install makes
 * node_modules, `npm pack` writes one tarball, `command -v` finds every
 * command but `missing`.
 */
export function scriptedExec(): ScriptedExec {
  const fake: ScriptedExec = {
    calls: [],
    missing: new Set(),
    xcode: '26.1',
    gitAnswers: [],
    exec: async (file, args, options = {}) => {
      const shell = file === 'sh' && args[0] === '-c'
      const command = shell
        ? args[1].replace(PATH_PREFIX, '')
        : file === 'npm' || file === 'tar'
        ? `${file} ${args.join(' ')}`
        : undefined
      fake.calls.push({
        file,
        args,
        cwd: options.cwd,
        env: options.env,
        command
      })
      const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '' })
      if (file === 'git') {
        const joined = args.join(' ')
        const answer = fake.gitAnswers.find(item => joined.includes(item.match))
        if (answer != null) return answer.result
        return await execFile(file, args, options)
      }
      if (file === 'xcodebuild')
        return ok(`Xcode ${fake.xcode}\nBuild version 1A1\n`)
      if (command == null)
        return { code: 127, stdout: '', stderr: `no ${file}` }
      if (fake.fail != null && command.includes(fake.fail.match))
        return { code: fake.fail.code, stdout: fake.fail.output, stderr: '' }
      const cwd = options.cwd ?? '.'
      const commandV = /^command -v (\S+)$/.exec(command)
      if (commandV != null) {
        return fake.missing.has(commandV[1])
          ? { code: 1, stdout: '', stderr: '' }
          : ok(`/usr/bin/${commandV[1]}\n`)
      }
      if (command.startsWith('npm install --package-lock-only')) {
        const pkg = readFileSync(join(cwd, 'package.json'), 'utf8')
        writeFileSync(
          join(cwd, 'package-lock.json'),
          `${JSON.stringify(
            { lockfileVersion: 3, from: JSON.parse(pkg) },
            null,
            2
          )}\n`
        )
        return ok()
      }
      if (/^(npm ci|npx --yes yarn@1\.22\.22 install)/.test(command)) {
        mkdirSync(join(cwd, 'node_modules'), { recursive: true })
        return ok()
      }
      const pack =
        /^npm pack --ignore-scripts=false --pack-destination (\S+)$/.exec(
          command
        )
      if (pack != null) {
        const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
        writeFileSync(
          join(cwd, pack[1], `${String(pkg.name)}-${String(pkg.version)}.tgz`),
          `tarball ${JSON.stringify(pkg)}`
        )
        return ok()
      }
      return ok()
    }
  }
  return fake
}
