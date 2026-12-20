import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import baseX from 'base-x'
import { asJSON, asObject, asString, type Cleaner } from 'cleaners'
import type {
  EdgeAccount,
  EdgeContext,
  EdgeCurrencyWallet,
  EdgeOnLog,
  EdgeWalletInfoFull
} from 'edge-core-js'

import {
  findOwnedDocs,
  stringifyJsonl,
  type WorldAccount,
  type WorldFiles,
  type WorldWallet
} from '../stack/world'
import type { ControlClient, StackHandle } from './control'

const base58 = baseX(
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
)

interface DeclaredAccount {
  role: string
  ipValidation: 'bypass' | 'enforce'
  wallets: Array<{ type: string; name: string }>
}

/** An account with what signs in to it. */
export interface AccountSpec extends DeclaredAccount {
  username: string
  password: string
  /** Left out, the account has no PIN. */
  pin?: string
}

/** What `world.ts` declares: the accounts, and the wallets each one holds. */
export interface WorldSpec {
  accounts: AccountSpec[]
}

/**
 * What a secret world's `world.ts` declares. It names no credential: those
 * are in the world's blob. Its accounts are all `bypass`, since the check
 * after a lane signs in to them from a new device.
 */
export interface SecretWorldSpec {
  accounts: Array<DeclaredAccount & { ipValidation: 'bypass' }>
}

/**
 * Whether a world is kept outside the repository: only its declaration and
 * the hash of its blob are committed.
 */
export const isSecretWorld = (world: string): boolean =>
  world.startsWith('secret')

/** The file that pins a secret world's blob by its SHA-256. */
export const WORLD_PIN = 'pin.sha256'

const SECRET_WORLD_FILES = ['world.ts', 'expected.json', WORLD_PIN]

/**
 * What a secret world's directory holds that the repository may not: any
 * file or directory but its declaration, expectations and pin. `.DS_Store`
 * is Finder's, and git ignores it.
 */
export function secretWorldStrays(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter(
      entry =>
        entry.name !== '.DS_Store' &&
        !(entry.isFile() && SECRET_WORLD_FILES.includes(entry.name))
    )
    .map(entry => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .sort()
}

/** The SHA-256 a secret world's directory pins, or nothing when it pins none. */
export function readWorldPin(dir: string): string | undefined {
  const path = join(dir, WORLD_PIN)
  if (!existsSync(path) || !statSync(path).isFile()) return
  return /^([0-9a-f]{64})\n?$/.exec(readFileSync(path, 'utf8'))?.[1]
}

/** An ISO UTC time, as `Date.toISOString` writes it, its fraction optional. */
export const isUtcTime = (raw: unknown): raw is string =>
  typeof raw === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(raw) &&
  !Number.isNaN(Date.parse(raw))

/** `isUtcTime` as a cleaner. */
const asUtcTime: Cleaner<string> = raw => {
  const text = asString(raw)
  if (!isUtcTime(text)) throw new TypeError('Expected an ISO UTC time')
  return text
}

const asExpected = asJSON(asObject({ capturedAt: asUtcTime }))

/** When a world's `expected.json` says it was captured, or what is wrong with the file. */
export function readCapturedAt(
  dir: string
): { capturedAt: string } | { problem: string } {
  const path = join(dir, 'expected.json')
  if (!existsSync(path)) return { problem: 'has no expected.json' }
  try {
    return { capturedAt: asExpected(readFileSync(path, 'utf8')).capturedAt }
  } catch (error) {
    // The parser alone throws a SyntaxError:
    return error instanceof SyntaxError
      ? { problem: 'has an expected.json that is not JSON' }
      : { problem: 'has an expected.json without capturedAt, an ISO UTC time' }
  }
}
/**
 * What a secret world may not have in one account of its `world.ts`. The
 * credentials of a public world, captured under a secret name, are allowed.
 */
export function secretAccountProblems(
  raw: unknown,
  isPublic: boolean = false
): string[] {
  const row = (raw ?? {}) as Record<string, unknown>
  const { ipValidation, role, wallets } = row
  const problems: string[] = []
  if (typeof role !== 'string' || role === '') problems.push('needs a role')
  if (
    !Array.isArray(wallets) ||
    wallets.some(
      wallet =>
        typeof wallet?.type !== 'string' || typeof wallet?.name !== 'string'
    )
  ) {
    problems.push('needs wallets, each with a type and a name')
  }
  if (!isPublic) {
    for (const field of ['username', 'password', 'pin']) {
      if (row[field] === undefined) continue
      problems.push(`is secret, so it may not give a ${field}`)
    }
  }
  if (ipValidation !== 'bypass') {
    // The check after a lane signs in to it from a new device:
    problems.push("needs ipValidation: 'bypass'")
  }
  return problems
}

/** An account that cannot be captured or built as it is: its author must change it. */
export class WorldRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorldRefusal'
  }
}

/** An API key pair, as a stack's handle holds it. */
export interface ApiKeyPair {
  apiKey: string
  /** Lowercase hex, 1 to 32 bytes. */
  apiSecret: string
}

export interface OpenContextOptions {
  hosts: StackHandle['hosts']
  key: ApiKeyPair
  /** The currency plugins the world's wallets need. */
  pluginIds: string[]
  /** edge-core-js's disk in Node: a fresh directory per build or verify. */
  path: string
  log?: (line: string) => void
  /** Takes edge-core-js's own log, which otherwise goes to `console.info`. */
  onLog?: EdgeOnLog
}

export type OpenContext = (opts: OpenContextOptions) => Promise<EdgeContext>

export interface WorldDeps {
  control: ControlClient
  openContext: OpenContext
  log: (line: string) => void
  /** Scratch space for edge-core-js's disk. */
  scratchDir: string
  /** How long core may take to open, to sign in, or to load a wallet or its address. */
  walletTimeoutMs?: number
  /** Takes edge-core-js's own log, which otherwise goes to `console.info`. */
  onLog?: EdgeOnLog
  /** Told of each wallet as soon as it is read, so its address can be hidden. */
  onWallet?: (wallet: WorldWallet) => void
  /**
   * Told of a context's open or a sign-in that took too long, which goes on
   * writing under `scratchDir` when it lands: the caller waits for it, and
   * ends what it answers, before that directory goes.
   */
  onAbandoned?: (late: Promise<unknown>) => void
}

const API_SECRET = /^(?:[0-9a-f]{2}){1,32}$/

/**
 * The `harness` pair of a stack's handle file, the record `stack up` and
 * `stack handle` write to `~/.cache/edge-e2e/stacks/<id>.json`, checking its
 * shape. Each stack makes the pair for itself and registers it on its own
 * login server; the repository holds no key that can create accounts. A
 * handle from before stacks made their own pairs, or the harness's
 * four-field handle, has none.
 */
export function readStackHarnessKey(path: string): ApiKeyPair {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as {
    apiKeys?: { harness?: Partial<ApiKeyPair> }
  }
  const pair = raw?.apiKeys?.harness
  if (pair == null) {
    throw new TypeError(
      `${path} holds no harness key: pass the stack's own handle (stack up and stack handle write it to ~/.cache/edge-e2e/stacks/<id>.json). A stack brought up before stacks made their own keys has none; bring up a new one`
    )
  }
  if (typeof pair.apiKey !== 'string' || !/^\S+$/.test(pair.apiKey)) {
    throw new TypeError(`${path}: apiKeys.harness.apiKey is missing`)
  }
  if (typeof pair.apiSecret !== 'string' || !API_SECRET.test(pair.apiSecret)) {
    throw new TypeError(
      `${path}: apiKeys.harness.apiSecret must be lowercase hex`
    )
  }
  return { apiKey: pair.apiKey, apiSecret: pair.apiSecret }
}

/** `wallet:bitcoin` → `bitcoin`. */
export const pluginIdOf = (walletType: string): string =>
  walletType.replace(/^wallet:/, '')

/** The plugin ids of the accounts' wallets, once each. */
export function pluginIdsFor(
  accounts: Array<{ wallets: Array<{ type: string }> }>
): string[] {
  const ids = accounts.flatMap(account =>
    account.wallets.map(({ type }) => pluginIdOf(type))
  )
  return [...new Set(ids)].sort()
}

/** edge-core-js shows login ids in base58; the login server stores base64. */
export function loginIdToBase64(rootLoginId: string): string {
  return Buffer.from(base58.decode(rootLoginId)).toString('base64')
}

/**
 * The sync server's id for a repository, as edge-sync-client's
 * `syncKeyToRepoId` makes it: base58 of the syncKey's double SHA-256.
 */
export function repoIdOf(syncKey: Uint8Array): string {
  const once = createHash('sha256').update(syncKey).digest()
  return base58.encode(createHash('sha256').update(once).digest())
}

/**
 * Every sync repository the account can reach: its own and each wallet's.
 * `allKeys` hides keys, so each syncKey comes from `getRawPrivateKey`.
 */
export async function repoIdsOf(account: EdgeAccount): Promise<string[]> {
  const repos = new Set<string>()
  for (const info of account.allKeys) {
    const keys = await account
      .getRawPrivateKey(info.id)
      .catch((error: unknown) => {
        throw new Error(
          `Reading the keys of ${info.type} ${info.id}: ${String(error)}`
        )
      })
    const syncKey = keys.syncKey
    if (typeof syncKey !== 'string' || syncKey === '') continue
    repos.add(repoIdOf(Buffer.from(syncKey, 'base64')))
  }
  return [...repos].sort()
}

/** What `withTimeout` throws: its text is ours alone. */
class TimedOut extends Error {}

/**
 * `promise`, or an error that names it once `ms` have passed. Then
 * `onAbandoned`, when given, is told of the promise, which goes on.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  what: string,
  onAbandoned?: (late: Promise<T>) => void
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((resolve, reject) => {
    timer = setTimeout(() => {
      onAbandoned?.(promise)
      reject(new TimedOut(`${what} took longer than ${ms / 1000}s`))
    }, ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Awaits a step that ends something (a logout, a context's close) for at
 * most `ms`, saying so through `log` when it takes longer, so that what
 * follows (the context's close, the scratch directory's removal) still runs.
 * Any other failure is thrown, as before.
 */
async function endWithin(
  promise: Promise<unknown>,
  ms: number,
  what: string,
  log: (line: string) => void
): Promise<void> {
  try {
    await withTimeout(promise, ms, what)
  } catch (error: unknown) {
    if (!(error instanceof TimedOut)) throw error
    log(error.message)
  }
}

/**
 * An error's kind and never its text, which a currency plugin may fill with
 * an address not yet remembered to hide: our own time limit's message, or
 * the error's name, with its `code` or its cause's when that is a code alone
 * (`Error (ENOTFOUND)`), which tells a server that cannot be reached from a
 * plugin's own fault.
 */
function kindOf(error: unknown): string {
  if (error instanceof TimedOut) return error.message
  if (!(error instanceof Error)) return typeof error
  const { code, cause } = error as { code?: unknown; cause?: unknown }
  const codeOf = (value: unknown): string | undefined =>
    typeof value === 'string' && /^[A-Z][A-Z0-9_]+$/.test(value)
      ? value
      : undefined
  const found =
    codeOf(code) ?? codeOf((cause as { code?: unknown } | undefined)?.code)
  return found == null ? error.name : `${error.name} (${found})`
}

async function readAddress(wallet: EdgeCurrencyWallet): Promise<string> {
  const addresses = await wallet.getAddresses({ tokenId: null })
  if (addresses.length === 0) throw new Error('no address')
  return addresses[0].publicAddress
}

/**
 * The key and wallet of each one `world.ts` declares, in its order, taking
 * each once. `allKeys` is read and not `activeWalletIds`, which leaves out a
 * wallet whose plugin this context did not load: the very one the
 * declaration forgot. An error names the wallet's type, and never its name or
 * id.
 */
function matchWallets(
  account: EdgeAccount,
  declared: DeclaredAccount,
  where: string
): EdgeCurrencyWallet[] {
  const left = account.allKeys.filter(({ type }) => type.startsWith('wallet:'))
  for (const { id, type } of left) {
    // It has no name to match, so it would read as one the account lacks:
    const error = account.currencyWalletErrors[id]
    if (error == null) continue
    throw new Error(`${where}'s ${type} wallet did not load: ${kindOf(error)}`)
  }
  const stateOf = ({
    archived,
    deleted,
    hidden
  }: Partial<EdgeWalletInfoFull>): string =>
    deleted === true
      ? 'deleted'
      : archived === true
      ? 'archived'
      : hidden === true
      ? 'hidden'
      : 'active'
  for (const info of left) {
    const state = stateOf(info)
    if (state !== 'archived' && state !== 'deleted') continue
    throw new WorldRefusal(
      `${where} has ${state === 'archived' ? 'an' : 'a'} ${state} ${
        info.type
      } wallet, which the app can restore and nothing here can read: use an account without one`
    )
  }

  const wallets = declared.wallets.map(({ type, name }) => {
    const at = left.findIndex(
      info =>
        info.type === type && account.currencyWallets[info.id]?.name === name
    )
    if (at < 0) {
      throw new WorldRefusal(
        `${where} lacks a ${type} wallet that world.ts declares`
      )
    }
    const [info] = left.splice(at, 1)
    return account.currencyWallets[info.id]
  })
  if (left.length > 0) {
    throw new WorldRefusal(
      `${where} has a wallet world.ts does not declare: ${left
        .map(info => `${stateOf(info)} ${info.type}`)
        .join(', ')}`
    )
  }
  return wallets
}

/**
 * Signs in to each account through `open`, syncs it, and reads what its
 * `accounts.json` row holds: its login id, its sync repositories, and the id
 * and address of every wallet, which must be the ones it declares.
 */
export async function describeAccounts(
  world: string,
  specs: AccountSpec[],
  open: (context: EdgeContext, want: AccountSpec) => Promise<EdgeAccount>,
  key: ApiKeyPair,
  hosts: StackHandle['hosts'],
  deps: Omit<WorldDeps, 'control'> & {
    /** Names edge-core-js's disk within the scratch directory. */
    disk: string
  }
): Promise<WorldAccount[]> {
  const { log, onAbandoned, onLog, onWallet, walletTimeoutMs = 60000 } = deps
  const context = await withTimeout(
    deps.openContext({
      hosts,
      key,
      pluginIds: pluginIdsFor(specs),
      path: join(deps.scratchDir, deps.disk),
      log,
      ...(onLog == null ? {} : { onLog })
    }),
    walletTimeoutMs,
    'Opening edge-core-js',
    onAbandoned
  )
  const accounts: WorldAccount[] = []
  try {
    for (const want of specs) {
      const where = `world ${world}: ${want.role}`
      const account = await open(context, want)
      await withTimeout(account.sync(), walletTimeoutMs, 'Syncing the account')
      await withTimeout(
        account.waitForAllWallets(),
        walletTimeoutMs,
        'Loading the wallets'
      )
      for (const wallet of Object.values(account.currencyWallets)) {
        // A wallet's name is in its own repository. A new wallet's files
        // reach the sync server now, not on some later timer:
        await withTimeout(
          wallet.sync(),
          walletTimeoutMs,
          `Syncing a ${wallet.type} wallet`
        )
      }
      const wallets: WorldWallet[] = []
      const found = matchWallets(account, want, where)
      for (const [i, { name, type }] of want.wallets.entries()) {
        const row: WorldWallet = { name, type, id: found[i].id }
        try {
          row.receiveAddress = await withTimeout(
            readAddress(found[i]),
            walletTimeoutMs,
            `The ${type} address`
          )
        } catch (error: unknown) {
          log(
            `world ${world}: ${name} has no receive address: ${kindOf(error)}`
          )
        }
        onWallet?.(row)
        wallets.push(row)
      }
      const loginId = loginIdToBase64(account.rootLoginId)
      accounts.push({
        role: want.role,
        username: want.username,
        password: want.password,
        ...(want.pin == null ? {} : { pin: want.pin }),
        ipValidation: want.ipValidation,
        loginId,
        loginIds: [loginId],
        repos: await repoIdsOf(account),
        wallets
      })
      await endWithin(
        account.logout(),
        walletTimeoutMs,
        `${where}'s sign-out`,
        log
      )
    }
  } finally {
    await endWithin(
      context.close(),
      walletTimeoutMs,
      `world ${world}: closing edge-core-js`,
      log
    )
  }
  return accounts
}

/**
 * Builds a world on a running stack: creates each account and its wallets
 * through the stack's login and sync servers, then dumps every document
 * those accounts own, read back through the control server.
 */
export async function buildWorld(
  world: string,
  spec: WorldSpec,
  key: ApiKeyPair,
  hosts: StackHandle['hosts'],
  deps: WorldDeps
): Promise<WorldFiles> {
  const { control, log, walletTimeoutMs = 60000 } = deps
  const create = async (
    context: EdgeContext,
    want: AccountSpec
  ): Promise<EdgeAccount> => {
    log(`world ${world}: creating ${want.role}`)
    if (!(await context.usernameAvailable(want.username))) {
      throw new Error(
        `world ${world}: ${want.username} already exists on this stack; build on a fresh stack`
      )
    }
    const account = await context.createAccount({
      username: want.username,
      password: want.password,
      ...(want.pin == null ? {} : { pin: want.pin })
    })
    for (const { type, name } of want.wallets) {
      await withTimeout(
        account.createCurrencyWallet(type, {
          name,
          fiatCurrencyCode: 'iso:USD'
        }),
        walletTimeoutMs,
        `Creating ${type}`
      )
    }
    return account
  }
  const accounts = await describeAccounts(
    world,
    spec.accounts,
    create,
    key,
    hosts,
    { ...deps, disk: `build-${world}` }
  )

  log(`world ${world}: reading back what ${accounts.length} accounts own`)
  const couch = await findOwnedDocs(
    async (db, selector) => await control.find(db, selector),
    accounts
  )
  return worldFilesOf(world, accounts, couch)
}

/** A world's files, each account given every login id below its root. */
export function worldFilesOf(
  world: string,
  accounts: WorldAccount[],
  couch: WorldFiles['couch'],
  capturedAt?: string
): WorldFiles {
  const rows = accounts.map(account => ({
    ...account,
    loginIds: descendantLogins(couch['login-logins'] ?? [], account.loginId)
  }))
  return {
    accounts: {
      world,
      ...(capturedAt == null ? {} : { capturedAt }),
      accounts: rows
    },
    couch
  }
}

/**
 * What a stack is sent of a secret world: the documents, and of each account
 * only what a restore reads. It needs a username and password of no one's,
 * since `asWorldFiles` requires both.
 */
export function withoutCredentials(files: WorldFiles): WorldFiles {
  return {
    accounts: {
      world: files.accounts.world,
      accounts: files.accounts.accounts.map(
        ({ role, ipValidation, loginId, loginIds, repos }) => ({
          role,
          username: 'withheld',
          password: 'withheld',
          ipValidation,
          loginId,
          loginIds,
          repos,
          wallets: []
        })
      )
    },
    couch: files.couch
  }
}

/** A login id and every login whose `parentId` chain reaches it, root first. */
export function descendantLogins(
  logins: Array<{ _id: string; parentId?: unknown }>,
  rootId: string
): string[] {
  const out = [rootId]
  // `out` grows while it is walked, so each new login's children come too:
  for (const parent of out) {
    for (const doc of logins) {
      if (doc.parentId === parent && !out.includes(doc._id)) out.push(doc._id)
    }
  }
  return out
}

/** edge-core-js's `OtpError` with reason `ip`: a login from an unknown IP. */
export function isIpChallenge(error: unknown): boolean {
  const { name, reason } = (error ?? {}) as { name?: unknown; reason?: unknown }
  return name === 'OtpError' && reason === 'ip'
}

/** Writes `accounts.json` and `couch/<db>.jsonl` into a world's directory. */
export function writeWorld(dir: string, files: WorldFiles): void {
  mkdirSync(join(dir, 'couch'), { recursive: true })
  writeFileSync(
    join(dir, 'accounts.json'),
    JSON.stringify(files.accounts, null, 2) + '\n'
  )
  for (const [db, docs] of Object.entries(files.couch)) {
    writeFileSync(join(dir, 'couch', `${db}.jsonl`), stringifyJsonl(docs))
  }
}

export interface VerifyReport {
  world: string
  ok: boolean
  problems: string[]
}

/**
 * Restores a world on a stack and signs in to each account with its password,
 * then its PIN when it has one, checking its wallets against `accounts.json`.
 * A secret world's credentials are not sent to the stack.
 */
export async function verifyWorld(
  world: string,
  files: WorldFiles,
  key: ApiKeyPair,
  hosts: StackHandle['hosts'],
  deps: Omit<WorldDeps, 'control'> & {
    control: {
      restoreWorld: (world: string, files: WorldFiles) => Promise<unknown>
    }
  }
): Promise<VerifyReport> {
  const { control, log, onAbandoned, onLog, walletTimeoutMs = 60000 } = deps
  const problems: string[] = []
  await control.restoreWorld(
    world,
    isSecretWorld(world) ? withoutCredentials(files) : files
  )
  log(`world ${world}: restored`)

  const context = await withTimeout(
    deps.openContext({
      hosts,
      key,
      pluginIds: pluginIdsFor(files.accounts.accounts),
      path: join(deps.scratchDir, `verify-${world}`),
      log,
      ...(onLog == null ? {} : { onLog })
    }),
    walletTimeoutMs,
    'Opening edge-core-js',
    onAbandoned
  )
  try {
    for (const want of files.accounts.accounts) {
      const where = `${world}/${want.role}`
      let account: EdgeAccount
      try {
        account = await withTimeout(
          context.loginWithPassword(want.username, want.password),
          walletTimeoutMs,
          'The sign-in',
          onAbandoned
        )
      } catch (error: unknown) {
        // An `enforce` account meets the IP challenge from any machine it
        // has not logged in from, as a real account would: that is a pass.
        if (want.ipValidation === 'enforce' && isIpChallenge(error)) {
          log(
            `world ${world}: ${want.role} met the IP challenge, as enforce asks`
          )
          continue
        }
        problems.push(`${where}: password login failed: ${String(error)}`)
        continue
      }
      if (loginIdToBase64(account.rootLoginId) !== want.loginId) {
        problems.push(`${where}: signed in to another login id`)
      }
      for (const expected of want.wallets) {
        try {
          const wallet = await withTimeout(
            account.waitForCurrencyWallet(expected.id),
            walletTimeoutMs,
            `Loading ${expected.name}`
          )
          if (wallet.name !== expected.name) {
            problems.push(
              `${where}: wallet ${expected.id} is named ${String(wallet.name)}`
            )
          }
        } catch (error: unknown) {
          problems.push(`${where}: ${String(error)}`)
        }
      }
      await endWithin(
        account.logout(),
        walletTimeoutMs,
        `world ${world}: ${want.role}'s sign-out`,
        log
      )
      if (want.pin != null) {
        try {
          const again = await withTimeout(
            context.loginWithPIN(want.username, want.pin),
            walletTimeoutMs,
            'The sign-in',
            onAbandoned
          )
          await endWithin(
            again.logout(),
            walletTimeoutMs,
            `world ${world}: ${want.role}'s PIN sign-out`,
            log
          )
        } catch (error: unknown) {
          problems.push(`${where}: PIN login failed: ${String(error)}`)
        }
      }
      log(`world ${world}: checked ${want.role}`)
    }
  } finally {
    await endWithin(
      context.close(),
      walletTimeoutMs,
      `world ${world}: closing edge-core-js`,
      log
    )
  }
  return { world, ok: problems.length === 0, problems }
}
