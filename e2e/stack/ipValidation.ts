import {
  bypassId,
  type ControlDeps,
  LOGIN_SETTINGS,
  type Reply,
  restartUnits
} from './routes.ts'
import { underPrefixes } from './world.ts'

/**
 * The login server's access log: one database a year (`login-accesses-2025`)
 * or quarter (`login-accesses-2026-q4`), beside the list of them,
 * `login-accesses-list`, which holds no logins and has no partitions.
 */
const ACCESS_LOG = /^login-accesses-\d/

/** Base64 of 32 bytes, spelled as the login server spells it. */
function isLoginId(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const bytes = Buffer.from(raw, 'base64')
  return bytes.length === 32 && bytes.toString('base64') === raw
}

/**
 * Chooses whether the login server challenges a login's next password login
 * from a new device, `{ loginId, mode }`.
 *
 * `bypass` puts the login on the `settings` document's `ipValidationBypass`.
 * `enforce` takes it off, and then deletes every row the access log holds for
 * it: any successful login in the last 180 days from an IP, a session's own
 * `secret` login included, would let that IP in.
 *
 * Each of the server's processes picks up a changed document in its own time,
 * so the server is restarted, as for a CAPTCHA mode, but only when the list
 * changed: a restart can fail a signed-in peer's sync, which then logs in
 * fully and adds a success. The rows go after it, so nothing an old process
 * had in flight lands later.
 */
export async function setIpValidation(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const { loginId, mode } = (body ?? {}) as Record<string, unknown>
  if (!isLoginId(loginId)) {
    return {
      status: 400,
      body: { error: 'loginId must be base64 of 32 bytes' }
    }
  }
  if (mode !== 'bypass' && mode !== 'enforce') {
    return { status: 400, body: { error: 'mode must be bypass or enforce' } }
  }

  const { couch } = deps
  const stored = await couch.get(LOGIN_SETTINGS, 'settings')
  const rows = Array.isArray(stored?.ipValidationBypass)
    ? (stored.ipValidationBypass as string[])
    : []
  const others = rows.filter(row => bypassId(row) !== loginId)
  const listed = others.length < rows.length
  let restarted: string[] = []
  if (listed !== (mode === 'bypass')) {
    await couch.put(LOGIN_SETTINGS, {
      ...(stored ?? { _id: 'settings' }),
      ipValidationBypass:
        mode === 'bypass' ? [...rows, `${loginId} # e2e fresh`] : others
    })
    restarted = await restartUnits(deps, ['login'])
  }

  const removed = mode === 'enforce' ? await forgetLogins(deps, loginId) : 0
  // Never the document, which holds the stack's service keys:
  return { status: 200, body: { mode, removed, restarted } }
}

/** Deletes a login's rows from the access log, and answers how many. */
async function forgetLogins(
  deps: ControlDeps,
  loginId: string
): Promise<number> {
  const { couch } = deps
  let removed = 0
  for (const db of await couch.databases()) {
    if (!ACCESS_LOG.test(db)) continue
    const rows = await couch.find(db, underPrefixes([loginId]), ['_id', '_rev'])
    for (const row of rows) await couch.remove(db, row._id, String(row._rev))
    removed += rows.length
    // The server reads both of these views as they last were, so they are
    // brought up to date here. It counts the login's successes through the
    // first. It reads an IP's rows through the second, and answers 500 to
    // the IP's next login when one it lists is gone:
    await couch.updateView(db, 'login-ip', 'ip', loginId)
    await couch.updateView(db, 'global-ip', 'ip')
  }
  return removed
}
