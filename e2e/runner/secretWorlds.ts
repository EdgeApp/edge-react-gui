// Secret worlds: accounts with real balances and history, whose data never
// enters the repository, which is public.
//
//   worlds/<world>/<sha256>.tar.zst            in the private testing Space:
//                                              the credentials, each wallet's
//                                              address, each EVM wallet's
//                                              nonce, and the documents
//   e2e/fixtures/worlds/<world>/pin.sha256     in git: that hash, and nothing
//                                              else of the blob's
//
// The pin works as a golden's does: a branch that captures nothing uses the
// one it inherited, and capturing again leaves the old blob, which another
// branch may still pin.
//
// Here the credentials live in memory only. Each is remembered for redaction
// the moment it is read, and so is each address; a PIN is too short for that,
// so no line, error or record made here holds one. A nonce is never printed.
// The stack is sent the documents without any of them. edge-core-js's own
// files are in a private directory that goes when the command ends, and its
// log is dropped.

import { execFileSync } from 'node:child_process'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { format, inspect } from 'node:util'

import {
  asArray,
  asJSON,
  asMaybe,
  asObject,
  asString,
  asUnknown
} from 'cleaners'
import type { EdgeAccount, EdgeContext } from 'edge-core-js'

import type { ApiKeyPair } from '../../src/util/apiKeyPair'
import { errorMessage } from '../../src/util/errorMessage'
import {
  type AccountSpec,
  describeAccounts,
  isIpChallenge,
  isSecretWorld,
  type OpenContext,
  pluginIdOf,
  readWorldPin,
  secretAccountProblems,
  type SecretWorldSpec,
  secretWorldStrays,
  verifyWorld,
  withoutCredentials,
  withTimeout,
  WORLD_PIN,
  type WorldDeps,
  worldFilesOf
} from '../core/worlds'
import { MAX_BODY_BYTES } from '../stack/server.ts' // Not '../stack/server', which is the entry that starts one.
import {
  asWorldFiles,
  isWorldName,
  WORLD_DATABASES,
  type WorldAccount,
  type WorldFiles,
  type WorldWallet
} from '../stack/world'
import { pidAlive } from './compositions/dirLock'
import { Containment, type StrayTarget } from './contain'
import { Blocked, HarnessFault, statusOf } from './errors'
import { sha256Of } from './goldens'
import type { StackHandle } from './harness'
import { hide, MIN_SECRET, remember } from './redact'
import type { SpacesClient } from './spaces'
import {
  isEvmAddress,
  type NonceClient,
  NonceUnread,
  spendReaderOf
} from './spendReaders'
import { noStackKeys, type StackApiKeys } from './stacks/pool'
import type { ControlClient } from './stacks/restore'
import type { Space } from './testingSecrets'
import { packWorld, unpackWorld, zstdOf } from './worldArchive'

/** The most documents a world may hold: a restore reads each one's revisions with a request of its own. */
export const MAX_WORLD_DOCS = 5000

/** The testing Space, with the client that reaches it. */
export interface WorldStore {
  s3: Pick<
    SpacesClient,
    'deleteObject' | 'getObject' | 'objectExists' | 'putObject'
  >
  space: Pick<Space, 'bucket' | 'key'>
}

export interface SecretWorldDeps {
  /** The checkout whose worlds and pins are read and written. */
  checkout: string
  say: (line: string) => void
  now: () => Date
  store: () => Promise<WorldStore>
  /**
   * The stack `--stack` names, with its own key pairs when its record holds
   * them: the `harness` pair signs in to the world's accounts.
   */
  readStack: (ref: string) => Promise<StackHandle & { apiKeys?: StackApiKeys }>
  control: (
    handle: StackHandle
  ) => Pick<ControlClient, 'captureWorld' | 'restoreWorld'>
  openContext: OpenContext
  /** Makes the nonce reader of one capture. */
  nonces: () => NonceClient
  /** Where a typed relative path starts. */
  cwd: string
  walletTimeoutMs?: number
  /** Where the scratch directory is made. */
  scratchRoot?: string
  /** This process: its signals and stray errors, and what ends it. */
  process?: SignalTarget
}

export interface CaptureOptions {
  /** The world whose `world.ts` is read. */
  world: string
  /** `--as`: the world captured, when it is another. */
  as?: string
  secret: boolean
  stack: string
  /** `--accounts`: the file with the credentials. */
  accounts: string
}

const worldDirOf = (checkout: string, world: string): string =>
  join(checkout, 'e2e', 'fixtures', 'worlds', world)

/** Where a world's blob is in the testing Space. */
export const blobKey = (world: string, sha: string): string =>
  `worlds/${world}/${sha}.tar.zst`

// ---- What is hidden ----

/**
 * A username as edge-core-js sends and answers it (its `fixUsername`), or
 * nothing for one it refuses.
 */
export function normalizedUsername(username: string): string | undefined {
  const out = username
    .toLowerCase()
    .replace(/[ \f\r\n\t\v]+/g, ' ')
    .replace(/ $/, '')
    .replace(/^ /, '')
  return /^[ -~]*$/.test(out) ? out : undefined
}

/** Remembers a text for redaction, as it is and as JSON and Node's own printing escape it. */
function rememberText(text: string): void {
  remember(text)
  remember(JSON.stringify(text).slice(1, -1))
  remember(inspect(text).slice(1, -1))
}

function rememberCredentials(username?: string, password?: string): void {
  for (const text of [username, password]) {
    if (text != null) rememberText(text)
  }
  if (username == null) return
  const normalized = normalizedUsername(username)
  if (normalized != null) rememberText(normalized)
}

function rememberWallet({ id, receiveAddress }: WorldWallet): void {
  remember(id)
  if (receiveAddress == null) return
  remember(receiveAddress)
  remember(receiveAddress.toLowerCase())
}

/** No credential, but an error of the stack's may quote one, and they name the account. */
function rememberIds({
  loginId,
  loginIds,
  repos
}: Pick<WorldAccount, 'loginId' | 'loginIds' | 'repos'>): void {
  remember([loginId, ...loginIds, ...repos])
}

/** Why an account's credentials cannot be hidden or used, by field alone. */
function credentialProblem(
  username: string,
  password: string
): string | undefined {
  const normalized = normalizedUsername(username)
  if (normalized == null) {
    return 'username has a character edge-core-js refuses'
  }
  for (const [field, text] of [
    ['username', normalized],
    ['password', password]
  ]) {
    if (text.length < MIN_SECRET) {
      return `${field} is under ${MIN_SECRET} characters, too short to be hidden`
    }
  }
}

// ---- The accounts file ----

/** Whether a path is inside a git working tree: a `.git` in any parent. */
function isInGitTree(path: string): boolean {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return true
    if (dir === dirname(dir)) return false
  }
}

const modeOf = (stats: Stats): string =>
  (stats.mode & 0o777).toString(8).padStart(4, '0')

/**
 * Why a file's macOS access control list lets others at it, which its mode
 * does not show. Any right given to another is refused, since one such as
 * `writesecurity` leads to the rest. Elsewhere there is nothing to ask: a
 * Linux list shows in the mode, as its group's bits.
 */
function aclProblem(path: string): string | undefined {
  if (process.platform !== 'darwin') return
  let listing: string
  try {
    listing = execFileSync('/bin/ls', ['-lde', path], {
      encoding: 'utf8',
      env: { LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch {
    return 'has an access control list that could not be read'
  }
  // ` 0: group:everyone inherited allow read`, after the file's own line:
  const others = [...listing.matchAll(/^ \d+: (.+?) (?:inherited )?allow /gm)]
    .map(([, who]) => who)
    .filter(who => who !== `user:${userInfo().username}`)
  if (others.length === 0) return
  return `has an access control list that allows ${others.join(
    ', '
  )}, so others can reach it: chmod -N it`
}

/**
 * Reads a file of credentials that only its owner can read and no repository
 * holds. It is opened once, and its type, owner and mode are checked through
 * that descriptor. Its access control list and its place can only be asked by
 * path, so a comparison ties the path to the open file.
 */
function readPrivateFile(path: string): string {
  const refuse = (why: string): Blocked =>
    new Blocked(`--accounts: ${path} ${why}`)
  let fd: number
  try {
    // Non-blocking, since opening a pipe waits for its writer:
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    )
  } catch (error: unknown) {
    const { code } = error as { code?: unknown }
    throw refuse(
      code === 'ELOOP'
        ? 'is a symbolic link; name the file itself'
        : `cannot be opened (${String(code)})`
    )
  }
  try {
    const stats = fstatSync(fd)
    if (!stats.isFile()) throw refuse('is not a regular file')
    if (stats.uid !== process.getuid?.()) throw refuse('is not your own')
    if ((stats.mode & 0o077) !== 0) {
      throw refuse(
        `has mode ${modeOf(
          stats
        )}, so others can read or write it: chmod 600 it`
      )
    }
    const real = realpathSync(path)
    const shared = aclProblem(real)
    if (shared != null) throw refuse(shared)
    // Without this, both checks by path could be of another file:
    const { dev, ino } = statSync(real)
    if (dev !== stats.dev || ino !== stats.ino) {
      throw refuse('was replaced while it was read')
    }
    if (isInGitTree(real)) {
      throw refuse('is inside a git working tree; keep it outside every one')
    }
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}

/** An accounts file, each field loose where the refusal must name its role. */
const asAccountsFile = asObject({
  accounts: asArray(
    asMaybe(
      asObject({
        role: asMaybe(asString),
        username: asMaybe(asString),
        password: asMaybe(asString),
        pin: asUnknown
      }),
      () => ({
        role: undefined,
        username: undefined,
        password: undefined,
        pin: undefined
      })
    )
  )
})

/**
 * The declared accounts with the credentials of an accounts file, in the
 * shape of `accounts.json`, of which nothing else is read. An error names the
 * role and field and never a value, and not a role only the file has.
 */
function readCredentials(path: string, spec: SecretWorldSpec): AccountSpec[] {
  const refuse = (why: string): Blocked => new Blocked(`--accounts: ${why}`)
  const text = readPrivateFile(path)
  let rows: ReturnType<typeof asAccountsFile>['accounts']
  try {
    rows = asJSON(asAccountsFile)(text).accounts
  } catch (error) {
    // Never the message: the parser's quotes the text, and a cleaner's the
    // value. The parser alone throws a SyntaxError:
    throw refuse(
      error instanceof SyntaxError
        ? 'the file is not JSON'
        : 'the file has no accounts list'
    )
  }
  for (const row of rows) rememberCredentials(row.username, row.password)
  const byRole = new Map<string, (typeof rows)[number]>()
  for (const [i, row] of rows.entries()) {
    const { role } = row
    if (role == null || !spec.accounts.some(one => one.role === role)) {
      throw refuse(`accounts[${i}] has no role that world.ts declares`)
    }
    if (byRole.has(role)) {
      throw refuse(`accounts[${i}] repeats the role of another`)
    }
    byRole.set(role, row)
  }
  return spec.accounts.map(({ role, ipValidation, wallets }) => {
    const row = byRole.get(role)
    if (row == null) throw refuse(`no account has the role ${role}`)
    const { username, password, pin } = row
    if (username == null || username === '') {
      throw refuse(`${role} has no username`)
    }
    if (password == null || password === '') {
      throw refuse(`${role} has no password`)
    }
    if (pin !== undefined && (typeof pin !== 'string' || pin === '')) {
      throw refuse(`${role}'s pin must be a string, or left out`)
    }
    const problem = credentialProblem(username, password)
    if (problem != null) throw refuse(`${role}'s ${problem}`)
    return {
      role,
      username,
      password,
      ...(pin === undefined ? {} : { pin }),
      ipValidation,
      wallets
    }
  })
}

// ---- world.ts ----

/** The accounts a world declares, each one a secret world may hold. */
function readDeclaration(checkout: string, world: string): SecretWorldSpec {
  const path = join(worldDirOf(checkout, world), 'world.ts')
  const refuse = (why: string): Blocked =>
    new Blocked(`world ${world}'s world.ts ${why}`)
  if (!existsSync(path)) throw new Blocked(`world ${world} has no world.ts`)
  let accounts: unknown
  try {
    accounts = require(path).world?.accounts
  } catch (error: unknown) {
    throw refuse(`does not load: ${String(error)}`)
  }
  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw refuse('declares no accounts')
  }
  return {
    accounts: accounts.map((raw: SecretWorldSpec['accounts'][number], i) => {
      const [problem] = secretAccountProblems(raw, !isSecretWorld(world))
      if (problem != null) {
        throw refuse(`accounts[${i}] (${String(raw?.role)}) ${problem}`)
      }
      const { role, ipValidation, wallets } = raw
      for (const { type } of wallets) {
        if (spendReaderOf(type) == null) {
          throw refuse(
            `gives ${role} a wallet on ${pluginIdOf(
              type
            )}, where nothing here can tell a spend (SPEND_READERS, e2e/runner/spendReaders.ts)`
          )
        }
      }
      return { role, ipValidation, wallets }
    })
  }
}

// ---- edge-core-js, kept quiet ----

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
const SCRATCH = 'edge-e2e-secret-'

/** Removes this user's scratch directories whose processes ended without doing so. */
function sweepScratch(root: string): void {
  for (const name of readdirSync(root)) {
    const pid = new RegExp(`^${SCRATCH}(\\d+)-`).exec(name)?.[1]
    if (pid == null || pidAlive(Number(pid))) continue
    const path = join(root, name)
    // Another command may have swept it since the listing:
    const stats = lstatSync(path, { throwIfNoEntry: false })
    if (stats?.uid !== process.getuid?.()) continue
    rmSync(path, { recursive: true, force: true })
  }
}

type SignalTarget = Pick<NodeJS.Process, 'kill' | 'off' | 'on' | 'pid'>

/**
 * Has `clear` run when a signal ends the process, which then ends as it would
 * have. Answers what takes that back.
 */
function clearOnSignal(proc: SignalTarget, clear: () => void): () => void {
  const off = (): void => {
    for (const signal of SIGNALS) proc.off(signal, onSignal)
  }
  const onSignal = (signal: NodeJS.Signals): void => {
    try {
      clear()
    } finally {
      // Only now: a second signal, such as the SIGTERM `lanes run` sends
      // after a Ctrl-C, would otherwise end the process halfway through.
      off()
      proc.kill(proc.pid, signal)
    }
  }
  for (const signal of SIGNALS) proc.on(signal, onSignal)
  return off
}

/**
 * A private directory for edge-core-js's files, and where a step puts what
 * it stopped waiting for (`WorldDeps.onAbandoned`).
 */
interface Scratch {
  dir: string
  abandon: (late: Promise<unknown>) => void
}

/**
 * Waits, for at most `ms` in all, for what a step stopped waiting for: a
 * sign-in that lands is logged out and a context that opens is closed, so
 * that neither writes a stash, PIN key and all, after its directory goes.
 * When that takes longer, says so, for one may write it still.
 */
async function endAbandoned(
  late: Array<Promise<unknown>>,
  ms: number,
  say: (line: string) => void
): Promise<void> {
  if (late.length === 0) return
  const ends = late.map(async promise => {
    const value: unknown = await promise
    const { logout, close } = (value ?? {}) as Record<string, unknown>
    if (typeof logout === 'function') await logout.call(value)
    else if (typeof close === 'function') await close.call(value)
  })
  try {
    await withTimeout(Promise.allSettled(ends), ms, 'What was abandoned')
  } catch {
    // Its text is our own, but say only what it means:
    say(
      `edge-core-js: a sign-in or context given up on had not ended after ${
        ms / 1000
      }s, and its directory is removed while it may still write there`
    )
  }
}

/**
 * Runs a step with a private directory for edge-core-js's files, which hold
 * each login's PIN key. It goes when the step ends, once what the step
 * abandoned has ended (for at most `walletTimeoutMs`), and on a signal, which
 * then ends the process as it would have.
 */
async function withScratch<T>(
  deps: SecretWorldDeps,
  step: (scratch: Scratch) => Promise<T>
): Promise<T> {
  const { process: proc = process, scratchRoot: root = tmpdir() } = deps
  sweepScratch(root)
  // `mkdtemp` makes it with mode 0700:
  const dir = mkdtempSync(join(root, `${SCRATCH}${proc.pid}-`))
  const clear = (): void => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
  const off = clearOnSignal(proc, clear)
  const late: Array<Promise<unknown>> = []
  try {
    return await step({ dir, abandon: promise => late.push(promise) })
  } finally {
    try {
      await endAbandoned(late, deps.walletTimeoutMs ?? 60_000, deps.say)
    } finally {
      off()
      clear()
    }
  }
}

/** The methods of `console` that print, and the one each is hidden through. */
const CONSOLE_SINKS = {
  debug: 'log',
  dir: 'log',
  error: 'error',
  info: 'log',
  log: 'log',
  table: 'log',
  trace: 'error',
  warn: 'error'
} as const

/**
 * Runs a step with every line written to `console` hidden: edge-core-js's log
 * has a place of its own, but a few of its lines and the currency plugins'
 * go to `console` directly.
 */
export async function withHiddenConsole<T>(step: () => Promise<T>): Promise<T> {
  const names = Object.keys(CONSOLE_SINKS) as Array<keyof typeof CONSOLE_SINKS>
  const { ...originals } = console
  for (const name of names) {
    const sink = originals[CONSOLE_SINKS[name]]
    console[name] = (...args: unknown[]) => {
      sink(hide(format(...args)))
    }
  }
  try {
    return await step()
  } finally {
    for (const name of names) console[name] = originals[name]
  }
}

/**
 * Runs what has edge-core-js at work, so that nothing it does shows: its
 * files are in the scratch directory, and what it prints, or throws where
 * nothing catches it, is hidden. It may do either after its context closes,
 * so this lasts until the command is done.
 */
async function quietly<T>(
  deps: SecretWorldDeps,
  step: (scratch: Scratch) => Promise<T>
): Promise<T> {
  const uninstall = new Containment({
    proc: deps.process as StrayTarget | undefined,
    say: deps.say
  }).install()
  try {
    return await withHiddenConsole(async () => await withScratch(deps, step))
  } finally {
    uninstall()
  }
}

/** What edge-core-js is given here: its disk, and nowhere to write its log. */
const quietDeps = (
  deps: SecretWorldDeps,
  scratch: Scratch
): Omit<WorldDeps, 'control'> => ({
  openContext: deps.openContext,
  log: deps.say,
  scratchDir: scratch.dir,
  walletTimeoutMs: deps.walletTimeoutMs,
  onLog: () => {},
  onWallet: rememberWallet,
  onAbandoned: scratch.abandon
})

/** Runs a step, and says which it was when something other than a need fails. */
async function inStep<T>(what: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (error: unknown) {
    const { name } = (error ?? {}) as { name?: unknown }
    const message = `${what}: ${hide(errorMessage(error))}`
    if (name === 'WorldRefusal' || statusOf(error) === 'blocked') {
      throw new Blocked(message)
    }
    throw new HarnessFault(message)
  }
}

// ---- world capture ----

/** Signs in to an account as it stands on the stack. */
async function signIn(
  context: EdgeContext,
  { role, username, password }: AccountSpec,
  timeoutMs = 60_000,
  onAbandoned?: (late: Promise<unknown>) => void
): Promise<EdgeAccount> {
  try {
    return await withTimeout(
      context.loginWithPassword(username, password),
      timeoutMs,
      `${role}'s sign-in`,
      onAbandoned
    )
  } catch (error: unknown) {
    const { name } = (error ?? {}) as { name?: unknown }
    if (name === 'OtpError') {
      throw new Blocked(
        `${role} met ${
          isIpChallenge(error) ? 'the IP challenge' : '2FA'
        } on this stack; a secret world's accounts sign in by password alone`
      )
    }
    if (name === 'PasswordError' || name === 'UsernameError') {
      throw new Blocked(
        `${role}'s username and password do not sign in on this stack`
      )
    }
    throw error
  }
}

/** Reads each EVM wallet's nonce, which a later check compares with. */
async function readNonces(
  nonces: NonceClient,
  accounts: WorldAccount[]
): Promise<void> {
  for (const { role, wallets } of accounts) {
    for (const wallet of wallets) {
      if (spendReaderOf(wallet.type)?.reader !== 'evm-nonce') continue
      const { receiveAddress, type } = wallet
      if (!isEvmAddress(receiveAddress)) {
        throw new Blocked(`${role}'s ${type} wallet has no address`)
      }
      try {
        wallet.nonce = await nonces.nonce(pluginIdOf(type), receiveAddress)
      } catch (error: unknown) {
        if (!(error instanceof NonceUnread)) throw error
        throw new Blocked(
          `${role}'s ${type} wallet: ${error.message}, and a later check would have nothing to compare with`
        )
      }
    }
  }
}

/**
 * The stack's own `harness` pair, which `stack up` made for it alone and
 * keeps in its handle; the repository holds no key that can sign in to a
 * stack's accounts. A stack from before stacks made their own has none.
 */
function stackHarnessKey(
  handle: StackHandle & { apiKeys?: StackApiKeys }
): ApiKeyPair {
  if (handle.apiKeys == null) throw new Blocked(noStackKeys(handle.name))
  return handle.apiKeys.harness
}

/** A world's files as its accounts stand on a stack: everything a blob holds. */
async function readStackWorld(
  deps: SecretWorldDeps,
  handle: StackHandle & { apiKeys?: StackApiKeys },
  world: string,
  specs: AccountSpec[],
  scratch: Scratch
): Promise<WorldFiles> {
  const { walletTimeoutMs } = deps
  const capturedAt = deps.now().toISOString()
  const accounts = await inStep(
    `world ${world}: reading the accounts`,
    async () => {
      const found = await describeAccounts(
        world,
        specs,
        async (context, want) =>
          await signIn(context, want, walletTimeoutMs, scratch.abandon),
        stackHarnessKey(handle),
        handle.hosts,
        { ...quietDeps(deps, scratch), disk: 'capture' }
      )
      found.forEach(rememberIds)
      for (const { role, wallets } of found) {
        const bare = wallets.find(wallet => wallet.receiveAddress == null)
        if (bare == null) continue
        // Every later run would print the address it has, which none knows:
        throw new Blocked(`${role}'s ${bare.type} wallet has no address`)
      }
      await readNonces(deps.nonces(), found)
      return found
    }
  )
  return await inStep(`world ${world}: reading the documents`, async () => {
    const answer: unknown = await deps.control(handle).captureWorld(
      accounts.map(({ loginId, loginIds, repos }) => ({
        loginId,
        loginIds,
        repos
      }))
    )
    const { couch } = (answer ?? {}) as { couch?: object }
    const raw = { accounts: { world, accounts }, couch }
    const found = asWorldFiles(raw, world).couch
    for (const db of WORLD_DATABASES) {
      if (found[db] == null) throw new Error(`the stack answered no ${db}`)
    }
    for (const { role, loginId } of accounts) {
      if (found['login-logins'].some(({ _id }) => _id === loginId)) continue
      throw new Error(`the stack answered no login document of ${role}'s`)
    }
    const files = worldFilesOf(world, accounts, found, capturedAt)
    files.accounts.accounts.forEach(rememberIds)
    return files
  })
}

/** The documents and the size of a world's restore, each within its limit. */
function sizesOf(
  world: string,
  files: WorldFiles
): { byDb: string; docs: number; bytes: number } {
  const rows = Object.entries(files.couch)
  const docs = rows.reduce((sum, [, list]) => sum + list.length, 0)
  if (docs > MAX_WORLD_DOCS) {
    throw new Blocked(
      `world ${world} holds ${docs} documents, over the limit of ${MAX_WORLD_DOCS}: split it by account`
    )
  }
  const bytes = Buffer.byteLength(
    JSON.stringify({ world, files: withoutCredentials(files) })
  )
  if (bytes > MAX_BODY_BYTES) {
    throw new Blocked(
      `world ${world}'s restore is ${bytes} bytes, over the control server's limit of ${MAX_BODY_BYTES}: split it by account`
    )
  }
  return {
    byDb: rows.map(([db, list]) => `${db} ${list.length}`).join(', '),
    docs,
    bytes
  }
}

/** Uploads a blob, reads it back and pins it, or leaves neither behind. */
async function storeBlob(
  deps: SecretWorldDeps,
  store: WorldStore,
  world: string,
  blob: Buffer
): Promise<{ key: string; pin: string }> {
  const { s3, space } = store
  const sha = sha256Of(blob)
  const key = blobKey(world, sha)
  const dir = worldDirOf(deps.checkout, world)
  const pin = join(dir, WORLD_PIN)
  const draft = `${pin}.${process.pid}`
  let isNewDir = false
  const wasThere = await s3.objectExists(space.key, space.bucket, key)
  // Printed first, so a process killed after the upload has named what it left:
  deps.say(`world ${world}: uploading ${key}`)
  try {
    await s3.putObject(
      space.key,
      space.bucket,
      key,
      blob,
      'application/octet-stream',
      { acl: 'private' }
    )
    const stored = await s3.getObject(space.key, space.bucket, key)
    if (stored == null || sha256Of(stored) !== sha) {
      throw new HarnessFault('the blob read back is not the one uploaded')
    }
    isNewDir = mkdirSync(dir, { recursive: true }) != null
    writeFileSync(draft, `${sha}\n`)
    renameSync(draft, pin)
  } catch (error: unknown) {
    // Nothing that fails here may hide why the capture did, or keep the blob:
    if (!wasThere) {
      await s3
        .deleteObject(space.key, space.bucket, key)
        .catch((failed: unknown) => {
          deps.say(
            `world ${world}: left behind in the testing Space: ${key} (${String(
              failed
            )})`
          )
        })
    }
    try {
      rmSync(draft, { force: true })
      if (isNewDir) rmdirSync(dir)
    } catch (failed: unknown) {
      deps.say(`world ${world}: left ${dir} behind: ${errorMessage(failed)}`)
    }
    throw error
  }
  return { key, pin }
}

/**
 * `world capture`: snapshots accounts on a running stack into one private
 * blob, and pins it in the checkout. Everything that can be refused is
 * refused before the Space or the stack is asked anything.
 */
export async function captureSecretWorld(
  deps: SecretWorldDeps,
  options: CaptureOptions
): Promise<void> {
  const { checkout, say } = deps
  const { world: source, as: world = source } = options
  if (!options.secret) {
    throw new Blocked(
      'world capture needs --secret: only a secret world is captured, and a public one is built (world build)'
    )
  }
  if (!isWorldName(source)) throw new Blocked(`${source} is no world name`)
  if (!isWorldName(world) || !isSecretWorld(world)) {
    throw new Blocked(
      `${world} is not a secret world's name, which starts with "secret"${
        options.as == null ? ': give one with --as' : ''
      }`
    )
  }
  const strays = secretWorldStrays(worldDirOf(checkout, world))
  if (strays.length > 0) {
    throw new Blocked(
      `world ${world}'s directory holds what a secret world may not: ${strays.join(
        ', '
      )}`
    )
  }
  zstdOf()
  const spec = readDeclaration(checkout, source)
  const specs = readCredentials(resolve(deps.cwd, options.accounts), spec)

  const store = await inStep(
    `world ${world}: opening the testing Space`,
    deps.store
  )
  const handle = await inStep(
    `world ${world}: finding the stack`,
    async () => await deps.readStack(options.stack)
  )
  await quietly(deps, async scratch => {
    const files = await readStackWorld(deps, handle, world, specs, scratch)
    const { capturedAt } = files.accounts
    const sizes = sizesOf(world, files)
    const { key, pin } = await inStep(
      `world ${world}: storing the blob`,
      async () => await storeBlob(deps, store, world, packWorld(files))
    )
    say(
      `world ${world}: ${sizes.docs} documents of at most ${MAX_WORLD_DOCS} (${sizes.byDb})`
    )
    say(
      `world ${world}: a restore of ${sizes.bytes} bytes of at most ${MAX_BODY_BYTES}`
    )
    say(`world ${world}: stored as ${key}`)
    say(`world ${world}: pinned in ${pin}`)
    say(
      `world ${world}: capturedAt ${String(
        capturedAt
      )} (copy it into expected.json)`
    )
  })
}

// ---- Reading one back ----

/**
 * The world a checkout pins, from the testing Space: checked against the pin
 * before anything is unpacked, and held in memory only.
 */
export async function fetchSecretWorld(
  deps: Pick<SecretWorldDeps, 'checkout' | 'store'>,
  world: string
): Promise<WorldFiles> {
  if (!isWorldName(world) || !isSecretWorld(world)) {
    throw new Blocked(`${world} is not a secret world's name`)
  }
  const sha = readWorldPin(worldDirOf(deps.checkout, world))
  if (sha == null) {
    throw new Blocked(
      `world ${world} has no ${WORLD_PIN} with a SHA-256: run world capture`
    )
  }
  const { s3, space } = await deps.store()
  const blob = await s3.getObject(space.key, space.bucket, blobKey(world, sha))
  if (blob == null) {
    throw new Blocked(`the testing Space has no blob ${sha} of world ${world}`)
  }
  if (sha256Of(blob) !== sha) {
    throw new Blocked(
      `the blob of world ${world} is not the one pinned: its SHA-256 is not ${sha}`
    )
  }
  const files = unpackWorld(blob, world)
  const { accounts } = files.accounts
  for (const account of accounts) {
    rememberCredentials(account.username, account.password)
    account.wallets.forEach(rememberWallet)
    rememberIds(account)
  }
  for (const { role, username, password, ipValidation } of accounts) {
    const problem =
      ipValidation === 'bypass'
        ? credentialProblem(username, password)
        : 'ipValidation is not bypass'
    if (problem != null) {
      throw new Blocked(`the blob of world ${world}: ${role}'s ${problem}`)
    }
  }
  return files
}

/**
 * `world verify` of a secret world: restores the pinned blob on a stack and
 * signs in to each account. Answers whether every account passed.
 */
export async function verifySecretWorld(
  deps: SecretWorldDeps,
  options: { world: string; stack: string }
): Promise<boolean> {
  const { world } = options
  const files = await inStep(
    `world ${world}: fetching its blob`,
    async () => await fetchSecretWorld(deps, world)
  )
  const handle = await inStep(
    `world ${world}: finding the stack`,
    async () => await deps.readStack(options.stack)
  )
  return await quietly(deps, async scratch => {
    const report = await inStep(
      `world ${world}: verifying it`,
      async () =>
        await verifyWorld(world, files, stackHarnessKey(handle), handle.hosts, {
          ...quietDeps(deps, scratch),
          control: deps.control(handle)
        })
    )
    for (const problem of report.problems) deps.say(`problem: ${problem}`)
    deps.say(`world ${world}: ${report.ok ? 'verified' : 'FAILED'}`)
    return report.ok
  })
}
