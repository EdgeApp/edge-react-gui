import { CouchError } from './couch.ts'
import {
  asObject,
  badRequest,
  type ControlDeps,
  ok,
  type Reply
} from './routes.ts'
import { type FindDocs, findOwnedDocs, type WorldAccount } from './world.ts'

/** What a capture is asked for of one account: what it owns, and no credential. */
type Owner = Pick<WorldAccount, 'loginId' | 'loginIds' | 'repos'>

const isText = (raw: unknown): raw is string =>
  typeof raw === 'string' && raw !== ''

const isTextList = (raw: unknown): raw is string[] =>
  Array.isArray(raw) && raw.every(isText)

/** The accounts of a capture's body, or what is wrong with it. */
function asOwners(raw: unknown): Owner[] | string {
  if (!Array.isArray(raw) || raw.length === 0) {
    return 'accounts must list at least one account'
  }
  const owners: Owner[] = []
  for (const row of raw as unknown[]) {
    const { loginId, loginIds, repos } = asObject(row)
    if (!isText(loginId) || !isTextList(loginIds) || !isTextList(repos)) {
      return 'each account must hold loginId, and loginIds and repos as lists of strings'
    }
    owners.push({ loginId, loginIds, repos })
  }
  return owners
}

/**
 * Answers every document the accounts own, `{ accounts: [{ loginId,
 * loginIds, repos }] }`, as `{ couch }`, for a secret world's blob. It writes
 * nothing and restarts nothing.
 *
 * CouchDB may quote what it was sent, so an error names the database and the
 * status alone, or whether there was an answer at all.
 */
export async function captureWorld(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const owners = asOwners(asObject(body).accounts)
  if (typeof owners === 'string') return badRequest(owners)

  const find: FindDocs = async (db, selector) =>
    await deps.couch.find(db, selector).catch((error: unknown) => {
      // Only a `fetch` that met no answer carries a cause:
      const { cause } = (error ?? {}) as { cause?: unknown }
      const why =
        error instanceof CouchError
          ? error.status
          : cause == null
          ? 'an answer that could not be read'
          : 'no answer'
      throw new Error(`Reading ${db} failed: ${why}`)
    })
  return ok({ couch: await findOwnedDocs(find, owners) })
}
