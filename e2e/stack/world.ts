import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { CouchDoc } from './couch.ts'

/** The databases a world may hold rows in. Every other database is the stack's own. */
export const WORLD_DATABASES = ['login-logins', 'login-key-boxes', 'sync_store']

export interface WorldWallet {
  name: string
  type: string
  id: string
  receiveAddress?: string
  /** In a secret world's blob alone: how many transactions an EVM wallet had sent when it was captured. */
  nonce?: number
}

/**
 * One account of a world. A public world's secrets are fixture data: the
 * account exists only on stacks, which live for one run. A secret world's are
 * real, and open wallets that hold money: they stay in memory, and every line
 * and file goes through the runner's `hide` (runner/redact.ts).
 */
export interface WorldAccount {
  role: string
  username: string
  password: string
  /** Absent for an account that has none, which signs in by password alone. */
  pin?: string
  /** `bypass` writes the login id into the login server's `ipValidationBypass`. */
  ipValidation: 'bypass' | 'enforce'
  /** The root login id, base64, as the login server stores it. */
  loginId: string
  /** The root login id and every child login's, base64. */
  loginIds: string[]
  /** The sync repositories, as the sync server names them: base58(sha256(sha256(syncKey))), the account's own and each wallet's. */
  repos: string[]
  wallets: WorldWallet[]
}

export interface WorldAccounts {
  world: string
  /** In a secret world's blob alone: when it was captured, as an ISO UTC time. */
  capturedAt?: string
  accounts: WorldAccount[]
}

export interface WorldFiles {
  accounts: WorldAccounts
  /** Database name to its documents, exactly as committed. */
  couch: Record<string, CouchDoc[]>
}

/** Every document of a Mango selector, from CouchDB or through the control server. */
export type FindDocs = (db: string, selector: object) => Promise<CouchDoc[]>

const WORLD_NAME = /^[a-z0-9][a-z0-9-]*$/

export function isWorldName(name: string): boolean {
  return WORLD_NAME.test(name)
}

export function parseJsonl(text: string): CouchDoc[] {
  return text
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as CouchDoc)
}

export function stringifyJsonl(docs: CouchDoc[]): string {
  return docs.map(doc => JSON.stringify(doc) + '\n').join('')
}

/** Checks a world's files, from disk or from a restore request's body. */
export function asWorldFiles(raw: unknown, world: string): WorldFiles {
  const files = (raw ?? {}) as Partial<WorldFiles>
  if (files.accounts == null || !Array.isArray(files.accounts.accounts)) {
    throw new TypeError(`World ${world} has no accounts`)
  }
  files.accounts.accounts.forEach((account: unknown, i) => {
    const row = (account ?? {}) as Record<string, unknown>
    const where = `World ${world} accounts[${i}]`
    const fields = ['role', 'username', 'password', 'loginId']
    if (row.pin !== undefined) fields.push('pin')
    for (const field of fields) {
      if (typeof row[field] !== 'string' || row[field] === '') {
        throw new TypeError(`${where}.${field} must be a non-empty string`)
      }
    }
    if (row.ipValidation !== 'bypass' && row.ipValidation !== 'enforce') {
      throw new TypeError(`${where}.ipValidation must be bypass or enforce`)
    }
    for (const field of ['loginIds', 'repos']) {
      const list = row[field]
      if (!Array.isArray(list) || list.some(item => typeof item !== 'string')) {
        throw new TypeError(`${where}.${field} must list strings`)
      }
    }
    const wallets = row.wallets
    if (
      !Array.isArray(wallets) ||
      wallets.some(
        (wallet: unknown) =>
          wallet == null ||
          typeof wallet !== 'object' ||
          ['name', 'type', 'id'].some(
            key => typeof (wallet as Record<string, unknown>)[key] !== 'string'
          )
      )
    ) {
      throw new TypeError(`${where}.wallets must list { name, type, id }`)
    }
  })
  const couch = files.couch ?? {}
  for (const [db, docs] of Object.entries(couch)) {
    if (!WORLD_DATABASES.includes(db)) {
      throw new TypeError(`World ${world} writes ${db}, which no world may`)
    }
    if (
      !Array.isArray(docs) ||
      docs.some(
        doc => typeof doc?._id !== 'string' || typeof doc?._rev !== 'string'
      )
    ) {
      // Each needs its committed revision: `new_edits: false` refuses one
      // without, and the check must fail before anything is purged.
      throw new TypeError(
        `World ${world}: ${db} must be a list of documents, each with _id and _rev`
      )
    }
  }
  return { accounts: files.accounts, couch }
}

/** Reads `<worldsDir>/<world>/`: `accounts.json` and `couch/<db>.jsonl`. */
export function readWorld(worldsDir: string, world: string): WorldFiles {
  if (!isWorldName(world)) throw new TypeError(`Bad world name: ${world}`)
  const dir = join(worldsDir, world)
  if (!existsSync(join(dir, 'accounts.json'))) {
    throw new TypeError(`No world ${world} in ${worldsDir}`)
  }
  const accounts = JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8'))
  const couch: Record<string, CouchDoc[]> = {}
  const couchDir = join(dir, 'couch')
  const files = existsSync(couchDir) ? readdirSync(couchDir) : []
  for (const file of files.sort()) {
    if (!file.endsWith('.jsonl')) continue
    couch[file.slice(0, -'.jsonl'.length)] = parseJsonl(
      readFileSync(join(couchDir, file), 'utf8')
    )
  }
  return asWorldFiles({ accounts, couch }, world)
}

/** Ids that start `<prefix>:`, the way partitioned ids and key boxes are named. */
function underPrefixes(prefixes: string[]): object {
  return {
    $or: prefixes.map(prefix => ({
      _id: { $gt: `${prefix}:`, $lt: `${prefix}:￰` }
    }))
  }
}

/**
 * Every document the accounts own, by database:
 * - `login-logins`: their login ids, and every login whose `parentId` is one, down to the leaves;
 * - `login-key-boxes`: ids starting `<loginId>:`;
 * - `sync_store`: ids starting `<repo>:`.
 * Rolling databases (accesses, lobbies, changes, vouchers) and settings are never a world's.
 */
export async function findOwnedDocs(
  find: FindDocs,
  accounts: Array<Pick<WorldAccount, 'loginId' | 'loginIds' | 'repos'>>
): Promise<Record<string, CouchDoc[]>> {
  const logins = new Map<string, CouchDoc>()
  let frontier = [...new Set(accounts.flatMap(a => [a.loginId, ...a.loginIds]))]
  while (frontier.length > 0) {
    const found = await find('login-logins', {
      $or: [{ _id: { $in: frontier } }, { parentId: { $in: frontier } }]
    })
    frontier = []
    for (const doc of found) {
      if (logins.has(doc._id)) continue
      logins.set(doc._id, doc)
      frontier.push(doc._id)
    }
  }
  const loginIds = [...logins.keys()]
  const repos = [...new Set(accounts.flatMap(a => a.repos))]

  const byId = (a: CouchDoc, b: CouchDoc): number =>
    a._id < b._id ? -1 : a._id > b._id ? 1 : 0
  return {
    'login-logins': [...logins.values()].sort(byId),
    'login-key-boxes':
      loginIds.length === 0
        ? []
        : (await find('login-key-boxes', underPrefixes(loginIds))).sort(byId),
    sync_store:
      repos.length === 0
        ? []
        : (await find('sync_store', underPrefixes(repos))).sort(byId)
  }
}
