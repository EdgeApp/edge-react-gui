// `npm run -s e2e -- <command>`, through e2e/cli.ts, in the checkout the
// runner runs: its tests, harness, control server and branch.
//
//   run e2e/tests/<…>.e2e.ts [--scenario s] [--surface ios-app|android-app]
//       [--stack <id|handle file>] [--with <module>=<ref>…] [--exclude-devices id@mesh,…]
//       [--accept-goldens <checkpoint>…] [--run-dir <dir>] [--fixed-rates <file>] [--app <kind>=<id>…]
//       [--production]
//                                   one scenario on leased phones (run.ts), with the
//                                   develop app (app.edge.develop), or the production
//                                   app (co.edgesecure.app) with --production
//   lane run <lane> --surface ios-app|android-app [--run-dir <dir>]
//                                   one lane of e2e/lanes.json: its scenarios, in
//                                   order, on one stack and one phone (lanes.ts);
//                                   one that takes funds runs once a UTC day,
//                                   but for --release-candidate; --leave-funds
//                                   leaves its way home to the caller
//   lanes run --lanes <lane>,… --surface ios-app|android-app [--parallel <n>]
//                                   several lanes at once, each a lane run of its own
//   devices                         the work target's devices, classes and holders
//   goldens merge --from <stage> --to <stage> [--dry-run]
//   goldens drop --stage <stage>
//   build [--with <module>=<ref>…] [--production]
//                                   the composition's e2e build on Mason, made once
//   builds prune                    delete e2e-build_* branches older than 14 days
//   stack image                     build the stack image (a Mason snapshot) if it is missing
//   stack up [--name pNN] [--ttl <minutes>] [--with <server module>=<ref>…]
//       [--api-keys <file>] [--fixed-rates <file>] [--push deliver]
//   stack down <id>
//   stack status
//   stack reap
//   stack handle <id>
//   stack check egress --stack <id|handle file>
//                                   whether the stack reaches each CAPTCHA provider
//   stack ssh <id> [--forward <local>:<remote>]… [-- <command>…]
//                                   a stack is a Mason machine of your work key's (stacks/pool.ts)
//   world capture <world> --stack <id|handle file> --secret --accounts <file> [--as <name>]
//                                   a stack's accounts, as a blob in the testing Space
//                                   and its pin in the checkout (secretWorlds.ts)
//   world verify <secret world> --stack <id|handle file>
//                                   restores that blob on a stack and signs in;
//                                   e2e/cli.ts builds and verifies the public worlds
//   escrow sweep [--since <ISO>] [--dry-run] | --stuck <folder> [--dry-run]
//                                   brings home the money that funded scenarios left (escrowCli.ts)
//   escrow setup                    sets the escrow bucket's lifecycle rule, once
//   escrow selftest --stack <id|handle file>
//                                   pays two keys and brings the money home (escrowSelftest.ts)
//   secrets check                   both Mason keys and the testing secrets, by name
//
// Every command reaches Mason with the developer's own two keys (mason.ts):
// the work key (MASON_API_KEY with MASON_URL and MASON_PIN, or a `mason
// login` target) and the tester key (MASON_SECRETS_KEY), which reads the
// testing secrets from the one Mason project it is scoped to
// (testingSecrets.ts). There is no secrets file and no key file.
//
// Exit codes: 0 done (passed), 1 failed, 2 blocked, 3 harness-error, 4
// unbaselined or needs-review; and 129, 130 or 143 for a run, stack up or
// stack image that SIGHUP, SIGINT or SIGTERM ended (signals.ts). Every
// printed line goes through the redactor.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { openNodeContext } from '../core/edgeNode'
import { isSecretWorld } from '../core/worlds'
import { BUILD_DOWNLOAD_MS } from './apps'
import { capabilitiesOf } from './capabilities'
import { type BranchContext, pruneBuilds } from './compositions/build/branch'
import {
  type BuildAnswer,
  buildComposition,
  type BuildContext
} from './compositions/build/compose'
import { buildsClient, GUI_PROJECT } from './compositions/build/mason'
import { type CacheContext, remoteOf } from './compositions/cache'
import {
  MODULES,
  type Modules,
  parseWiths,
  resolveComposition
} from './compositions/compositions'
import {
  configPath,
  loadConfig,
  type RunnerConfig,
  stackCacheDir,
  stackLogsDir
} from './config'
import { Containment } from './contain'
import {
  checkDevicesKey,
  type DevicesClient,
  devicesClient,
  type ListedDevice
} from './devices'
import { buildEdgeCli } from './edgeCli'
import { Blocked, errorLine, EXIT_CODES, statusOf } from './errors'
import {
  type EscrowCommandDeps,
  selftestEscrow,
  setUpEscrow,
  sweepEscrow
} from './escrowCli'
import {
  execFile,
  execInherit,
  execLines,
  relayEnvOf,
  relayRemote
} from './exec'
import { openFunds } from './fundsAccess'
import {
  dropStage,
  type GoldenStore,
  goldenStore,
  mergeStages,
  readSuite
} from './goldens'
import {
  type HarnessModule,
  PUSH_MODES,
  type PushMode,
  type StackHandle
} from './harness'
import { LANE_JSON, type LanesDeps, runLane, runLanes } from './lanes'
import { CHECKOUT, loadSpec } from './load'
import { type Machines, machinesClient } from './machines'
import { type MasonTarget, secretsKeyOf, workKeyOf, workTarget } from './mason'
import { masonCliBin } from './masonCli'
import { downloadBuild, type Master, openMaster } from './masonClient'
import { excludedSet, isExcluded } from './mesh'
import { hide } from './redact'
import { type RunDeps, runTest } from './run'
import {
  captureSecretWorld,
  fetchRunWorld,
  type SecretWorldDeps,
  verifySecretWorld,
  type WorldStore
} from './secretWorlds'
import { onInterrupt, type RunSignals } from './signals'
import { type SpacesClient, spacesClient } from './spaces'
import { nonceClient } from './spendReaders'
import { checkEgress } from './stacks/egress'
import { identifierOf, parseStackId, stackSuffix } from './stacks/names'
import {
  down,
  handleOf,
  leftoverMsOf,
  lookupV4,
  makeImage,
  readApiKeys,
  readHandle,
  reap,
  type StackApiKeys,
  stackApiKeysOf,
  type StackContext,
  stackMachine,
  type StackRecord,
  status,
  up,
  type UpOptions
} from './stacks/pool'
import { controlClient } from './stacks/restore'
import {
  pinnedServers,
  SERVER_NAMES,
  type ServerName,
  serverOfModule
} from './stacks/stackServers'
import {
  checkTestingSecrets,
  defaultVariantOf,
  fetchVariant,
  firebaseAdminOf,
  listVariants,
  neededSecrets,
  SECRETS,
  secretsProjectOf,
  type Space,
  type TestingSecrets,
  testingSecrets
} from './testingSecrets'

export interface CliDeps {
  env?: NodeJS.ProcessEnv
  print?: (line: string) => void
  /** Overrides parts of the stack context (tests point it at fakes). */
  context?: Partial<StackContext>
  /** Runs `mason ssh` for `stack ssh` with this terminal (tests answer a code). */
  interactive?: (
    file: string,
    args: string[],
    env: NodeJS.ProcessEnv
  ) => Promise<number>
  /** Resolves the `mason` binary (masonCli.ts: the one `@edge.app/mason` bundles, by default). */
  masonBin?: (env: NodeJS.ProcessEnv) => Promise<string>
  /** Merged into every module cache context the CLI makes. */
  cache?: Partial<CacheContext>
  /** Overrides parts of `build` and `builds prune`'s context. */
  build?: Partial<BuildContext>
  /** Opens the master with a key (masonClient.ts; tests shorten its waits). */
  openMaster?: typeof openMaster
  /** Makes the S3 client for a Space (tests answer a fake). */
  s3For?: (space: Space, limitMs?: number) => SpacesClient
  /** Where `stack up` and `stack image` listen for signals (`process`, by default). */
  signals?: RunSignals
  /** Overrides parts of `run`'s dependencies. */
  run?: Partial<RunDeps>
  /** Overrides parts of `lanes run`'s dependencies. */
  lanes?: Partial<LanesDeps>
  /** Overrides parts of `escrow`'s dependencies. */
  escrow?: Partial<EscrowCommandDeps>
  /** Overrides parts of `world`'s dependencies. */
  world?: Partial<SecretWorldDeps>
  /** The checkout the runner runs: its own, unless a test names a fixture's. */
  checkout?: string
  /** The harness `run` hands specs to: the checkout's own, unless a test names a fixture's. */
  harness?: HarnessModule
}

export const USAGE = `usage: e2e run e2e/tests/<…>.e2e.ts [--scenario s] [--surface ios-app|android-app] [--stack <id|handle file>] [--with <module>=<ref>…] [--exclude-devices id@mesh,…] [--accept-goldens <checkpoint>…] [--run-dir <dir>] [--fixed-rates <file>] [--app <kind>=<id>…] [--production]
       e2e lane run <lane> --surface ios-app|android-app [--run-dir <dir>]
       e2e lanes run --lanes <lane>,… --surface ios-app|android-app [--parallel <n>]
         and [--release-candidate], to run lanes that take funds again on the same UTC day; lane run also takes [--leave-funds]
       e2e devices
       e2e goldens merge --from <stage> --to <stage> [--dry-run]
       e2e goldens drop --stage <stage>
       e2e build [--with <module>=<ref>…] [--production]
       e2e builds prune
       e2e stack image
       e2e stack up [--name pNN] [--ttl <minutes>] [--with <server module>=<ref>…] [--api-keys <file>] [--fixed-rates <file>] [--push deliver]
       e2e stack down <id>
       e2e stack status
       e2e stack reap
       e2e stack handle <id>
       e2e stack ssh <id> [--forward <local>:<remote>]… [-- <command>…]
       e2e stack check egress --stack <id|handle file>
       e2e world capture <world> --stack <id|handle file> --secret --accounts <file> [--as <name>]
       e2e world verify <secret world> --stack <id|handle file>
       e2e escrow sweep [--since <ISO>] [--dry-run]
       e2e escrow sweep --stuck <folder> [--dry-run]
       e2e escrow setup
       e2e escrow selftest --stack <id|handle file>
       e2e secrets check
The runner runs the checkout it is in. Every command reaches Mason with your work key (MASON_API_KEY with MASON_URL and MASON_PIN,
or a mason login target) and reads the testing secrets with your tester key (MASON_SECRETS_KEY).`

/** The refusal of `--secrets-file`, on any command. */
export const NO_CHECKOUT =
  'the runner runs the checkout it is in: drop --checkout, and run npm run e2e in the checkout you mean'

export const NO_SECRETS_FILE =
  'there is no secrets file: the runner reads its testing secrets with your tester key (MASON_SECRETS_KEY), from the one Mason project it is scoped to'

interface Parsed {
  positional: string[]
  flags: Record<string, string>
  withs: string[]
  /** Repeated flags (`--app`), and lists (`--accept-goldens a b`, `--exclude-devices a,b`). */
  lists: Record<string, string[]>
}

/** Flags that take no value. */
const SWITCHES = [
  'dry-run',
  'production',
  'secret',
  'release-candidate',
  'leave-funds'
]
/** Flags that repeat, each value kept. */
const REPEATS = ['app', 'exclude-devices', 'accept-goldens', 'forward', 'lanes']
/** Flags whose value runs on through the next words that are not flags. */
const GREEDY = ['accept-goldens']

/** Parses flags; `--with` repeats. Unknown flags are refused. */
export function parseArgs(args: string[], known: string[]): Parsed {
  const out: Parsed = { positional: [], flags: {}, withs: [], lists: {} }
  for (let i = 0; i < args.length; ++i) {
    const arg = args[i]
    if (!arg.startsWith('--')) {
      out.positional.push(arg)
      continue
    }
    const [flag, inline] = arg.slice(2).split(/=(.*)/s, 2)
    if (!known.includes(flag))
      throw new Blocked(`unknown flag --${flag}\n${USAGE}`)
    if (SWITCHES.includes(flag)) {
      // A switch is on, or `=true` or `=false`: any other value is a typo,
      // never read as off:
      if (inline != null && inline !== 'true' && inline !== 'false')
        throw new Blocked(`--${flag} takes no value, or =true or =false`)
      out.flags[flag] = inline ?? 'true'
      continue
    }
    if (GREEDY.includes(flag) && inline == null) {
      const values: string[] = []
      while (i + 1 < args.length && !args[i + 1].startsWith('--'))
        values.push(args[++i])
      // A test file after the list is the positional, not a checkpoint:
      while (values.length > 0 && values[values.length - 1].endsWith('.e2e.ts'))
        out.positional.push(values.pop()!)
      if (values.length === 0) throw new Blocked(`--${flag} needs a value`)
      out.lists[flag] = [...(out.lists[flag] ?? []), ...values]
      continue
    }
    const value = inline ?? args[++i]
    // A flag's value is never another flag ("--name --ttl 30"):
    if (value == null || (inline == null && value.startsWith('--'))) {
      throw new Blocked(`--${flag} needs a value`)
    }
    if (flag === 'with') out.withs.push(value)
    else if (REPEATS.includes(flag))
      out.lists[flag] = [
        ...(out.lists[flag] ?? []),
        ...value.split(',').filter(item => item !== '')
      ]
    else out.flags[flag] = value
  }
  return out
}

/** Reads `--app <kind>=<id>`, each repeated. */
export function appIds(values: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const value of values) {
    const eq = value.indexOf('=')
    if (eq <= 0 || eq === value.length - 1)
      throw new Blocked(`--app takes <kind>=<id>, not ${value}`)
    out[value.slice(0, eq)] = value.slice(eq + 1)
  }
  return out
}

/** Reads `--with <module>=<ref>` for the stack's servers; other modules are refused. */
export function serverRefs(
  withs: string[],
  servers = pinnedServers(),
  modules: Modules = MODULES
): Partial<Record<ServerName, string>> {
  const refs: Partial<Record<ServerName, string>> = {}
  for (const item of parseWiths(withs, modules)) {
    const server = serverOfModule(servers, item.module)
    if (modules[item.module].kind !== 'server' || server == null) {
      throw new Blocked(
        `stack up takes --with only for ${SERVER_NAMES.map(
          name => servers[name].module
        ).join(', ')}, not ${item.module}`
      )
    }
    refs[server] = item.ref
  }
  return refs
}

function gitBranch(checkout: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: checkout,
      encoding: 'utf8'
    }).trim()
  } catch (error) {
    return 'checkout'
  }
}

const SERVERS_JSON = join(__dirname, 'stacks', 'servers.json')

/**
 * The work target, resolved once, the master on each of the developer's two
 * keys, opened at its first use, and the testing secrets.
 */
export interface Wiring {
  target: () => MasonTarget
  /** The master on the work key. */
  master: () => Master
  /** The master on the tester key. */
  secretsMaster: () => Master
  secrets: TestingSecrets
  /** Ends the masters that were opened. */
  close: () => void
}

export function wiringOf(env: NodeJS.ProcessEnv, deps: CliDeps): Wiring {
  let resolved: MasonTarget | undefined
  const target = (): MasonTarget => {
    resolved = resolved ?? workTarget(env)
    return resolved
  }
  const open = deps.openMaster ?? openMaster
  let work: Master | undefined
  let tester: Master | undefined
  const secretsMaster = (): Master => {
    tester = tester ?? open({ target: target(), key: secretsKeyOf(env).key })
    return tester
  }
  return {
    target,
    master: () => {
      work = work ?? open({ target: target() })
      return work
    },
    secretsMaster,
    secrets: testingSecrets({ master: secretsMaster }),
    close: () => {
      work?.close()
      tester?.close()
    }
  }
}

/** The S3 client for a Space. */
const s3Of = (deps: CliDeps): NonNullable<CliDeps['s3For']> =>
  deps.s3For ??
  (({ endpoint, region }, limitMs) =>
    spacesClient({ endpoint, region, limitMs }))

/** The module cache: the developer's own GitHub access over SSH. */
export function cacheOf(
  config: RunnerConfig,
  deps: CliDeps,
  print: (line: string) => void
): CacheContext {
  const remotes = config.moduleRemotes ?? {}
  return {
    dir: config.cacheDir,
    exec: execFile,
    say: print,
    ...(Object.keys(remotes).length === 0
      ? {}
      : {
          remoteFor: (module: string) => remotes[module] ?? remoteOf(module)
        }),
    ...deps.cache
  }
}

/** The push and prune's context: the machine's own git credentials. */
function branchContextOf(
  config: RunnerConfig,
  deps: CliDeps,
  print: (line: string) => void
): BranchContext {
  return {
    cache: cacheOf(config, deps, print),
    exec: execFile,
    env: process.env,
    say: print,
    now: () => new Date(),
    ...deps.build
  }
}

/** Builds `build`'s context, with real defaults. */
export function buildContextOf(
  config: RunnerConfig,
  wiring: Wiring,
  deps: CliDeps,
  print: (line: string) => void
): BuildContext {
  const mason = buildsClient({ master: wiring.master(), say: print })
  return {
    ...branchContextOf(config, deps, print),
    platform: process.platform,
    devSpace: config.devSpace,
    devKey: async () => await wiring.secrets.space(SECRETS.devSpace),
    s3For: s3Of(deps),
    fetchFn: fetch,
    mason,
    testingKey: async () => await wiring.secrets.space(SECRETS.testingSpace),
    pause: async () => {
      await new Promise(resolve => setTimeout(resolve, 30000))
    },
    buildTimeoutMinutes: config.buildTimeoutMinutes,
    ...deps.build
  }
}

/**
 * The bucket `stack up` keeps certificates in, its servers' IP_API, and a
 * delivering stack's Firebase sender (PUSH_FIREBASE_ADMIN, parsed).
 */
export interface StackSecrets {
  testing?: Space
  ipApi?: string
  firebaseAdmin?: object
}

/** Fetches `stack up`'s secrets from Mason with the tester key. */
async function stackUpSecretsOf(
  wiring: Wiring,
  push: PushMode = 'capture'
): Promise<StackSecrets> {
  const values = await wiring.secrets.get(
    neededSecrets({ command: 'stack up', push })
  )
  return {
    testing: await wiring.secrets.space(SECRETS.testingSpace),
    ipApi: values[SECRETS.ipApi],
    ...(push === 'deliver'
      ? { firebaseAdmin: firebaseAdminOf(values[SECRETS.pushFirebaseAdmin]) }
      : {})
  }
}

/** Reads `--push <mode>`: one of `PUSH_MODES`, `capture` when not given. */
export function pushOf(text: string | undefined): PushMode {
  if (text == null) return 'capture'
  const mode = PUSH_MODES.find(mode => mode === text)
  if (mode == null)
    throw new Blocked(`--push takes ${PUSH_MODES.join(' or ')}, not ${text}`)
  return mode
}

/**
 * Builds the stack context, with real defaults: Mason's machines and the
 * relay on the work key. Only `stack up` passes secrets; every other stack
 * command runs on the work key alone, and never resolves the tester key.
 */
export function contextOf(
  config: RunnerConfig,
  wiring: Wiring,
  secrets: StackSecrets,
  deps: CliDeps,
  print: (line: string) => void,
  env: NodeJS.ProcessEnv
): StackContext {
  const cache = cacheOf(config, deps, print)
  let machines: Machines | undefined
  const testing = (): Space => {
    // Only up's certificate reads the bucket, and up fetches TESTING_SPACE:
    if (secrets.testing == null)
      throw new Blocked(
        `this stack command did not fetch ${SECRETS.testingSpace}`
      )
    return secrets.testing
  }
  return {
    get machines() {
      machines = machines ?? machinesClient({ master: wiring.master() })
      return machines
    },
    relayFor: id => relayRemote(id, relayEnvOf(wiring.target(), env), execFile),
    get source() {
      return wiring.target().source
    },
    get s3() {
      return s3Of(deps)(testing())
    },
    get spaceKey() {
      return testing().key
    },
    get bucket() {
      return testing().bucket
    },
    config,
    exec: execFile,
    cache,
    servers: pinnedServers(),
    serversJsonText: readFileSync(SERVERS_JSON, 'utf8'),
    say: print,
    now: () => new Date(),
    suffix: stackSuffix,
    pause: async () => {
      await new Promise(resolve => setTimeout(resolve, 5000))
    },
    pollTries: 120,
    confirmTries: 24,
    host: hostname(),
    fetchFn: fetch,
    lookup: lookupV4,
    stacksDir: stackCacheDir(env),
    logsDir: stackLogsDir(env),
    scratchDir: () => mkdtempSync(join(tmpdir(), 'edge-e2e-pack-')),
    leftoverMs: leftoverMsOf(env),
    ...deps.context
  }
}

/**
 * The devices client on the work target, for its caller to close: its Mason
 * home is in the run's directory, or a temporary one for a command with none.
 */
export function devicesOf(
  wiring: Wiring,
  env: NodeJS.ProcessEnv,
  runDir?: string
): DevicesClient {
  return devicesClient({ target: wiring.target(), env, runDir })
}

/** Reads `--ttl <minutes>`: a whole number of minutes, 5 or more. */
export function ttlOf(text: string | undefined): number | undefined {
  if (text == null) return undefined
  const minutes = Number(text)
  if (!/^\d+$/.test(text) || !(minutes >= 5))
    throw new Blocked(
      `--ttl takes a whole number of minutes, 5 or more, not ${text}`
    )
  return minutes
}

/** Reads `--parallel <n>`: a whole number of lanes, 1 or more. */
export function parallelOf(text: string | undefined): number | undefined {
  if (text == null) return undefined
  if (!/^\d+$/.test(text) || Number(text) < 1)
    throw new Blocked(
      `--parallel takes a whole number of lanes, 1 or more, not ${text}`
    )
  return Number(text)
}

/** Brings a stack up for a checkout, with `--with`'s servers. */
async function stackUpFor(
  config: RunnerConfig,
  wiring: Wiring,
  deps: CliDeps,
  print: (line: string) => void,
  env: NodeJS.ProcessEnv,
  options: {
    checkout: string
    withs: string[]
    name?: string
    ttlMinutes?: number
    apiKeys?: string
    /** `--fixed-rates <file>`, over the checkout's own fixedRates.json. */
    fixedRates?: string
    /** `--push deliver`, or a run's scenario that needs it. */
    push?: PushMode
  } & Pick<UpOptions, 'onId' | 'signal'>
): Promise<StackRecord> {
  const { checkout } = options
  const refs = serverRefs(options.withs)
  // up needs IP_API and TESTING_SPACE (its certificate), and a delivering
  // stack PUSH_FIREBASE_ADMIN: read them now, so a missing one blocks before
  // anything is made.
  const secrets = await stackUpSecretsOf(wiring, options.push)
  const apiKeys = readApiKeys(
    options.apiKeys ??
      join(checkout, 'e2e', 'fixtures', 'stack', 'apiKeys.json')
  )
  const ctx = contextOf(config, wiring, secrets, deps, print, env)
  const firstRef = SERVER_NAMES.map(name => refs[name]).find(ref => ref != null)
  const identifier = identifierOf(firstRef ?? gitBranch(checkout))
  return await up(ctx, {
    identifier,
    checkout,
    name: options.name,
    ttlMinutes: options.ttlMinutes,
    refs,
    fixedRatesFile: options.fixedRates,
    ipApiKey: secrets.ipApi!,
    apiKeys,
    push: options.push,
    firebaseAdmin: secrets.firebaseAdmin,
    onId: options.onId,
    signal: options.signal
  })
}

/** A handle file's JSON, or a Blocked naming the file. */
function readHandleFile(path: string): any {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Blocked(`${path} is not a JSON handle file`)
  }
}

/** Whether `--stack` names a handle file, or a stack id; any other value blocks. */
function isHandleFile(ref: string): boolean {
  if (existsSync(ref)) return true
  if (parseStackId(ref) != null) return false
  throw new Blocked(`--stack takes a stack id or a handle file, not ${ref}`)
}

/** The stack id `--stack` names: itself, or the `id` of a handle file. */
function stackIdOf(ref: string): string {
  if (!isHandleFile(ref)) return ref
  const { id } = readHandleFile(ref) ?? {}
  if (typeof id !== 'string') throw new Blocked(`${ref} names no stack id`)
  return id
}

/**
 * A stack handle from a handle file (a stack's record, or the harness's
 * handle: its four fields, and `push` on a delivering stack), or a stack
 * id: the handle is read off the caller's own machine over the relay, and
 * cached. A record's own key pairs (`stackApiKeysOf`) come beside the
 * handle's fields; a record from before stacks made their own, or the
 * harness's handle, has none.
 */
export async function readStackRef(
  ctx: Pick<StackContext, 'machines' | 'source' | 'relayFor' | 'stacksDir'>,
  ref: string
): Promise<StackHandle & { apiKeys?: StackApiKeys }> {
  const handle: any = isHandleFile(ref)
    ? readHandleFile(ref)
    : (await readHandle(ctx, ref)).record
  if (
    typeof handle?.name !== 'string' ||
    handle?.control?.url == null ||
    handle?.hosts == null
  )
    throw new Blocked(`${ref} holds no stack handle (name, hosts, control)`)
  const apiKeys = stackApiKeysOf(handle)
  return { ...handleOf(handle), ...(apiKeys == null ? {} : { apiKeys }) }
}

/** The testing Space, where the secret worlds' blobs are. */
async function worldStoreOf(
  wiring: Wiring,
  deps: CliDeps
): Promise<WorldStore> {
  const space = await wiring.secrets.space(SECRETS.testingSpace)
  return { s3: s3Of(deps)(space), space }
}

/** Every dependency `run` needs, the real ones unless `deps.run` replaces them. */
export function runDepsOf(
  config: RunnerConfig,
  wiring: Wiring,
  deps: CliDeps,
  print: (line: string) => void,
  env: NodeJS.ProcessEnv,
  /** `run --fixed-rates <file>`, for the stack it brings up. */
  fixedRates?: string
): RunDeps {
  return {
    config,
    say: print,
    now: () => new Date(),
    sleep: async ms => {
      await new Promise(resolve => setTimeout(resolve, ms))
    },
    load: file =>
      loadSpec(file, { checkout: deps.checkout, harness: deps.harness }),
    checkKeys: async needs => {
      wiring.target()
      const values = await wiring.secrets.get(
        neededSecrets({
          command: 'run',
          stack: needs.stack,
          specSecrets: needs.specSecrets,
          push: needs.push,
          funds: needs.funds
        }),
        needs.specSecrets
      )
      // A malformed Firebase key blocks now, before any build, not at the
      // stack's bring-up:
      if (needs.stack === 'up' && needs.push === 'deliver')
        firebaseAdminOf(values[SECRETS.pushFirebaseAdmin])
      const out: Record<string, string> = {}
      for (const name of needs.specSecrets) out[name] = values[name]
      return out
    },
    devices: runDir => devicesOf(wiring, env, runDir),
    build: async (withs, checkout, options = {}): Promise<BuildAnswer> => {
      // Servers change only the stack; the build takes the app's modules:
      const ctx = buildContextOf(config, wiring, deps, print)
      const composition = await resolveComposition(
        ctx,
        parseWiths(withs),
        checkout,
        options
      )
      const answer = await buildComposition(ctx, composition)
      print(
        `build: ${answer.branch}@${answer.commit.slice(0, 8)} run ${
          answer.run
        } ios ${answer.builds.ios.id} android ${answer.builds.android.id} (${
          answer.reused ? 'reused' : 'built'
        })`
      )
      return answer
    },
    stackUp: async (checkout, withs, push, options = {}) => {
      const servers = parseWiths(withs)
        .filter(item => MODULES[item.module].kind === 'server')
        .map(item => `${item.module}=${item.ref}`)
      const record = await stackUpFor(config, wiring, deps, print, env, {
        checkout,
        withs: servers,
        fixedRates,
        push,
        ...options
      })
      return {
        id: record.id,
        handle: handleOf(record),
        apiKeys: record.apiKeys,
        expiresAt: record.expiresAt
      }
    },
    // One that is gone already (past its TTL, or taken down by hand) is down:
    stackDown: async id => {
      // Quiet, since an interrupted or failed bring-up has taken its own
      // machine down already:
      await down(contextOf(config, wiring, {}, deps, print, env), id, {
        quiet: true
      })
    },
    readStack: async ref =>
      await readStackRef(contextOf(config, wiring, {}, deps, print, env), ref),
    control: handle => controlClient(handle.control),
    goldens: async (): Promise<GoldenStore> => {
      const space = await wiring.secrets.space(SECRETS.testingSpace)
      return goldenStore(s3Of(deps)(space), space.key, space.bucket)
    },
    download: async (buildId, path) => {
      await downloadBuild(wiring.master(), buildId, path, {
        timeoutMs: BUILD_DOWNLOAD_MS
      })
    },
    testingStore: async () => await worldStoreOf(wiring, deps),
    secretWorld: async (checkout, world) =>
      await fetchRunWorld(
        {
          checkout,
          store: async () => await worldStoreOf(wiring, deps)
        },
        world
      ),
    nonces: terms => nonceClient({ servers: config.evmRpcServers, ...terms }),
    edgeCli: async checkout =>
      await buildEdgeCli(checkout, { exec: execFile, say: print }),
    funds: async () =>
      await openFunds({
        secrets: wiring.secrets,
        s3For: s3Of(deps),
        now: deps.run?.now,
        sleep: deps.run?.sleep
      }),
    containment: new Containment({ say: print }),
    ...deps.run
  }
}

/** Every dependency `world capture` and `world verify` need. */
function worldDepsOf(
  config: RunnerConfig,
  wiring: Wiring,
  deps: CliDeps,
  print: (line: string) => void,
  env: NodeJS.ProcessEnv,
  options: { checkout: string }
): SecretWorldDeps {
  const { checkout } = options
  // npm runs scripts from the package root, and records where it was called:
  const cwd = env.INIT_CWD ?? process.cwd()
  return {
    checkout,
    say: print,
    now: () => new Date(),
    store: async () => await worldStoreOf(wiring, deps),
    readStack: async ref => {
      const file = resolve(cwd, ref)
      return await readStackRef(
        contextOf(config, wiring, {}, deps, print, env),
        existsSync(file) ? file : ref
      )
    },
    control: handle => controlClient(handle.control),
    openContext: openNodeContext,
    nonces: () => nonceClient({ servers: config.evmRpcServers }),
    cwd,
    ...deps.world
  }
}

/** `world capture` and a secret world's `world verify`; answers the exit code. */
async function worldCommand(
  args: string[],
  config: RunnerConfig,
  wiring: Wiring,
  deps: CliDeps,
  print: (line: string) => void,
  env: NodeJS.ProcessEnv
): Promise<number> {
  let parsed = parseArgs(args, ['stack', 'secret', 'accounts', 'as'])
  // A verify that passed over `--as` would be of another world than was meant:
  if (parsed.positional[0] === 'verify') parsed = parseArgs(args, ['stack'])
  const [verb, world, ...extra] = parsed.positional
  const { accounts, stack } = parsed.flags
  if ((verb !== 'capture' && verb !== 'verify') || extra.length > 0)
    throw new Blocked(USAGE)
  if (world == null || stack == null)
    throw new Blocked(`world ${verb} needs a world and --stack\n${USAGE}`)
  const worldDeps = worldDepsOf(config, wiring, deps, print, env, {
    checkout: deps.checkout ?? CHECKOUT
  })
  if (verb === 'verify') {
    if (!isSecretWorld(world))
      throw new Blocked(
        `${world} is a public world: npm run -s e2e -- world verify ${world}`
      )
    const passed = await verifySecretWorld(worldDeps, { world, stack })
    return passed ? EXIT_CODES.passed : EXIT_CODES.failed
  }
  if (accounts == null)
    throw new Blocked(`world capture needs --accounts\n${USAGE}`)
  await captureSecretWorld(worldDeps, {
    world,
    as: parsed.flags.as,
    secret: parsed.flags.secret === 'true',
    stack,
    accounts
  })
  return EXIT_CODES.passed
}

/** Every dependency `lanes run` needs: a run's, the image and the lanes' processes. */
export function lanesDepsOf(
  config: RunnerConfig,
  wiring: Wiring,
  deps: CliDeps,
  print: (line: string) => void,
  env: NodeJS.ProcessEnv
): LanesDeps {
  // Taken now: while a Mason client is open here, this process's environment
  // names that client's own home, where a lane would find no work target.
  const laneEnv = { ...env }
  return {
    ...runDepsOf(config, wiring, deps, print, env),
    stackImage: async () =>
      await makeImage(contextOf(config, wiring, {}, deps, print, env)),
    laneProcess: async (args, line, stop) =>
      await execLines(
        process.execPath,
        ['-r', 'sucrase/register', join('e2e', 'cli.ts'), ...args],
        { cwd: deps.checkout ?? CHECKOUT, env: laneEnv, stop },
        line
      ),
    ...deps.lanes
  }
}

/**
 * `secrets check`: both keys, the project the tester key sees and the
 * testing secrets, names only. Answers the exit code: 2 when the work target
 * or the tester key is missing or refused, the tester key sees no project or
 * several, or a required name is not present; else 0. A warning that the
 * work key can read that project's secrets leaves the code alone.
 */
async function secretsCheck(
  wiring: Wiring,
  env: NodeJS.ProcessEnv,
  print: (line: string) => void
): Promise<number> {
  const target = wiring.target()
  let ok = true
  print(`work key: ${target.source} on ${target.origin}`)
  const devices = devicesOf(wiring, env)
  try {
    for (const check of await checkDevicesKey(devices)) {
      ok = ok && check.ok
      print(check.line)
    }
  } finally {
    await devices.close()
  }
  // One look, with no ride: a check answers now.
  const mason = buildsClient({
    master: wiring.master(),
    say: print,
    outageMs: 0
  })
  try {
    await mason.read(
      'the build list',
      'builds.read',
      async master =>
        await master.builds.list({ project: GUI_PROJECT, limit: 1 })
    )
    print('builds.read: ok')
  } catch (error) {
    ok = false
    print(`builds.read: ${(error as Error).message}`)
  }
  try {
    const mine = await machinesClient({ master: wiring.master() }).list()
    print(`testMachines.lease: ok, ${mine.length} machine(s) of yours`)
  } catch (error) {
    ok = false
    print(`testMachines.lease: ${(error as Error).message}`)
  }

  // The tester key's one project holds the testing secrets:
  print(`tester key: ${secretsKeyOf(env).source} on ${target.origin}`)
  const project = await secretsProjectOf(wiring.secretsMaster())
  print(
    `testing secrets: Mason's ${project} project, the one the tester key sees`
  )

  // The isolation probe: the work key should not reach that project's secrets.
  const listed = await listVariants(wiring.master(), project)
  if (listed.status === 200) {
    print(`WARNING: ${workKeyOf(target)} can list ${project}'s secret names`)
    const variant = defaultVariantOf(
      listed.variants ?? [],
      SECRETS.testingSpace
    )
    const read =
      variant == null
        ? undefined
        : await fetchVariant(wiring.master(), project, variant)
    if (read?.status === 200)
      print(
        `WARNING: ${workKeyOf(
          target
        )} can read ${project}'s secrets; make a work key without secrets.read and without ${project} in its projects (e2e/runner/README.md)`
      )
  } else if (listed.status === 403 || listed.status === 404) {
    print(
      `work key and ${project}'s secrets: refused (${listed.status}), as it should be`
    )
  } else {
    print(`work key and ${project}'s secrets: Mason answered ${listed.status}`)
  }

  // Each name's state, listed with the tester key:
  for (const row of await checkTestingSecrets(
    wiring.secretsMaster(),
    project
  )) {
    ok = ok && row.state === 'present'
    print(`${row.name}: ${row.state}`)
  }
  return ok ? 0 : EXIT_CODES.blocked
}

/** Runs one command, answering its exit code. */
export async function main(
  args: string[],
  deps: CliDeps = {}
): Promise<number> {
  const env = deps.env ?? process.env
  const rawPrint =
    deps.print ??
    ((line: string) => {
      console.log(line)
    })
  const print = (line: string): void => {
    rawPrint(hide(line))
  }
  const wiring = wiringOf(env, deps)
  try {
    if (
      args.some(
        arg => arg === '--secrets-file' || arg.startsWith('--secrets-file=')
      )
    )
      throw new Blocked(NO_SECRETS_FILE)
    if (args.some(arg => arg === '--checkout' || arg.startsWith('--checkout=')))
      throw new Blocked(NO_CHECKOUT)
    const checkout = deps.checkout ?? CHECKOUT
    const [group, command, ...rest] = args
    const config = loadConfig(env)
    if (group === 'run') {
      const parsed = parseArgs(args.slice(1), [
        'scenario',
        'surface',
        'stack',
        'with',
        'exclude-devices',
        'accept-goldens',
        'run-dir',
        'app',
        'fixed-rates',
        'production'
      ])
      const [file, ...extra] = parsed.positional
      if (file == null || extra.length > 0) throw new Blocked(USAGE)
      const fixedRates = parsed.flags['fixed-rates']
      // A stack already up keeps the fixed rates it was brought up with:
      if (fixedRates != null && parsed.flags.stack != null)
        throw new Blocked(
          `--fixed-rates sets the rates of the stack run brings up, so it cannot go with --stack (POST /rates/fixed changes a running stack's)\n${USAGE}`
        )
      const answer = await runTest(
        runDepsOf(config, wiring, deps, print, env, fixedRates),
        {
          file,
          scenario: parsed.flags.scenario,
          surface: parsed.flags.surface,
          stack: parsed.flags.stack,
          withs: parsed.withs,
          excludeDevices: parsed.lists['exclude-devices'] ?? [],
          acceptGoldens: parsed.lists['accept-goldens'] ?? [],
          runDir: parsed.flags['run-dir'],
          apps: appIds(parsed.lists.app ?? []),
          production: parsed.flags.production === 'true'
        }
      )
      print(`result: ${join(answer.runDir, 'result.json')}`)
      return answer.exitCode
    }
    if (group === 'lane') {
      const parsed = parseArgs(rest, [
        'surface',
        'run-dir',
        'release-candidate',
        'leave-funds'
      ])
      const [lane, ...extra] = parsed.positional
      const { surface } = parsed.flags
      if (command !== 'run' || lane == null || extra.length > 0)
        throw new Blocked(USAGE)
      if (surface == null)
        throw new Blocked(`lane run needs --surface\n${USAGE}`)
      const answer = await runLane(
        runDepsOf(config, wiring, deps, print, env),
        {
          lane,
          surface,
          runDir: parsed.flags['run-dir'],
          checkout,
          releaseCandidate: parsed.flags['release-candidate'] === 'true',
          leaveFunds: parsed.flags['leave-funds'] === 'true'
        }
      )
      if (answer.laneDir !== '')
        print(`lane: ${join(answer.laneDir, LANE_JSON)}`)
      return answer.exitCode
    }
    if (group === 'lanes') {
      const parsed = parseArgs(rest, [
        'lanes',
        'surface',
        'parallel',
        'release-candidate'
      ])
      const lanes = parsed.lists.lanes ?? []
      const { surface } = parsed.flags
      if (command !== 'run' || parsed.positional.length > 0)
        throw new Blocked(USAGE)
      if (lanes.length === 0 || surface == null)
        throw new Blocked(`lanes run needs --lanes and --surface\n${USAGE}`)
      const parallel = parallelOf(parsed.flags.parallel)
      const answer = await runLanes(
        lanesDepsOf(config, wiring, deps, print, env),
        {
          lanes,
          surface,
          parallel,
          checkout,
          releaseCandidate: parsed.flags['release-candidate'] === 'true'
        }
      )
      return answer.exitCode
    }
    if (group === 'devices') {
      if (command != null) throw new Blocked(USAGE)
      const client = devicesOf(wiring, env)
      const excluded = excludedSet(config.excludeDevices)
      let listed: ListedDevice[]
      try {
        listed = await client.list()
      } finally {
        await client.close()
      }
      for (const device of listed) {
        const own = capabilitiesOf(device)
        const holder =
          device.lease == null
            ? 'free'
            : `leased by ${device.lease.holder ?? '?'}${
                device.lease.label == null ? '' : ` (${device.lease.label})`
              }`
        print(
          `${device.id}  ${own?.class ?? '(no class)'}  [${(
            own?.features ?? []
          ).join(', ')}]  ${holder}${
            isExcluded(device, excluded) ? '  excluded' : ''
          }`
        )
      }
      if (listed.length === 0) print(`${client.name} lists no device`)
      return 0
    }
    if (group === 'goldens') {
      const parsed = parseArgs(rest, ['from', 'to', 'dry-run', 'stage'])
      if (parsed.positional.length > 0) throw new Blocked(USAGE)
      if (command !== 'merge' && command !== 'drop') throw new Blocked(USAGE)
      const space = await wiring.secrets.space(SECRETS.testingSpace)
      const store = goldenStore(s3Of(deps)(space), space.key, space.bucket)
      if (command === 'merge') {
        const { from, to } = parsed.flags
        if (from == null || to == null)
          throw new Blocked(`goldens merge needs --from and --to\n${USAGE}`)
        // The parent chain is this checkout's e2e/goldens.json:
        await mergeStages(store, {
          from,
          to,
          suite: readSuite(checkout),
          dryRun: parsed.flags['dry-run'] === 'true',
          say: print
        })
        return 0
      }
      const stage = parsed.flags.stage
      if (stage == null)
        throw new Blocked(`goldens drop needs --stage\n${USAGE}`)
      await dropStage(store, { stage, say: print })
      return 0
    }
    if (group === 'world')
      return await worldCommand(args.slice(1), config, wiring, deps, print, env)
    if (group === 'escrow') {
      const isSweep = command === 'sweep'
      const isSelftest = command === 'selftest'
      const known = isSweep
        ? ['since', 'dry-run', 'stuck']
        : isSelftest
        ? ['stack']
        : []
      const { positional, flags } = parseArgs(rest, known)
      if (
        positional.length > 0 ||
        (!isSweep && !isSelftest && command !== 'setup')
      )
        throw new Blocked(USAGE)
      if (isSelftest) {
        const { stack } = flags
        if (stack == null)
          throw new Blocked(`escrow selftest needs --stack\n${USAGE}`)
        return await selftestEscrow(
          runDepsOf(config, wiring, deps, print, env),
          { stack, checkout }
        )
      }
      const escrowDeps: EscrowCommandDeps = {
        secrets: wiring.secrets,
        s3For: s3Of(deps),
        env,
        say: print,
        ...deps.escrow
      }
      if (isSweep)
        return await sweepEscrow(escrowDeps, {
          since: flags.since,
          dryRun: flags['dry-run'] === 'true',
          stuck: flags.stuck
        })
      await setUpEscrow(escrowDeps)
      return 0
    }
    if (group === 'secrets' && command === 'check') {
      if (parseArgs(rest, []).positional.length > 0) throw new Blocked(USAGE)
      return await secretsCheck(wiring, env, print)
    }
    if (group === 'build') {
      const parsed = parseArgs(args.slice(1), ['with', 'production'])
      if (parsed.positional.length > 0) throw new Blocked(USAGE)
      const named = parseWiths(parsed.withs)
      const ctx = buildContextOf(config, wiring, deps, print)
      const composition = await resolveComposition(ctx, named, checkout, {
        production: parsed.flags.production === 'true'
      })
      const answer = await buildComposition(ctx, composition)
      print(
        `build: ${answer.branch}@${answer.commit.slice(0, 8)} run ${
          answer.run
        } ios ${answer.builds.ios.id} android ${answer.builds.android.id} (${
          answer.reused ? 'reused' : 'built'
        })`
      )
      return 0
    }
    if (group === 'builds' && command === 'prune') {
      await pruneBuilds(branchContextOf(config, deps, print))
      return 0
    }
    if (group !== 'stack') throw new Blocked(USAGE)
    switch (command) {
      case 'up': {
        const parsed = parseArgs(rest, [
          'name',
          'ttl',
          'with',
          'api-keys',
          'fixed-rates',
          'push'
        ])
        if (parsed.positional.length > 0) {
          throw new Blocked(
            `stack up takes no ${parsed.positional[0]}\n${USAGE}`
          )
        }
        const ttlMinutes = ttlOf(parsed.flags.ttl)
        const push = pushOf(parsed.flags.push)
        // Before the stack has an id there is nothing to wait for, and
        // nothing to come:
        let chosen = false
        const record = await interruptible(
          deps,
          print,
          'taking down what this stack up made',
          async signal =>
            await stackUpFor(config, wiring, deps, print, env, {
              checkout,
              withs: parsed.withs,
              name: parsed.flags.name,
              ttlMinutes,
              apiKeys: parsed.flags['api-keys'],
              fixedRates: parsed.flags['fixed-rates'],
              push,
              onId: () => {
                chosen = true
              },
              signal
            }),
          () => chosen
        )
        print(`stack: ${record.id} ${record.name}`)
        return 0
      }
      case 'down': {
        const id = onlyId(rest, 'down')
        await down(contextOf(config, wiring, {}, deps, print, env), id)
        return 0
      }
      case 'status': {
        if (parseArgs(rest, []).positional.length > 0) throw new Blocked(USAGE)
        for (const line of await status(
          contextOf(config, wiring, {}, deps, print, env)
        ))
          print(line)
        return 0
      }
      case 'reap': {
        if (parseArgs(rest, []).positional.length > 0) throw new Blocked(USAGE)
        const gone = await reap(contextOf(config, wiring, {}, deps, print, env))
        print(
          gone.length === 0 ? 'Nothing to reap.' : `Reaped: ${gone.join(', ')}`
        )
        return 0
      }
      case 'handle': {
        const id = onlyId(rest, 'handle')
        const { path } = await readHandle(
          contextOf(config, wiring, {}, deps, print, env),
          id
        )
        print(path)
        return 0
      }
      case 'ssh': {
        // Words after the id are the command too, for when npm run has taken
        // the only `--`; a command with flags follows a `--`.
        const dash = rest.indexOf('--')
        const own = dash < 0 ? rest : rest.slice(0, dash)
        const parsed = parseArgs(own, ['forward'])
        const [id, ...extra] = parsed.positional
        if (id == null)
          throw new Blocked(`stack ssh needs one stack id\n${USAGE}`)
        const commandWords = [
          ...extra,
          ...(dash < 0 ? [] : rest.slice(dash + 1))
        ]
        const forwards = parsed.lists.forward ?? []
        for (const forward of forwards)
          if (!/^\d{1,5}:\d{1,5}$/.test(forward))
            throw new Blocked(
              `--forward takes <local port>:<remote port>, not ${forward}`
            )
        const ctx = contextOf(config, wiring, {}, deps, print, env)
        const machine = await stackMachine(ctx, id)
        const relayEnv = relayEnvOf(wiring.target(), env)
        const bin = await (
          deps.masonBin ??
          (async (runEnv: NodeJS.ProcessEnv) =>
            await masonCliBin({ env: runEnv }))
        )(relayEnv)
        return await (deps.interactive ?? execInherit)(
          bin,
          [
            'ssh',
            machine.id,
            ...forwards.flatMap(forward => ['--forward', forward]),
            ...(commandWords.length === 0 ? [] : ['--', ...commandWords])
          ],
          relayEnv
        )
      }
      case 'check': {
        const { positional, flags } = parseArgs(rest, ['stack'])
        if (positional.length !== 1 || positional[0] !== 'egress')
          throw new Blocked(`stack check takes egress\n${USAGE}`)
        if (flags.stack == null)
          throw new Blocked(`stack check egress needs --stack\n${USAGE}`)
        const ctx = contextOf(config, wiring, {}, deps, print, env)
        const machine = await stackMachine(ctx, stackIdOf(flags.stack))
        const rows = await checkEgress(ctx.relayFor(machine.id))
        for (const row of rows)
          print(
            'status' in row
              ? `${row.host}: answered ${row.status}`
              : `${row.host}: no answer (curl exit ${row.curlExit})`
          )
        const shut = rows.filter(row => 'curlExit' in row).map(row => row.host)
        if (shut.length > 0)
          throw new Blocked(`the stack cannot reach ${shut.join(', ')}`)
        return 0
      }
      case 'image': {
        if (parseArgs(rest, []).positional.length > 0) throw new Blocked(USAGE)
        const ctx = contextOf(config, wiring, {}, deps, print, env)
        const name = await interruptible(
          deps,
          print,
          'destroying the image builder this stack image made',
          async signal => await makeImage(ctx, signal)
        )
        print(`image: ${name}`)
        return 0
      }
      default:
        throw new Blocked(USAGE)
    }
  } catch (error) {
    print(errorLine(error))
    if (statusOf(error) === 'failed' && env.EDGE_E2E_CONFIG == null)
      print(`(settings: ${configPath(env)})`)
    return EXIT_CODES[statusOf(error)]
  } finally {
    wiring.close()
  }
}

/**
 * Runs a command's work so that a SIGHUP, SIGINT or SIGTERM ends it
 * cleanly (signals.ts): `signal` is aborted, the work takes back what it made, and
 * the process exits with the signal's code once it has. Every command that
 * makes a machine goes through here, and `run`, which leases phones too, has
 * its own (run.ts). `worthWaiting` says whether there is anything to take
 * back; without it the exit waits for the work.
 */
async function interruptible<T>(
  deps: CliDeps,
  print: (line: string) => void,
  doing: string,
  work: (signal: AbortSignal) => Promise<T>,
  worthWaiting: () => boolean = () => true
): Promise<T> {
  let working: Promise<T> | undefined
  const interrupt = onInterrupt({
    signals: deps.signals,
    now: deps.context?.now ?? (() => new Date()),
    say: print,
    doing,
    cleanUp: async () => {
      if (worthWaiting()) await working?.catch(() => undefined)
    }
  })
  try {
    working = work(interrupt.signal)
    return await working
  } finally {
    await interrupt.exited()
    interrupt.off()
  }
}

/** The one stack id a `stack <command> <id>` takes. */
function onlyId(rest: string[], command: string): string {
  const [id, ...extra] = parseArgs(rest, []).positional
  if (id == null || extra.length > 0)
    throw new Blocked(`stack ${command} needs one stack id\n${USAGE}`)
  return id
}

/* c8 ignore start */
if (require.main === module) {
  // As e2e/cli.ts does, for a command that never answers:
  process.exitCode = 3
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    (error: unknown) => {
      const { stack } = (error ?? {}) as { stack?: unknown }
      console.error(hide(String(stack ?? error)))
      process.exit(3)
    }
  )
}
/* c8 ignore stop */
