import {
  asObject,
  badRequest,
  bypassId,
  type ControlDeps,
  editBypass,
  ok,
  type Reply,
  restartUnits,
  unitReady
} from './routes.ts'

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
 * changed or the server is not answering, as after an earlier call's restart
 * that failed: a restart can fail a signed-in peer's sync, which then logs in
 * fully and adds a success. The rows go after it, so nothing an old process
 * had in flight lands later.
 */
export async function setIpValidation(
  deps: ControlDeps,
  body: unknown
): Promise<Reply> {
  const { loginId, mode } = asObject(body)
  if (!isLoginId(loginId)) {
    return badRequest('loginId must be base64 of 32 bytes')
  }
  if (mode !== 'bypass' && mode !== 'enforce') {
    return badRequest('mode must be bypass or enforce')
  }

  const isChanged = await editBypass(deps.couch, rows => {
    const others = rows.filter(row => bypassId(row) !== loginId)
    if (mode === 'enforce') return others
    return others.length < rows.length
      ? rows
      : [...rows, `${loginId} # e2e fresh`]
  })
  const restarted =
    isChanged || !(await isLoginReady(deps))
      ? await restartUnits(deps, ['login'])
      : []

  const removed = mode === 'enforce' ? await forgetLogins(deps, loginId) : 0
  // Never the document, which holds the stack's service keys:
  return ok({ mode, removed, restarted })
}

async function isLoginReady(deps: ControlDeps): Promise<boolean> {
  const login = deps.config.units.find(({ name }) => name === 'login')
  return login == null || (await unitReady(deps, login)).ready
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
    removed += await couch.removePartition(db, loginId)
    // The server reads both of these views as they last were, so they are
    // brought up to date here. It counts the login's successes through the
    // first. It reads an IP's rows through the second, and answers 500 to
    // the IP's next login when one it lists is gone:
    await couch.updateView(db, 'login-ip', 'ip', loginId)
    await couch.updateView(db, 'global-ip', 'ip')
  }
  return removed
}
