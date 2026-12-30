// A fake Mason: the builds server's runs, builds and build download, a devices
// target's `/api/v2/test-devices` (devices, leases, commands, reads, blobs,
// apps, artifacts, the stream, error envelopes, request-id replay), the
// project list and the secrets of `fixture-project`, the testing secrets'
// project (each key its own principal, its permissions and project scopes
// checked as Mason checks them, the list filtered to its scopes) and the
// test machines, address pairs and snapshots (a machine's owner is the key
// that made it; any other key meets `404 No test machine <id>`; the list
// keeps every state, `destroyed` included, as Mason's does), as a local HTTPS
// server with a self-signed certificate, which Mason's real library drives,
// its pin check included: `target()` serves the fake once and answers the
// work target for it, and `master()` opens the library's client of the master
// on it, with short waits between its retries. `fault` breaks the master's
// answers as a gateway or a connection does. `serveSpace` stands in for the
// Space a build download redirects to.
//
// A requested run starts `queued`; each GET of it counts a poll, and after
// `pollsToFinish` polls (unless `hold` keeps it running) it ends
// `finishStatus` (or the reason `failRun` gives) and, when that succeeded,
// publishes an e2e build of its commit for each of `publish`, of the app the
// Masonfile builds: app.edge.develop when the run sent `production: false`,
// else co.edgesecure.app (as before the production param). A pack run
// (`params.pack` true) instead ends with `build` and `upload` stages, the
// upload stage's output being the Masonfile's pack record.

import { createHash, generateKeyPairSync, X509Certificate } from 'node:crypto'
import { createServer, type Server } from 'node:https'
import type { AddressInfo, LookupFunction, Socket } from 'node:net'
import * as tls from 'node:tls'

import { MasonMaster, type MasterConnectOptions } from '@edge.app/mason'

import type { MasonBuild, MasonPackRecord } from '../compositions/build/mason'
import { integrity, tarballName } from '../compositions/build/tarball'
import { type MasonTarget, TESTER_KEY, workKeyOf } from '../mason'
import { type Master, type MasterOptions, openMaster } from '../masonClient'

// node-forge comes with acme-client and has no types here:

const forge: any = require('node-forge')

export interface FakeRun {
  id: string
  project: string
  workflow: string
  branch: string
  requested_commit: string
  status: string
  params: Record<string, unknown>
  reason?: string
  started?: number
  finished?: number
  polls: number
  stages?: Array<{ name: string; status: string; output?: unknown }>
}

/** A request as the fake's server reads it. */
export interface FakeRequest {
  method: string
  url: URL
  headers: Record<string, string>
  body?: Buffer
}

export interface FakeResponse {
  status: number
  headers: Record<string, string>
  body: Buffer
}

/**
 * What breaks one call to the master: a status answered by a gateway, a
 * connection dropped before Mason takes the request (`drop`) or after, so
 * that its answer is lost (`lose`), no answer ever (`silent`), or an answer
 * of the test's own.
 */
export type FakeFault = number | 'drop' | 'lose' | 'silent' | FakeResponse

/** An answer of the test's own: a status, and a body as it is sent. */
export const answerOf = (status: number, body: string): FakeResponse => ({
  status,
  headers: {},
  body: Buffer.from(body)
})

/** How a test opens the library's client of the fake's master. */
export interface FakeMasterOptions {
  key?: string
  target?: Partial<MasonTarget>
  /** The waits before the library's own retries: its three, made short. */
  retryDelays?: number[]
  /** The library's limit on a silent call, 120 s unless given. */
  limitMs?: number
  /** Aborts every call. */
  signal?: AbortSignal
  /** Resolves the fake's host, so that a lookup or a connect can fail. */
  lookup?: LookupFunction
}

export interface FakeMason {
  /** Breaks a call to the master, when it answers a fault for it. */
  fault?: (request: FakeRequest) => FakeFault | undefined
  /** Opens the library's client of this fake's master. */
  master: (options?: FakeMasterOptions) => Promise<Master>
  /**
   * An `openMaster` for code that opens the master itself: its messages name
   * the target it is given, and its calls reach this fake with that target's
   * key, through the library's client.
   */
  open: (options: MasterOptions) => Master
  requests: Array<{
    method: string
    path: string
    body?: any
    authorization?: string
  }>
  builds: MasonBuild[]
  runs: FakeRun[]
  /** Answer POST /api/v2/runs with 400 `Unknown parameter e2e`. */
  unknownE2e: boolean
  /** Answer POST /api/v2/runs with this status and error. */
  refuse?: { status: number; error: string }
  /** Answer every request with this status (401, 403). */
  deny?: number
  pollsToFinish: number
  finishStatus: string
  finishReason?: string
  publish: string[]
  /** Keeps a polled run running while this answers true. */
  hold?: (run: FakeRun) => boolean
  /** Fails a run with the reason this answers, if any. */
  failRun?: (run: FakeRun) => string | undefined
  /** The version each packed commit has, by commit (its package is the project). */
  packVersions: Record<string, string>
  /** A pack run's upload output; by default the record of `packVersions`. */
  packOutput: (run: FakeRun) => unknown
  /** Each requested run and each finished one, in order. */
  log: string[]
  /** Adds a run as if another caller had requested it. */
  addRun: (
    run: Partial<FakeRun> & { branch: string; requested_commit: string }
  ) => FakeRun
  /** Adds a published build. */
  addBuild: (
    build: Partial<MasonBuild> & {
      branch: string
      commit: string
      platform: string
    }
  ) => MasonBuild
  /** The devices target's state and script. */
  devices: FakeDevices
  /** Mason's API keys: bearer → its permissions and project scopes. */
  principals: Map<string, FakePrincipal>
  /** Each project's secret variants, by project. */
  secrets: Record<string, FakeSecret[]>
  /** Adds a variant to the testing secrets' project (configs empty: the default). */
  addSecret: (
    name: string,
    value: string,
    options?: { configs?: string[]; as?: 'value' | 'text' | 'contents' }
  ) => FakeSecret
  /** Test machines, each owned by the key that made it. */
  machines: FakeMachine[]
  /** Adds a machine of `owner`'s (a key), `ready` unless given. */
  addMachine: (owner: string, machine?: Partial<FakeMachine>) => FakeMachine
  /** The states each new machine passes through, one per GET of it. */
  machineSteps: string[]
  /**
   * How many reads of a new ready machine leave its address pair out, as
   * Mason has answered a machine ready before its pair was attached.
   */
  pairLateReads: number
  /** Where Mason places a machine without a pair, whatever region it asks for (unset: the asked region). */
  placeIn?: string
  /** Address pairs. */
  pairs: FakePair[]
  /** Snapshots (they have no owner). */
  snapshots: FakeSnapshot[]
  /** The states each new snapshot passes through, one per GET of it. */
  snapshotSteps: string[]
  /** Where a build download redirects (a `serveSpace` URL), else it answers 200 itself. */
  downloadRedirect?: string
  /** A build's bytes, by id. */
  buildBytes: (id: number) => Buffer
  /** Serves the fake over HTTPS. */
  serve: (
    port?: number
  ) => Promise<{ url: string; pin: string; close: () => Promise<void> }>
  /**
   * The work target of this fake, served on 127.0.0.1 at the first call. Its
   * sockets hold no test process open, so nothing has to close it.
   */
  target: (overrides?: Partial<MasonTarget>) => Promise<MasonTarget>
  /** The target once served, for code that cannot wait. */
  served?: MasonTarget
  /** The answer to a request, or a dropped connection (for `serve`). */
  answer: (
    request: FakeRequest
  ) => Promise<FakeResponse | typeof DROP | typeof SILENT>
}

/** A test machine. `steps` are the states its next GETs move it through. */
export interface FakeMachine {
  id: string
  owner: string
  state: string
  reason?: string
  region: string
  purpose: string
  labels: string[]
  createdAt: number
  expiresAt: number
  addressPair?: { name: string; ip: string }
  fromSnapshot?: string
  request?: any
  steps: string[]
  log: string
  /** Reads left that show this ready machine without its address pair. */
  pairLate?: number
}

export interface FakePair {
  name: string
  ip: string
  account: string
  region: string
  state: string
  machine?: string
  reason?: string
}

export interface FakeSnapshot {
  id: string
  name: string
  machine: string
  region: string
  regions: string[]
  state: string
  mode: string
  ttlHours?: number
  steps: string[]
}

/** One API key's principal: what it may do, and on which projects. */
export interface FakePrincipal {
  permissions: string[]
  /** The projects its scopes name. */
  projects: string[]
}

/** One secret variant, and the field its contents are answered in. */
export interface FakeSecret {
  id: number
  name: string
  configs: string[]
  value: string
  as: 'value' | 'text' | 'contents'
}

/** The work key (the devices key) and the tester key every test uses. */
export const TEST_WORK_KEY = 'test-devices-key-0001'
export const TEST_TESTER_KEY = 'test-tester-key-0001'

/** The work key's permissions, as a developer's work key holds them. */
export const WORK_PERMISSIONS = [
  'builds.read',
  'projects.read',
  'runs.read',
  'runs.request',
  'testDevices.read',
  'testDevices.lease',
  'testMachines.lease'
]

/** A Space secret's JSON, as J11 wrote TESTING_SPACE and DEV_SPACE. */
export const spaceJson = (
  accessKeyId: string,
  secretAccessKey: string
): string =>
  JSON.stringify({
    accessKeyId,
    secretAccessKey,
    bucket: 'fixture-bucket',
    region: 'fixture-1'
  })

/** The fake's project of the testing secrets, the one the tester key sees. */
export const SECRETS_PROJECT = 'fixture-project'

/**
 * A Firebase service account's JSON key, every field, with made-up values
 * where a real key's are its own (the URIs are Google's public ones). Its
 * private key is made fresh for each test process, so no key is ever in
 * the source, and it is a real RSA key in PEM, as the runner checks.
 */
export const TEST_FIREBASE_ADMIN = {
  type: 'service_account',
  project_id: 'fixture-firebase',
  private_key_id: 'test-firebase-key-id-0001',
  private_key: generateKeyPairSync('rsa', {
    modulusLength: 1024,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  }).privateKey,
  client_email: 'sender@fixture-firebase.iam.example.test',
  client_id: '000000000000000000001',
  auth_uri: 'https://accounts.google.com/o/oauth2/auth',
  token_uri: 'https://oauth2.googleapis.com/token',
  auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
  client_x509_cert_url:
    'https://www.googleapis.com/robot/v1/metadata/x509/sender%40fixture-firebase.iam.example.test',
  universe_domain: 'googleapis.com'
}

/**
 * One line of the fake private key's body: text that is in the key and in
 * nothing else, so a test can look for the key in a script or a line.
 */
export const TEST_FIREBASE_KEY_LINE =
  TEST_FIREBASE_ADMIN.private_key.split('\n')[1]

/** The testing secrets' values in the fake's secrets project. */
export const TEST_SECRETS = {
  TESTING_SPACE: spaceJson('TESTACCESS', 'test-space-secret-0001'),
  DEV_SPACE: spaceJson('DEVACCESS', 'test-dev-secret-0001'),
  IP_API: 'test-ip-key-0001',
  PUSH_FIREBASE_ADMIN: JSON.stringify(TEST_FIREBASE_ADMIN)
}

/** The work target the tests use: the fake's address and the work key. */
export const testTarget = (
  overrides: Partial<MasonTarget> = {}
): MasonTarget => ({
  origin: TEST_MASON_URL,
  key: TEST_WORK_KEY,
  source: 'MASON_API_KEY',
  ...overrides
})

/** The screen a fake phone answers `info` with. */
export const FAKE_SCREEN = { screenWidth: 1080, screenHeight: 3200 }

/** Whether the chooser is drawn yet: each read before then counts down. */
function chooserDrawn(phone: FakePhone): boolean {
  if ((phone.chooserDelay ?? 0) <= 0) return true
  phone.chooserDelay = (phone.chooserDelay ?? 0) - 1
  return false
}

/** The wallet list's rows, as Edge lays them out on a 1080-wide screen. */
export const WALLET_ROWS = [
  {
    id: 'walletListRow.My Bitcoin.BTC',
    text: 'My Bitcoin',
    bounds: { x: 0, y: 600, width: 1080, height: 180 }
  },
  {
    id: 'walletListRow.My Ethereum.ETH',
    text: 'My Ethereum',
    bounds: { x: 0, y: 780, width: 1080, height: 180 }
  }
]

/** The wallet row a point lands in, if any. */
const rowAt = (
  x: number,
  y: number
): (typeof WALLET_ROWS)[number] | undefined =>
  WALLET_ROWS.find(
    ({ bounds: b }) =>
      x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height
  )

/**
 * The signed-in wallet list: each row with its bounds and its wallet's
 * name, and the open row's Send and "..." actions.
 */
function walletListScreen(phone: FakePhone): object {
  return {
    type: 'Root',
    bounds: {
      x: 0,
      y: 0,
      ...{ width: FAKE_SCREEN.screenWidth, height: FAKE_SCREEN.screenHeight }
    },
    children: WALLET_ROWS.map(row => ({
      type: 'View',
      id: row.id,
      bounds: row.bounds,
      children: [
        { type: 'Text', text: row.text, bounds: row.bounds },
        ...(phone.openRow === row.id
          ? [
              {
                type: 'Button',
                id: `${row.id}.send`,
                text: 'Send',
                bounds: { ...row.bounds, x: 760, width: 160 }
              },
              {
                type: 'Button',
                id: `${row.id}.send.menu`,
                text: '...',
                bounds: { ...row.bounds, x: 920, width: 160 }
              }
            ]
          : [])
      ]
    }))
  }
}

const chooserTitleOf = (phone: FakePhone): string =>
  phone.chooserTitle ?? 'Open with Edge Develop'

/** The chooser name of the app attached to a phone: "Edge Develop" or "Edge". */
const chooserAppOf = (phone: FakePhone): string =>
  phone.attached?.appId === 'app.edge.develop' ? 'Edge Develop' : 'Edge'

/**
 * The screen while Android's chooser is up: the launcher's own "Edge" icon
 * label behind it (no row: a tap there must never be taken for one), then
 * the chooser, its title over its resolver list. A chooser that remembers
 * the attached app ("Edge" or "Edge Develop") lists no row for it, and
 * offers "Just once" and "Always" for it.
 */
function chooserScreen(devices: FakeDevices, phone: FakePhone): object {
  const title = chooserTitleOf(phone)
  const app = chooserAppOf(phone)
  const remembered = title === `Open with ${app}`
  const rows = devices.chooserRows.filter(
    row => !(remembered && row.text === app)
  )
  return {
    type: 'Root',
    children: [
      {
        type: 'Text',
        text: 'Edge',
        bounds: { x: 100, y: 400, width: 200, height: 60 }
      },
      {
        type: 'LinearLayout',
        id: 'android:id/contentPanel',
        children: [
          { type: 'Text', id: 'android:id/title', text: title },
          ...(remembered
            ? [
                { type: 'Button', text: 'Just once' },
                { type: 'Button', text: 'Always' }
              ]
            : []),
          {
            type: 'ListView',
            id: 'android:id/resolver_list',
            children: rows.map(row => ({
              type: 'Text',
              id: 'android:id/text1',
              text: row.text,
              bounds: {
                ...row.bounds,
                y: row.bounds.y - (phone.chooserScroll ?? 0)
              }
            }))
          }
        ]
      }
    ]
  }
}

/** The rows of Android's "Open with" chooser for an edge:// link. */
export const CHOOSER_ROWS = [
  { text: 'Edge Develop', bounds: { x: 0, y: 2400, width: 1080, height: 200 } },
  {
    text: 'Edge Deep Links',
    bounds: { x: 0, y: 2600, width: 1080, height: 200 }
  },
  { text: 'Edge', bounds: { x: 0, y: 2800, width: 1080, height: 200 } }
]

export interface FakePhone {
  id: string
  /** `web` is a shared browser, of the kind `browser`. */
  platform: 'ios' | 'android' | 'web'
  kind: string
  name: string
  /** The hardware model Mason lists; none when undefined. */
  model?: string
  /** The OS version Mason lists (`26.1`, `16`); none when undefined. */
  osVersion?: string
  capabilities?: unknown
  /** Mason lists the phone as one whose network it can shape, as by default. */
  trafficShaping: boolean
  /** Why it lists it as one it cannot shape: a missing address, or no reason. */
  trafficShapingReason?: string
  ready: boolean
  /** The lease id holding it. */
  lease?: string
  attached?: {
    platform?: string
    appId?: string
    appFile?: string
    noAppInstall?: boolean
    typingFrequency?: number
  }
  /**
   * The app saved the stack from the link ("Test stack set") since the last
   * clearState.
   */
  stackSet: boolean
  /**
   * The app holds a login clearState does not clear, so it answers the
   * stack link with "Test stack not set" and saves nothing.
   */
  refusesStack?: boolean
  /** The app's "Test stack not set" notice is on screen. */
  stackRefused?: boolean
  /** Android's "Open with" chooser comes up for an edge:// link. */
  linkChooser?: boolean
  /**
   * How many more stack links go nowhere, as one opened while an iPhone's
   * reinstall is still "In progress" does.
   */
  linksLost?: number
  /**
   * The chooser's title: "Open with Edge Develop" by default, "Open with
   * Edge", or a bare "Open with". A title naming the attached app ("Edge"
   * or "Edge Develop", chooserAppOf) means that app was chosen last: "Just
   * once" opens it, and no row lists it. Any other title lists it as a row.
   */
  chooserTitle?: string
  /** The chooser is on screen. */
  chooserOpen?: boolean
  /** Hierarchy reads that still show the screen before the chooser. */
  chooserDelay?: number
  /** How far the chooser's list has been scrolled up, in pixels. */
  chooserScroll?: number
  /** The password was entered since the last launch. */
  signedIn: boolean
  /** The wallet row whose actions a left swipe opened, if any. */
  openRow?: string
  installed?: string
  /** Output and recording files, by path under the report directory. */
  files: Map<string, Buffer>
}

export interface FakeLease {
  id: string
  device: string
  holder: string
  label?: string
  ttlSec: number
  state: string
}

export interface FakeFailure {
  status: number
  code: string
  message: string
  /** The step Mason names in the envelope (`tapOn: id="x"`). */
  step?: string
  /** The answer's own data, beside its error. */
  data?: unknown
  /** Answer with the code header only, no body. */
  bare?: boolean
}

export interface FakeDevices {
  /** The rows the "Open with" chooser lists (CHOOSER_ROWS by default). */
  chooserRows: Array<{
    text: string
    bounds: { x: number; y: number; width: number; height: number }
  }>
  /** The bearer the target accepts. */
  key: string
  /** The principal a lease taken with that key is held by. */
  holder: string
  permissions: string[]
  phones: FakePhone[]
  leases: Map<string, FakeLease>
  blobs: Map<string, Buffer>
  partial: Map<string, Buffer>
  /** Each command that ran (replays not counted), in order. */
  commands: Array<{
    device: string
    name: string
    body: any
    requestId?: string
    lease?: string
  }>
  /** Every request: method, path (after the prefix), the lease, the request id. */
  seen: Array<{
    method: string
    path: string
    lease?: string
    requestId?: string
    authorization?: string
    range?: string
  }>
  replies: Map<string, FakeResponse>
  /** A scripted failure for a request, while it answers one. */
  fail?: (request: { method: string; path: string }) => FakeFailure | undefined
  /** Drops the connection after the request ran, so its answer is lost. */
  lose?: (request: { method: string; path: string }) => boolean
  /** Drops the next blob upload's connection after this many bytes. */
  dropUploadAt?: number
  /**
   * Whether a selector is on screen. By default: "Test stack set" only after
   * the stack link; the welcome screen and the login fields only until the
   * password is entered (`pressKey Enter`), and again after a kill, a launch
   * or a clearState; anything else (the wallet list, its rows and actions,
   * the side menu, Settings) always.
   */
  visible?: (phone: FakePhone, selector: any) => boolean
  aiVerdict: 'pass' | 'unsure' | 'fail'
  /** The next install is refused as a downgrade unless the app was uninstalled first. */
  downgrade: boolean
  /** The next uninstall fails with this device error (as for an app that is not there). */
  uninstallError?: string
  /** Every uninstall, in order. */
  uninstalls: Array<{ device: string; appId: string }>
  screenshotPng: Buffer
  streamChunk: Buffer
  addPhone: (
    phone: Partial<FakePhone> & Pick<FakePhone, 'id' | 'platform'>
  ) => FakePhone
}

const json = (
  status: number,
  value: unknown,
  headers: Record<string, string> = {}
): FakeResponse => ({
  status,
  headers: { 'content-type': 'application/json', ...headers },
  body: Buffer.from(JSON.stringify(value))
})

/** A device engine's error envelope, with its code header. */
export const envelope = (failure: FakeFailure): FakeResponse =>
  failure.bare === true
    ? {
        status: failure.status,
        headers: { 'x-maestro-error-code': failure.code },
        body: Buffer.alloc(0)
      }
    : json(
        failure.status,
        {
          ok: false,
          exitCode: 1,
          ...(failure.data === undefined ? {} : { data: failure.data }),
          error: {
            code: failure.code,
            message: failure.message,
            ...(failure.step == null ? {} : { step: failure.step })
          }
        },
        { 'x-maestro-error-code': failure.code }
      )

const ERRORS: Record<string, number> = {
  COMMAND_FAILED: 422,
  USAGE: 400,
  DEVICE_NOT_ATTACHED: 404,
  DEVICE_NOT_FOUND: 404,
  DEVICE_ERROR: 502,
  DEVICE_IN_USE: 409,
  FORBIDDEN: 403,
  LEASE_REQUIRED: 409,
  LEASE_EXPIRED: 409,
  PEER_UNAVAILABLE: 503,
  DAEMON_UNAVAILABLE: 503,
  CAPTURE_UNAVAILABLE: 503
}

const deviceError = (code: string, message: string): FakeResponse =>
  envelope({ status: ERRORS[code] ?? 400, code, message })

/**
 * A grey 10x40 PNG: tall enough that a golden compared on it keeps pixels
 * below the status bar the harness leaves out.
 */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAoCAYAAADHVmuAAAAASUlEQVR4AY3BAQEAAAiAIHN502uCMPsIJJJIIokkkkgiiSSSSCKJJJJIIokkkkgiiSSSSCKJJJJIIokkkkgiiSSSSCKJJJJIogPSawJQBdv/QwAAAABJRU5ErkJggg==',
  'base64'
)

/** The first bytes of an MP4 (an `ftyp` box), and a fragment. */
export const MP4_CHUNK = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from('ftypisom'),
  Buffer.alloc(12)
])

/** The one Mason address every test uses: an example.test host, never a real server. */
export const TEST_MASON_URL = 'https://mason.example.test'
export const TEST_MASON_HOST = new URL(TEST_MASON_URL).hostname

export const STACK_SET = 'Test stack set'
export const STACK_REFUSED = 'Test stack not set'

/** The app takes the stack link: it saves the stack, or refuses it. */
function takeStackLink(phone: FakePhone): void {
  if (phone.refusesStack === true) phone.stackRefused = true
  else phone.stackSet = true
}

/** Where the fake says a node keeps its reports (a host path; never served). */
export const HOST_REPORTS = '/var/fake-mason/reports'

/** What the welcome screen and the login form show, until the password is entered. */
export const LOGIN_SCREEN = [
  'Welcome to\nFinancial Freedom',
  'Already have an account? Sign in',
  'Username',
  'Password',
  'alreadyHaveAccountButton',
  'usernameFormField',
  'passwordFormField'
]

const header = (
  headers: Record<string, string>,
  name: string
): string | undefined => {
  const found = Object.keys(headers).find(
    key => key.toLowerCase() === name.toLowerCase()
  )
  return found == null ? undefined : headers[found]
}

/** The answer the fake gives a dropped connection. */
const DROP = Symbol('drop')

/** The answer of a master that takes a request and never says anything. */
const SILENT = Symbol('silent')

export function fakeDevices(): FakeDevices {
  const devices: FakeDevices = {
    key: 'test-devices-key-0001',
    holder: 'key:0123456789abcdef',
    permissions: ['testDevices.read', 'testDevices.lease'],
    phones: [],
    leases: new Map(),
    blobs: new Map(),
    partial: new Map(),
    commands: [],
    seen: [],
    replies: new Map(),
    aiVerdict: 'pass',
    downgrade: false,
    uninstalls: [],
    screenshotPng: PNG,
    chooserRows: CHOOSER_ROWS,
    streamChunk: MP4_CHUNK,
    addPhone: phone => {
      const made: FakePhone = {
        kind: 'device',
        // iOS 26 and Android 16, as the gate's phones run:
        osVersion: phone.platform === 'ios' ? '26.1' : '16',
        name: phone.id.split('@')[0],
        model: phone.platform === 'ios' ? 'iPhone15,4' : 'Pixel 6 Pro',
        trafficShaping: true,
        trafficShapingReason: 'no Wi-Fi IPv4 address',
        ready: true,
        stackSet: false,
        signedIn: false,
        files: new Map(),
        capabilities: {
          class: phone.platform === 'ios' ? 'ios-phone' : 'android-phone',
          features: []
        },
        ...phone
      }
      devices.phones.push(made)
      return made
    }
  }
  return devices
}

const READ_PATH =
  /^(devices(\/[^/]+(\/info)?)?|leases(\/[^/]+)?|events|status|hub)$/

/**
 * Attaches the phone with the options as sent, so a test sees each one, or
 * answers the refusal of an app file that was never uploaded.
 */
function attachPhone(
  devices: FakeDevices,
  phone: FakePhone,
  options: FakePhone['attached'] = {}
): ReturnType<typeof deviceError> | undefined {
  if (options.appFile != null) {
    const ref = /^blob:sha256:([0-9a-f]{64})\//.exec(String(options.appFile))
    if (ref == null || !devices.blobs.has(ref[1]))
      return deviceError('USAGE', 'the appFile blob was never sent')
  }
  phone.attached = options
}

/** The fake devices target's answer to one request under the prefix. */
function answerDevices(
  devices: FakeDevices,
  method: string,
  path: string,
  headers: Record<string, string>,
  body: Buffer
): FakeResponse | typeof DROP {
  const lease = header(headers, 'x-maestro-lease')
  const requestId = header(headers, 'x-maestro-request-id')
  const authorization = header(headers, 'authorization')
  devices.seen.push({
    method,
    path: path.replace(/%40/g, '@'),
    lease,
    requestId,
    authorization,
    range: header(headers, 'content-range')
  })
  if (authorization !== `Bearer ${devices.key}`)
    return json(401, { error: 'Sign in or use an API key' })
  const needs =
    (method === 'GET' || method === 'HEAD') &&
    READ_PATH.test(path.split('?')[0])
      ? 'testDevices.read'
      : 'testDevices.lease'
  if (!devices.permissions.includes(needs))
    return json(403, {
      error: `This key's permission list does not include ${needs}`
    })
  const failure = devices.fail?.({ method, path: path.replace(/%40/g, '@') })
  if (failure != null) return envelope(failure)
  if (requestId != null && devices.replies.has(requestId)) {
    const replay = devices.replies.get(requestId)!
    return {
      ...replay,
      headers: { ...replay.headers, 'x-maestro-replayed': 'true' }
    }
  }
  const remember = (answer: FakeResponse): FakeResponse => {
    if (requestId != null) devices.replies.set(requestId, answer)
    return answer
  }
  const parsed: any =
    body.length > 0 && (header(headers, 'content-type') ?? '').includes('json')
      ? JSON.parse(body.toString('utf8'))
      : undefined
  const view = (phone: FakePhone): object => {
    const held =
      phone.lease == null ? undefined : devices.leases.get(phone.lease)
    return {
      id: phone.id,
      platform: phone.platform,
      kind: phone.kind,
      name: phone.name,
      ...(phone.model == null ? {} : { model: phone.model }),
      ...(phone.osVersion == null ? {} : { osVersion: phone.osVersion }),
      ready: phone.ready,
      attached: phone.attached != null,
      available: phone.ready && held == null,
      ...(phone.capabilities === undefined
        ? {}
        : { capabilities: phone.capabilities }),
      ...(phone.trafficShaping
        ? { trafficShaping: true }
        : phone.trafficShapingReason == null
        ? {}
        : { trafficShapingReason: phone.trafficShapingReason }),
      ...(held == null
        ? {}
        : { lease: { holder: held.holder, label: held.label } })
    }
  }
  const [route, query = ''] = path.split('?')
  if (method === 'GET' && route === 'status')
    return json(200, {
      ok: true,
      daemon: { name: 'hub', hub: 'fake-mason', apiVersion: '1' },
      devices: devices.phones.map(view)
    })
  if (method === 'GET' && route === 'devices')
    return json(200, { ok: true, devices: devices.phones.map(view) })
  if (method === 'GET' && route === 'leases')
    return json(200, { ok: true, leases: [...devices.leases.values()] })
  if (method === 'POST' && route === 'leases') {
    const phone = devices.phones.find(item => item.id === parsed?.device)
    if (phone == null)
      return remember(
        deviceError('DEVICE_NOT_FOUND', `no device ${String(parsed?.device)}`)
      )
    if (phone.lease != null)
      return remember(
        deviceError('DEVICE_IN_USE', `${phone.id} is leased by another holder`)
      )
    // An `attach` in the body, `{}` included, attaches the phone in the same
    // call, and one that is refused leaves no lease:
    if (parsed.attach != null) {
      const refused = attachPhone(devices, phone, parsed.attach)
      if (refused != null) return remember(refused)
    }
    const made: FakeLease = {
      id: `lease-${devices.leases.size + 1}@${phone.id.split('@')[1] ?? 'lab'}`,
      device: phone.id,
      holder: devices.holder,
      ...(parsed?.holder == null ? {} : { label: String(parsed.holder) }),
      ttlSec: Number(parsed?.ttlSec ?? 28800),
      state: 'active'
    }
    devices.leases.set(made.id, made)
    phone.lease = made.id
    return remember(json(200, { ok: true, lease: made, device: view(phone) }))
  }
  const leaseRoute = /^leases\/([^/]+)(\/renew)?$/.exec(route)
  if (leaseRoute != null) {
    const held = devices.leases.get(decodeURIComponent(leaseRoute[1]))
    if (held == null) return deviceError('LEASE_EXPIRED', 'the lease has ended')
    if (method === 'POST' && leaseRoute[2] != null) {
      held.ttlSec = Number(parsed?.ttlSec ?? held.ttlSec)
      return json(200, { ok: true, lease: held })
    }
    if (method === 'GET') return json(200, { ok: true, lease: held })
    if (method === 'DELETE') {
      devices.leases.delete(held.id)
      const phone = devices.phones.find(item => item.id === held.device)
      if (phone != null) {
        phone.lease = undefined
        phone.attached = undefined
      }
      return json(200, { ok: true, lease: held })
    }
  }
  const one = /^devices\/([^/]+)$/.exec(route)
  if (method === 'GET' && one != null) {
    const id = decodeURIComponent(one[1])
    const found = devices.phones.find(item => item.id === id)
    return found == null
      ? deviceError('DEVICE_NOT_FOUND', `no device ${id}`)
      : json(200, { ok: true, device: view(found) })
  }
  const deviceRoute = /^devices\/([^/]+)\/(.+)$/.exec(route)
  if (deviceRoute == null)
    return deviceError('USAGE', `no route ${method} ${route}`)
  const phone = devices.phones.find(
    item => item.id === decodeURIComponent(deviceRoute[1])
  )
  if (phone == null)
    return method === 'HEAD'
      ? envelope({
          status: 404,
          code: 'DEVICE_NOT_FOUND',
          message: '',
          bare: true
        })
      : deviceError('DEVICE_NOT_FOUND', `no device ${deviceRoute[1]}`)
  if (phone.lease == null || lease !== phone.lease) {
    const code = lease == null ? 'LEASE_REQUIRED' : 'LEASE_EXPIRED'
    return method === 'HEAD'
      ? envelope({ status: 409, code, message: '', bare: true })
      : deviceError(code, `${phone.id} needs its lease`)
  }
  const rest = deviceRoute[2]
  const blob = /^blobs\/([0-9a-f]{64})$/.exec(rest)
  if (blob != null) {
    const sha = blob[1]
    if (method === 'HEAD') {
      if (devices.blobs.has(sha))
        return {
          status: 200,
          headers: { 'upload-offset': String(devices.blobs.get(sha)?.length) },
          body: Buffer.alloc(0)
        }
      return {
        status: 404,
        headers: {
          'upload-offset': String(devices.partial.get(sha)?.length ?? 0)
        },
        body: Buffer.alloc(0)
      }
    }
    if (method === 'PUT') {
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
        header(headers, 'content-range') ?? ''
      )
      const start = range == null ? 0 : Number(range[1])
      const held = devices.partial.get(sha) ?? Buffer.alloc(0)
      if (start > held.length)
        return deviceError('USAGE', `the range starts past ${held.length}`)
      if (devices.dropUploadAt != null) {
        const kept = body.subarray(0, devices.dropUploadAt)
        devices.dropUploadAt = undefined
        devices.partial.set(sha, Buffer.concat([held.subarray(0, start), kept]))
        return DROP
      }
      const whole = Buffer.concat([held.subarray(0, start), body])
      devices.partial.delete(sha)
      if (createHash('sha256').update(whole).digest('hex') !== sha)
        return deviceError('USAGE', 'the blob does not match its sha256')
      devices.blobs.set(sha, whole)
      return json(201, {
        ok: true,
        sha256: sha,
        offset: whole.length,
        complete: true
      })
    }
  }
  if (method === 'POST' && rest === 'apps') {
    const ref = /^blob:sha256:([0-9a-f]{64})\//.exec(String(parsed?.app))
    if (ref == null || !devices.blobs.has(ref[1]))
      return remember(
        deviceError('USAGE', `the blob ${String(parsed?.app)} was never sent`)
      )
    if (devices.downgrade) {
      devices.downgrade = false
      return remember(
        deviceError('DEVICE_ERROR', 'install: INSTALL_FAILED_VERSION_DOWNGRADE')
      )
    }
    phone.installed = parsed.app
    return remember(
      json(200, { ok: true, device: phone.id, appId: 'co.edgesecure.app' })
    )
  }
  const uninstall = /^apps\/([^/]+)$/.exec(rest)
  if (method === 'DELETE' && uninstall != null) {
    const appId = decodeURIComponent(uninstall[1])
    devices.uninstalls.push({ device: phone.id, appId })
    if (devices.uninstallError != null) {
      const message = devices.uninstallError
      devices.uninstallError = undefined
      return remember(deviceError('DEVICE_ERROR', message))
    }
    devices.downgrade = false
    phone.installed = undefined
    return remember(json(200, { ok: true, device: phone.id, appId }))
  }
  if (method === 'POST' && rest === 'attach') {
    const refused = attachPhone(devices, phone, parsed)
    return refused ?? json(200, { ok: true, device: view(phone) })
  }
  if (method === 'POST' && rest === 'detach') {
    if (phone.attached == null)
      return deviceError('DEVICE_NOT_ATTACHED', `${phone.id} is not attached`)
    phone.attached = undefined
    return json(200, { ok: true })
  }
  if (phone.attached == null)
    return deviceError('DEVICE_NOT_ATTACHED', `${phone.id} is not attached`)
  if (method === 'GET' && rest === 'screenshot')
    return {
      status: 200,
      headers: { 'content-type': 'image/png' },
      body: devices.screenshotPng
    }
  if (method === 'GET' && rest === 'hierarchy')
    return json(200, {
      ok: true,
      data:
        phone.chooserOpen === true && chooserDrawn(phone)
          ? chooserScreen(devices, phone)
          : phone.stackRefused === true
          ? { type: 'Root', children: [{ type: 'Text', text: STACK_REFUSED }] }
          : phone.signedIn
          ? walletListScreen(phone)
          : { type: 'Root', children: [{ type: 'Text', text: 'My Bitcoin' }] }
    })
  if (method === 'GET' && rest === 'info')
    return json(200, {
      ok: true,
      data: { platform: phone.platform, ...FAKE_SCREEN }
    })
  if (method === 'GET' && rest === 'state')
    return json(200, {
      ok: true,
      data: { appState: 'foreground', foregroundApp: phone.attached.appId }
    })
  if (method === 'GET' && rest === 'stream') {
    if (!/fps=\d+/.test(query)) return deviceError('USAGE', 'fps')
    return {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'x-fake-stream': '1' },
      body: Buffer.concat([
        devices.streamChunk,
        devices.streamChunk,
        devices.streamChunk
      ])
    }
  }
  const artifact = /^artifacts\/(.+)$/.exec(rest)
  if (method === 'GET' && artifact != null) {
    // A path on the node's host, as Mason refuses it:
    if (
      decodeURIComponent(artifact[1]).startsWith('/') ||
      artifact[1].startsWith('%2F')
    )
      return deviceError(
        'FORBIDDEN',
        'an artifact path is relative to the report'
      )
    const file = phone.files.get(decodeURIComponent(artifact[1]))
    if (file == null) return deviceError('USAGE', `no artifact ${artifact[1]}`)
    return {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
      body: file
    }
  }
  const command = /^commands\/([A-Za-z]+)$/.exec(rest)
  if (method === 'POST' && command != null) {
    const name = command[1]
    devices.commands.push({
      device: phone.id,
      name,
      body: parsed,
      requestId,
      lease
    })
    const step = (data?: unknown, extra: object = {}): FakeResponse =>
      remember(
        json(200, {
          ok: true,
          exitCode: 0,
          device: phone.id,
          step: name,
          type: name,
          ...(data === undefined ? {} : { data }),
          ...extra
        })
      )
    const failed = (
      message: string,
      data?: unknown,
      outputs?: string[]
    ): FakeResponse =>
      remember(
        json(
          422,
          {
            ok: false,
            exitCode: 1,
            device: phone.id,
            step: name,
            ...(data == null ? {} : { data }),
            ...(outputs == null ? {} : { outputs }),
            error: {
              code: 'COMMAND_FAILED',
              message,
              ...(data == null ? {} : { details: { data } })
            }
          },
          { 'x-maestro-error-code': 'COMMAND_FAILED' }
        )
      )
    // An output's place in the report: the name a client that names its own
    // outputs sent, else `outputs/<hash8>/<path>`:
    const outputOf = (path: string): string =>
      header(headers, 'x-maestro-client-outputs') === '1'
        ? `outputs/${path}`
        : `outputs/${createHash('sha256')
            .update(path)
            .digest('hex')
            .slice(0, 8)}/${path}`
    const selector =
      typeof parsed === 'string' ? { text: parsed } : parsed ?? {}
    const text = String(selector.text ?? selector.id)
    const isVisible = (): boolean => {
      const scripted = devices.visible?.(phone, selector)
      if (scripted != null) return scripted
      if (text === STACK_SET) return phone.stackSet
      if (LOGIN_SCREEN.includes(text)) return !phone.signedIn
      // A row's actions show only while a left swipe holds it open:
      const action = /^(walletListRow\..+)\.send(\.menu)?$/.exec(text)
      if (action != null) return phone.openRow === action[1]
      return true
    }
    if (['killApp', 'launchApp', 'clearState'].includes(name))
      phone.signedIn = false
    switch (name) {
      case 'pressKey':
        if (selector.key === 'Enter') phone.signedIn = true
        return step()
      case 'clearState':
        if (phone.platform === 'ios' && phone.attached.appFile == null)
          return failed(
            'clearState on real iOS devices requires --app-file (attach with appFile)'
          )
        phone.stackSet = false
        phone.stackRefused = false
        return step()
      case 'openLink': {
        const link = typeof parsed === 'string' ? parsed : parsed?.link
        if (!String(link).startsWith('edge://e2e/stack?')) return step()
        if ((phone.linksLost ?? 0) > 0) {
          phone.linksLost = (phone.linksLost ?? 0) - 1
          return step()
        }
        if (phone.linkChooser === true) {
          phone.chooserOpen = true
          phone.chooserScroll = 0
        } else takeStackLink(phone)
        return step()
      }
      case 'swipe': {
        // A swipe up on the chooser scrolls its list:
        if (phone.chooserOpen === true) {
          phone.chooserScroll =
            (phone.chooserScroll ?? 0) +
            Number(parsed?.startY ?? 0) -
            Number(parsed?.endY ?? 0)
          return step()
        }
        // Across a wallet row: left opens its actions, right closes them.
        const row = rowAt(Number(parsed?.startX), Number(parsed?.startY))
        if (row != null && phone.signedIn) {
          const dx = Number(parsed?.endX) - Number(parsed?.startX)
          if (dx < 0) phone.openRow = row.id
          else if (dx > 0 && phone.openRow === row.id) phone.openRow = undefined
        }
        return step()
      }
      case 'tapOn': {
        // "Just once" on a chooser that remembers the attached app opens the
        // link in it:
        if (phone.chooserOpen === true && parsed?.text === 'Just once') {
          if (chooserTitleOf(phone) !== `Open with ${chooserAppOf(phone)}`) {
            if (parsed?.optional === true) return step()
            return failed('Element not found: Just once')
          }
          phone.chooserOpen = false
          takeStackLink(phone)
          return step()
        }
        // A tap on the chooser opens the row it lands on (the attached app's
        // row takes the link); elsewhere a tap does nothing the fake tracks:
        if (phone.chooserOpen === true && typeof parsed?.point === 'string') {
          const [x, y] = parsed.point.split(',').map(Number)
          const scrolled = phone.chooserScroll ?? 0
          const row = devices.chooserRows.find(
            ({ bounds: b }) =>
              x >= b.x &&
              x < b.x + b.width &&
              y >= b.y - scrolled &&
              y < b.y - scrolled + b.height
          )
          phone.chooserOpen = false
          if (row?.text === chooserAppOf(phone)) takeStackLink(phone)
        }
        return step()
      }
      case 'assertVisible':
        return isVisible() ? step() : failed(`Element not found: ${text}`)
      case 'assertNotVisible':
        return isVisible() ? failed(`Element is visible: ${text}`) : step()
      case 'startRecording':
      case 'stopRecording': {
        const recording = `recordings/${String(
          (typeof parsed === 'string' ? parsed : parsed?.path) ?? 'screen'
        ).replace(/\.mp4$/, '')}.mp4`
        if (name === 'stopRecording')
          phone.files.set(recording, devices.streamChunk)
        return step(recording)
      }
      case 'takeScreenshot': {
        const out = outputOf(
          String(typeof parsed === 'string' ? parsed : parsed?.path)
        )
        phone.files.set(out, devices.screenshotPng)
        return step(undefined, { outputs: [out] })
      }
      case 'assertWithAI':
        return step({
          verdict: devices.aiVerdict,
          confidence: 0.9,
          model: 'fake-model',
          observed: 'a fake screen',
          costUsd: 0.001,
          budgetUsd: parsed?.budgetUsd
        })
      case 'assertScreenshot': {
        // As Mason does: the capture is an output, which the artifacts route
        // serves; `capturePath` is its path on the
        // node's host, which that route refuses.
        const captureOut =
          parsed?.captureOut == null ? undefined : String(parsed.captureOut)
        const out = captureOut == null ? undefined : outputOf(captureOut)
        if (out != null) phone.files.set(out, devices.screenshotPng)
        const outputs = out == null ? undefined : [out]
        const ref = /^blob:sha256:([0-9a-f]{64})\//.exec(String(parsed?.path))
        const data = {
          matchPercentage: ref == null ? 0 : 100,
          differingPixels: 0,
          totalPixels: 1,
          ...(out == null
            ? {}
            : { capturePath: `${HOST_REPORTS}/${phone.id}/${out}` })
        }
        if (ref == null && parsed?.requireBaseline === true)
          return failed(
            'BASELINE_MISSING: no reference',
            { ...data, code: 'BASELINE_MISSING' },
            outputs
          )
        if (ref != null && !devices.blobs.has(ref[1]))
          return remember(
            deviceError('USAGE', 'the reference blob was never sent')
          )
        return step(data, outputs == null ? {} : { outputs })
      }
      default:
        return step()
    }
  }
  return deviceError('USAGE', `no route ${method} ${route}`)
}

/**
 * The projects a key sees (projects.read, filtered to its scopes), and a
 * project's secrets, checked against the caller's own principal
 * (projects.read to list, secrets.read to read, each against the key's
 * project scopes).
 * Answers undefined for any other route.
 */
let nextMachine = 0
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'

/** A machine id in Mason's form, `tm-` and ten base32 letters. */
export function fakeMachineId(): string {
  let n = ++nextMachine
  let text = ''
  for (let i = 0; i < 10; ++i) {
    text = ALPHABET[n % 32] + text
    n = Math.floor(n / 32)
  }
  return `tm-${text}`
}

/**
 * Mason's test machine, address and snapshot routes, each needing
 * testMachines.lease. A machine is reached only by its owner (or a
 * testMachines.manage holder): any other key meets `404 No test machine
 * <id>`, as for an id that never existed. Answers undefined for any other
 * route.
 */
function answerMachines(
  fake: FakeMason,
  request: FakeRequest,
  body: any
): FakeResponse | undefined {
  const path = request.url.pathname
  if (
    !path.startsWith('/api/v2/test-machines') &&
    !path.startsWith('/api/v2/addresses') &&
    !path.startsWith('/api/v2/snapshots')
  )
    return undefined
  const bearer = (request.headers.authorization ?? '').replace(/^Bearer /, '')
  const principal = fake.principals.get(bearer)
  if (principal == null)
    return json(401, { error: 'Sign in or use an API key' })
  const manage = principal.permissions.includes('testMachines.manage')
  if (!principal.permissions.includes('testMachines.lease'))
    return json(403, { error: 'Forbidden' })
  const step = (item: { state: string; steps: string[] }): void => {
    const next = item.steps.shift()
    if (next != null) item.state = next
  }
  const mine = (id: string): FakeMachine | undefined =>
    fake.machines.find(
      machine => machine.id === id && (manage || machine.owner === bearer)
    )
  const noMachine = (id: string): FakeResponse =>
    json(404, { error: `No test machine ${id}` })
  const view = (machine: FakeMachine): object => {
    const { steps, log, request, pairLate, ...rest } = machine
    if (rest.state === 'ready' && (pairLate ?? 0) > 0) {
      machine.pairLate = (pairLate ?? 0) - 1
      const { addressPair, ...early } = rest
      return early
    }
    return rest
  }
  const release = (machine: FakeMachine): void => {
    for (const pair of fake.pairs)
      if (pair.machine === machine.id) {
        pair.state = 'free'
        delete pair.machine
      }
  }
  const { method } = request
  if (path === '/api/v2/test-machines') {
    if (method === 'GET') {
      const all = request.url.searchParams.get('all')
      if (all === '1' || all === 'true') {
        if (!manage) return json(403, { error: 'Forbidden' })
        return json(200, fake.machines.map(view))
      }
      return json(
        200,
        fake.machines.filter(machine => machine.owner === bearer).map(view)
      )
    }
    if (method === 'POST') {
      if (body == null || typeof body.purpose !== 'string')
        return json(400, { error: 'purpose is 1 to 200 characters' })
      if (body.initScript != null && !String(body.initScript).startsWith('#!'))
        return json(400, { error: 'initScript starts with #!' })
      let pair: FakePair | undefined
      if (body.addressPairName != null) {
        pair = fake.pairs.find(item => item.name === body.addressPairName)
        if (pair == null)
          return json(422, {
            error: `No address pair ${String(body.addressPairName)}`
          })
        if (pair.state !== 'free')
          return json(422, {
            error: `Address pair ${pair.name} is ${pair.state}`
          })
      }
      if (body.fromSnapshot != null) {
        const from = fake.snapshots.find(
          item =>
            (item.id === body.fromSnapshot ||
              item.name === body.fromSnapshot) &&
            item.state === 'available'
        )
        if (from == null)
          return json(422, {
            error: `No available snapshot ${String(body.fromSnapshot)}`
          })
      }
      const createdAt = Date.now()
      const machine = fake.addMachine(bearer, {
        state: 'creating',
        steps: [...fake.machineSteps],
        pairLate: fake.pairLateReads,
        purpose: body.purpose,
        labels: body.labels ?? [],
        region: pair?.region ?? fake.placeIn ?? body.region ?? 'fixture-1',
        request: body,
        ...(body.fromSnapshot == null
          ? {}
          : { fromSnapshot: body.fromSnapshot }),
        createdAt,
        expiresAt: createdAt + Number(body.ttlMinutes ?? 60) * 60_000
      })
      if (pair != null) {
        pair.state = 'assigned'
        pair.machine = machine.id
        machine.addressPair = { name: pair.name, ip: pair.ip }
      }
      return json(201, view(machine))
    }
    return undefined
  }
  const one = /^\/api\/v2\/test-machines\/([^/]+)(\/logs|\/snapshots)?$/.exec(
    path
  )
  if (one != null) {
    const id = decodeURIComponent(one[1])
    const machine = mine(id)
    if (machine == null) return noMachine(id)
    if (one[2] === '/logs' && method === 'GET')
      return json(200, {
        state: machine.state,
        chunks:
          machine.log === '' ? [] : [{ seq: 0, at: 0, data: machine.log }],
        done: !['creating', 'initializing'].includes(machine.state)
      })
    if (one[2] === '/snapshots' && method === 'POST') {
      const name = body?.name
      if (name != null) {
        const holder = fake.snapshots.find(
          item =>
            item.name === name &&
            (item.state === 'creating' || item.state === 'available')
        )
        if (holder != null)
          return json(409, {
            error: `Snapshot name ${String(name)} is taken by ${holder.id}`
          })
      }
      const snapshot: FakeSnapshot = {
        id: `snap-${fake.snapshots.length + 1}`,
        name: name ?? `snap-${fake.snapshots.length + 1}`,
        machine: machine.id,
        region: machine.region,
        regions: [machine.region],
        state: 'creating',
        mode: body?.mode ?? 'stop',
        ...(body?.ttlHours == null ? {} : { ttlHours: body.ttlHours }),
        steps: [...fake.snapshotSteps]
      }
      fake.snapshots.push(snapshot)
      const { steps, ...rest } = snapshot
      return json(202, rest)
    }
    if (one[2] == null && method === 'GET') {
      step(machine)
      return json(200, view(machine))
    }
    if (one[2] == null && method === 'DELETE') {
      if (machine.state === 'destroyed' || machine.state === 'destroying')
        return json(202, view(machine))
      machine.state = 'destroying'
      machine.steps = ['destroyed']
      release(machine)
      return json(202, view(machine))
    }
    return undefined
  }
  if (path === '/api/v2/addresses' && method === 'GET') {
    const available = request.url.searchParams.get('available')
    const pairs =
      available === '1' || available === 'true'
        ? fake.pairs.filter(pair => pair.state === 'free')
        : fake.pairs
    return json(200, { pairs })
  }
  const snapshot = /^\/api\/v2\/snapshots\/([^/]+)$/.exec(path)
  if (snapshot != null && method === 'GET') {
    const ref = decodeURIComponent(snapshot[1])
    const found =
      fake.snapshots.find(item => item.id === ref) ??
      fake.snapshots.find(item => item.name === ref && item.state !== 'deleted')
    if (found == null) return json(404, { error: `No snapshot ${ref}` })
    step(found)
    const { steps, ...rest } = found
    return json(200, rest)
  }
  if (path === '/api/v2/snapshots' && method === 'GET')
    return json(
      200,
      fake.snapshots.map(({ steps, ...rest }) => rest)
    )
  return undefined
}

function answerOwn(
  fake: FakeMason,
  request: FakeRequest
): FakeResponse | undefined {
  const path = request.url.pathname
  const secrets = /^\/api\/v2\/projects\/([^/]+)\/secrets(?:\/([^/]+))?$/.exec(
    path
  )
  const listing = path === '/api/v2/projects'
  if (secrets == null && !listing) return undefined
  const bearer = (request.headers.authorization ?? '').replace(/^Bearer /, '')
  const principal = fake.principals.get(bearer)
  if (principal == null)
    return json(401, { error: 'Sign in or use an API key' })
  if (secrets == null) {
    if (
      request.method !== 'GET' ||
      !principal.permissions.includes('projects.read')
    )
      return json(403, { error: 'Forbidden' })
    // Every project Mason holds, as the key's scopes filter them:
    const known = new Set([
      ...Object.keys(fake.secrets),
      ...[...fake.principals.values()].flatMap(other => other.projects)
    ])
    return json(
      200,
      [...known]
        .filter(slug => principal.projects.includes(slug))
        .map(slug => ({ slug }))
    )
  }
  const [, project, id] = secrets
  const needs = id == null ? 'projects.read' : 'secrets.read'
  if (
    request.method !== 'GET' ||
    !principal.permissions.includes(needs) ||
    !principal.projects.includes(project)
  )
    return json(403, { error: 'Forbidden' })
  const variants = fake.secrets[project] ?? []
  if (id == null)
    return json(
      200,
      variants.map(({ id, name, configs }) => ({ id, name, configs }))
    )
  const variant = variants.find(item => String(item.id) === id)
  if (variant == null) return json(404, { error: 'No secret has that id' })
  return json(200, {
    id: variant.id,
    name: variant.name,
    configs: variant.configs,
    [variant.as]:
      variant.as === 'contents'
        ? Buffer.from(variant.value).toString('base64')
        : variant.value
  })
}

/** The served fakes' certificate, made once per process: a key is slow to make. */
let masonPair: ReturnType<typeof selfSignedPair> | undefined

export function fakeMason(): FakeMason {
  let serving: Promise<MasonTarget> | undefined
  let nextBuild = 100
  let nextRun = 1
  let nextSecret = 1
  /** What the master answers a request that nothing breaks. */
  const answerMaster = (
    request: FakeRequest,
    path: string,
    body: any
  ): FakeResponse => {
    if (fake.deny != null) return json(fake.deny, { error: 'denied' })
    const own = answerOwn(fake, request)
    if (own != null) return own
    const machines = answerMachines(fake, request, body)
    if (machines != null) return machines
    const download = /^\/api\/v2\/builds\/(\d+)\/download$/.exec(
      request.url.pathname
    )
    if (request.method === 'GET' && download != null) {
      const id = Number(download[1])
      if (!fake.builds.some(build => build.id === id))
        return json(404, { error: 'No build has that id' })
      if (fake.downloadRedirect != null)
        return {
          status: 302,
          headers: {
            location: `${fake.downloadRedirect}/builds/${id}.bin?X-Amz-Signature=fake-signature-0001`
          },
          body: Buffer.alloc(0)
        }
      return {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
        body: fake.buildBytes(id)
      }
    }
    const query = request.url.searchParams
    if (request.method === 'GET' && request.url.pathname === '/api/v2/builds') {
      const bearer = request.headers.authorization?.replace(/^Bearer /, '')
      const principal = fake.principals.get(bearer ?? '')
      if (principal != null && !principal.permissions.includes('builds.read'))
        return json(403, { error: 'Forbidden' })
      return json(
        200,
        fake.builds
          .filter(
            build =>
              (query.get('branch') == null ||
                build.branch === query.get('branch')) &&
              (query.get('variant') == null ||
                build.variant === query.get('variant')) &&
              (query.get('run') == null || build.run === query.get('run'))
          )
          .sort((a, b) => b.publishedAt - a.publishedAt)
      )
    }
    if (request.method === 'GET' && request.url.pathname === '/api/v2/runs') {
      return json(
        200,
        fake.runs.filter(
          run =>
            run.project === query.get('project') &&
            run.branch === query.get('branch') &&
            run.status === query.get('status')
        )
      )
    }
    if (request.method === 'POST' && request.url.pathname === '/api/v2/runs') {
      if (fake.unknownE2e) return json(400, { error: 'Unknown parameter e2e' })
      if (fake.refuse != null)
        return json(fake.refuse.status, { error: fake.refuse.error })
      const run = fake.addRun({
        project: body.project,
        branch: body.branch,
        requested_commit: body.commit,
        params: body.params,
        status: 'queued'
      })
      fake.log.push(`request ${run.id} ${run.project}`)
      return json(202, { ...run, number: 1 })
    }
    const one = /^\/api\/v2\/runs\/([^/]+)$/.exec(request.url.pathname)
    if (request.method === 'GET' && one != null) {
      const run = fake.runs.find(item => item.id === one[1])
      if (run == null) return json(404, { error: 'Run not found' })
      run.polls++
      if (
        ['queued', 'running'].includes(run.status) &&
        run.polls >= fake.pollsToFinish &&
        fake.hold?.(run) !== true
      ) {
        const failed = fake.failRun?.(run)
        run.status = failed != null ? 'failed' : fake.finishStatus
        run.reason = failed ?? fake.finishReason
        run.started = 1_000_000
        run.finished = 1_000_000 + 65_000
        fake.log.push(`finish ${run.id} ${run.status}`)
        if (run.params.pack === true) {
          const output = fake.packOutput(run)
          run.stages = [
            { name: 'build', status: run.status },
            {
              name: 'upload',
              status: run.status,
              ...(output === undefined ? {} : { output })
            }
          ]
        } else if (['succeeded', 'unstable'].includes(run.status)) {
          for (const platform of fake.publish) {
            fake.addBuild({
              branch: run.branch,
              commit: run.requested_commit,
              platform,
              run: run.id,
              bundleId:
                run.params.production === false
                  ? 'app.edge.develop'
                  : 'co.edgesecure.app'
            })
          }
        }
      } else if (run.status === 'queued') {
        run.status = 'running'
      }
      return json(200, run)
    }
    return json(404, { error: 'no route' })
  }
  const fake: FakeMason = {
    requests: [],
    builds: [],
    runs: [],
    unknownE2e: false,
    pollsToFinish: 1,
    finishStatus: 'succeeded',
    publish: ['ios', 'android'],
    packVersions: {},
    log: [],
    packOutput: run => {
      const version = fake.packVersions[run.requested_commit]
      if (version == null) return undefined
      const pins = JSON.parse(
        typeof run.params.pins === 'string' ? run.params.pins : '{}'
      )
      const name = tarballName(run.project, version, run.requested_commit, pins)
      const record: MasonPackRecord = {
        url: `https://balls.edge.app/${name}`,
        sha512: integrity(Buffer.from(name)),
        version,
        commit: run.requested_commit,
        pins,
        uploaded: true
      }
      return record
    },
    addRun: run => {
      const made: FakeRun = {
        id: `run-${nextRun++}`,
        project: 'edge-react-gui',
        workflow: 'build',
        status: 'running',
        params: { e2e: true, maestro: false },
        polls: 0,
        ...run
      }
      fake.runs.push(made)
      return made
    },
    addBuild: build => {
      const made: MasonBuild = {
        id: nextBuild++,
        variant: 'e2e',
        bundleId: 'co.edgesecure.app',
        publishedAt: nextBuild,
        run: null,
        ...build
      }
      fake.builds.push(made)
      return made
    },
    devices: fakeDevices(),
    principals: new Map([
      [
        TEST_WORK_KEY,
        {
          permissions: WORK_PERMISSIONS,
          projects: ['edge-react-gui', 'edge-core-js']
        }
      ],
      [
        TEST_TESTER_KEY,
        {
          permissions: ['projects.read', 'secrets.read'],
          projects: [SECRETS_PROJECT]
        }
      ]
    ]),
    secrets: { [SECRETS_PROJECT]: [] },
    machines: [],
    machineSteps: ['initializing', 'ready'],
    pairLateReads: 0,
    pairs: [],
    snapshots: [],
    snapshotSteps: ['available'],
    addMachine: (owner, machine = {}) => {
      const createdAt = machine.createdAt ?? Date.now()
      const made: FakeMachine = {
        id: fakeMachineId(),
        owner,
        state: 'ready',
        region: 'fixture-1',
        purpose: 'a fake machine',
        labels: [],
        createdAt,
        expiresAt: createdAt + 3_600_000,
        steps: [],
        log: '',
        ...machine
      }
      fake.machines.push(made)
      return made
    },
    addSecret: (name, value, options = {}) => {
      const made: FakeSecret = {
        id: nextSecret++,
        name,
        configs: options.configs ?? [],
        value,
        as: options.as ?? 'value'
      }
      fake.secrets[SECRETS_PROJECT].push(made)
      return made
    },
    buildBytes: id => Buffer.from(`fake build ${id}\n`.repeat(64)),
    open: ({ target, key = target.key }) => {
      let opened: Promise<Master> | undefined
      return {
        target,
        keyName: key === target.key ? workKeyOf(target) : TESTER_KEY,
        call: async make => {
          opened = opened ?? fake.master({ key })
          return await (await opened).call(make)
        },
        close: () => {
          opened?.then(
            master => {
              master.close()
            },
            () => undefined
          )
        }
      }
    },
    master: async (options = {}) => {
      const target = await fake.target(options.target)
      const { port } = new URL(target.origin)
      return openMaster({
        // A lookup needs a name to resolve; the pin holds for any host:
        target:
          options.lookup == null
            ? target
            : { ...target, origin: `https://localhost:${port}` },
        key: options.key,
        connect: shortMaster(options)
      })
    },
    answer: async (request: FakeRequest) => {
      const path = `${request.url.pathname}${request.url.search}`
      const raw = request.body ?? Buffer.alloc(0)
      if (path.startsWith('/api/v2/test-devices/')) {
        const { method } = request
        const asked = path.slice('/api/v2/test-devices/'.length)
        const answer = answerDevices(
          fake.devices,
          method,
          asked,
          request.headers,
          raw
        )
        return fake.devices.lose?.({ method, path: asked }) === true
          ? DROP
          : answer
      }
      const body =
        raw.length === 0 ? undefined : JSON.parse(raw.toString('utf8'))
      fake.requests.push({
        method: request.method,
        path,
        body,
        authorization: request.headers.authorization
      })
      const fault = fake.fault?.(request)
      if (fault === 'drop') return DROP
      if (fault === 'silent') return SILENT
      if (typeof fault === 'number')
        return json(fault, { error: `gateway ${fault}` })
      if (typeof fault === 'object') return fault
      const answer = answerMaster(request, path, body)
      return fault === 'lose' ? DROP : answer
    },
    target: async (overrides = {}) => {
      serving =
        serving ??
        fake.serve().then(({ url, pin }) => {
          fake.served = testTarget({
            origin: url,
            pin,
            key: fake.devices.key
          })
          return fake.served
        })
      return { ...(await serving), ...overrides }
    },
    serve: async (port = 0) => {
      masonPair = masonPair ?? selfSignedPair('mason.example.test')
      const { key, cert } = masonPair
      const server: Server = createServer({ key, cert }, (req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          fake
            .answer({
              method: req.method ?? 'GET',
              url: new URL(`https://localhost${req.url ?? '/'}`),
              headers: req.headers as Record<string, string>,
              body: Buffer.concat(chunks)
            })
            .then(answer => {
              if (answer === SILENT) return
              if (answer === DROP) {
                req.socket.destroy()
                return
              }
              const { 'x-fake-stream': streaming, ...headers } = answer.headers
              res.writeHead(answer.status, headers)
              if (streaming == null) {
                res.end(answer.body)
                return
              }
              // A live stream: a fragment every 50 ms until the client leaves.
              const timer = setInterval(
                () => res.write(fake.devices.streamChunk),
                50
              )
              res.write(fake.devices.streamChunk)
              res.on('close', () => {
                clearInterval(timer)
              })
            })
            .catch(() => {
              req.socket.destroy()
            })
        })
      })
      server.on('connection', (socket: Socket) => socket.unref())
      await new Promise<void>(resolve =>
        server.listen(port, '127.0.0.1', resolve)
      )
      const bound = (server.address() as AddressInfo).port
      server.unref()
      return {
        url: `https://127.0.0.1:${bound}`,
        pin: pinOf(cert),
        close: async () => {
          await new Promise<void>(resolve => {
            server.closeAllConnections()
            server.close(() => {
              resolve()
            })
          })
        }
      }
    }
  }
  for (const [name, value] of Object.entries(TEST_SECRETS))
    fake.addSecret(name, value)
  return fake
}

/** Drops a name from the fake's secrets project, as `addSecret` adds one. */
export const without = (mason: FakeMason, name: string): void => {
  mason.secrets[SECRETS_PROJECT] = mason.secrets[SECRETS_PROJECT].filter(
    variant => variant.name !== name
  )
}

/**
 * A stand-in for the Space a build download redirects to: HTTPS on
 * 127.0.0.1 with its own certificate (for 127.0.0.1), which a test trusts
 * with `trust`. Records each request's path and Authorization.
 */
export async function serveSpace(
  bytes: (path: string) => Buffer | undefined
): Promise<{
  url: string
  cert: string
  requests: Array<{ path: string; authorization?: string }>
  close: () => Promise<void>
}> {
  const { key, cert } = selfSignedPair('space.test')
  const requests: Array<{ path: string; authorization?: string }> = []
  const server: Server = createServer({ key, cert }, (req, res) => {
    requests.push({
      path: req.url ?? '/',
      authorization: req.headers.authorization
    })
    const body = bytes(req.url ?? '/')
    if (body == null) {
      res.writeHead(403)
      res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>')
      return
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream' })
    res.end(body)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `https://127.0.0.1:${port}`,
    cert,
    requests,
    close: async () => {
      await new Promise<void>(resolve => {
        server.closeAllConnections()
        server.close(() => {
          resolve()
        })
      })
    }
  }
}

/** A well-formed pin that no certificate has. */
export const WRONG_PIN = `sha256//${Buffer.alloc(32, 7).toString('base64')}`

/** A certificate's pin: `sha256//` + base64 SHA-256 of its SPKI. */
export function pinOf(cert: string): string {
  const spki = new X509Certificate(cert).publicKey.export({
    type: 'spki',
    format: 'der'
  })
  return `sha256//${createHash('sha256').update(spki).digest('base64')}`
}

/**
 * Trusts a certificate in this whole process, beside the system's CAs, until
 * what it answers is called. The library's client of a pinned master takes no
 * CA for the host a build download redirects to. Node 24 has both functions;
 * the installed types do not.
 */
export function trust(cert: string): () => void {
  const { getCACertificates, setDefaultCACertificates } = tls as unknown as {
    getCACertificates: (type: 'default') => string[]
    setDefaultCACertificates: (certs: string[]) => void
  }
  const before = getCACertificates('default')
  setDefaultCACertificates([...before, cert])
  return () => {
    setDefaultCACertificates(before)
  }
}

/**
 * Opens the library's real client as the runner does, with the test's short
 * waits, limit and lookup. The limit has no option but the constructor the
 * library marks internal.
 */
export const shortMaster =
  (options: Omit<FakeMasterOptions, 'key' | 'target'> = {}) =>
  (opts: MasterConnectOptions): MasonMaster => {
    const { retryDelays = [1, 1, 1], limitMs, signal, lookup } = options
    const all = { ...opts, retryDelays, signal }
    const client = MasonMaster.connect(all)
    const { transport } = client as unknown as { transport: any }
    if (lookup != null) {
      // The pool's agent, and the one each write has of its own:
      transport.agent.options.lookup = lookup
      const trustAgent = transport.trustAgent.bind(transport)
      transport.trustAgent = (agent: object) => trustAgent({ ...agent, lookup })
    }
    return limitMs == null ? client : new MasonMaster(transport, all, limitMs)
  }

/**
 * A lookup that fails with a network code while `broken` says so, as an
 * unknown host, or a connection refused or never answered, does; else it
 * answers 127.0.0.1.
 */
export const failingLookup =
  (code: string, broken: () => boolean): LookupFunction =>
  (hostname, options, done) => {
    if (broken())
      done(
        Object.assign(new Error(`getaddrinfo ${code} ${hostname}`), { code }),
        ''
      )
    else if (options.all === true)
      done(null, [{ address: '127.0.0.1', family: 4 }])
    else done(null, '127.0.0.1', 4)
  }

/** A self-signed key and certificate, PEM, for the name and 127.0.0.1. */
export function selfSignedPair(commonName: string): {
  key: string
  cert: string
} {
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000)
  cert.validity.notAfter = new Date(Date.now() + 24 * 3600 * 1000)
  const attrs = [{ name: 'commonName', value: commonName }]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.setExtensions([
    { name: 'basicConstraints', cA: true },
    {
      name: 'subjectAltName',
      altNames: [
        { type: 2, value: commonName },
        { type: 7, ip: '127.0.0.1' }
      ]
    }
  ])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  return {
    key: forge.pki.privateKeyToPem(keys.privateKey),
    cert: forge.pki.certificateToPem(cert)
  }
}
