import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import baseX from 'base-x'
import type { EdgeAccount, EdgeContext, EdgeCurrencyWallet } from 'edge-core-js'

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

/** What `world.ts` declares: the accounts, and the wallets each one holds. */
export interface WorldSpec {
  accounts: Array<{
    role: string
    username: string
    password: string
    /** Left out, the account has no PIN. */
    pin?: string
    ipValidation: 'bypass' | 'enforce'
    wallets: Array<{ type: string; name: string }>
  }>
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
}

export type OpenContext = (opts: OpenContextOptions) => Promise<EdgeContext>

export interface WorldDeps {
  control: ControlClient
  openContext: OpenContext
  log: (line: string) => void
  /** Scratch space for edge-core-js's disk. */
  scratchDir: string
  /** How long a wallet may take to appear or to give an address. */
  walletTimeoutMs?: number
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

/** `wallet:bitcoin` → `bitcoin`, once each. */
export function pluginIdsFor(
  accounts: Array<{ wallets: Array<{ type: string }> }>
): string[] {
  const ids = accounts.flatMap(account =>
    account.wallets.map(wallet => wallet.type.replace(/^wallet:/, ''))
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

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  what: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${what} took longer than ${ms / 1000}s`))
    }, ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function readAddress(wallet: EdgeCurrencyWallet): Promise<string> {
  const addresses = await wallet.getAddresses({ tokenId: null })
  if (addresses.length === 0) throw new Error('no address')
  return addresses[0].publicAddress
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
  const context = await deps.openContext({
    hosts,
    key,
    pluginIds: pluginIdsFor(spec.accounts),
    path: join(deps.scratchDir, `build-${world}`),
    log
  })
  const accounts: WorldAccount[] = []
  try {
    for (const want of spec.accounts) {
      log(`world ${world}: creating ${want.role}`)
      if (!(await context.usernameAvailable(want.username))) {
        throw new Error(
          `world ${world}: ${want.username} already exists on this stack; build on a fresh stack`
        )
      }
      const pin = want.pin == null ? {} : { pin: want.pin }
      const account = await context.createAccount({
        username: want.username,
        password: want.password,
        ...pin
      })
      const wallets: WorldWallet[] = []
      for (const { type, name } of want.wallets) {
        const wallet = await withTimeout(
          account.createCurrencyWallet(type, {
            name,
            fiatCurrencyCode: 'iso:USD'
          }),
          walletTimeoutMs,
          `Creating ${type}`
        )
        const row: WorldWallet = { name, type, id: wallet.id }
        try {
          row.receiveAddress = await withTimeout(
            readAddress(wallet),
            walletTimeoutMs,
            `The ${type} address`
          )
        } catch (error: unknown) {
          log(
            `world ${world}: ${name} has no receive address: ${String(error)}`
          )
        }
        wallets.push(row)
        // Its files reach the sync server now, not on some later timer:
        await withTimeout(wallet.sync(), walletTimeoutMs, `Syncing ${name}`)
      }
      await withTimeout(account.sync(), walletTimeoutMs, 'Syncing the account')
      const loginId = loginIdToBase64(account.rootLoginId)
      accounts.push({
        role: want.role,
        username: want.username,
        password: want.password,
        ...pin,
        ipValidation: want.ipValidation,
        loginId,
        loginIds: [loginId],
        repos: await repoIdsOf(account),
        wallets
      })
      await account.logout()
    }
  } finally {
    await context.close()
  }

  log(`world ${world}: reading back what ${accounts.length} accounts own`)
  const couch = await findOwnedDocs(
    async (db, selector) => await control.find(db, selector),
    accounts
  )
  // Each account's login ids: its root and every login below it.
  for (const account of accounts) {
    account.loginIds = descendantLogins(couch['login-logins'], account.loginId)
  }
  return { accounts: { world, accounts }, couch }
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
 */
export async function verifyWorld(
  world: string,
  files: WorldFiles,
  key: ApiKeyPair,
  hosts: StackHandle['hosts'],
  deps: WorldDeps
): Promise<VerifyReport> {
  const { control, log, walletTimeoutMs = 60000 } = deps
  const problems: string[] = []
  await control.restoreWorld(world, files)
  log(`world ${world}: restored`)

  const context = await deps.openContext({
    hosts,
    key,
    pluginIds: pluginIdsFor(files.accounts.accounts),
    path: join(deps.scratchDir, `verify-${world}`),
    log
  })
  try {
    for (const want of files.accounts.accounts) {
      const where = `${world}/${want.role}`
      let account: EdgeAccount
      try {
        account = await context.loginWithPassword(want.username, want.password)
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
      await account.logout()
      if (want.pin != null) {
        try {
          const again = await context.loginWithPIN(want.username, want.pin)
          await again.logout()
        } catch (error: unknown) {
          problems.push(`${where}: PIN login failed: ${String(error)}`)
        }
      }
      log(`world ${world}: checked ${want.role}`)
    }
  } finally {
    await context.close()
  }
  return { world, ok: problems.length === 0, problems }
}
