/**
 * Which request paths carry a secret.
 *
 * Shared by the client, whose messages show the path of a request that
 * failed, and the engine, whose log does: a route that takes a secret as its
 * positional goes here once, and both hide it.
 */

/** What every waiting QR login's `pendingId` starts with. */
export const PENDING_LOGIN_PREFIX = 'pending_'

/**
 * True for a path segment that is a `pendingId`.
 *
 * It is also an `objectId`, so it can appear in the path of any route that
 * takes a handle. Decoded first, as the router does.
 */
export function isPendingLoginId(segment: string): boolean {
  let id = segment
  try {
    id = decodeURIComponent(segment)
  } catch {
    // A malformed escape, which the router refuses.
  }
  return id.startsWith(PENDING_LOGIN_PREFIX)
}

/**
 * Where a path's last segment is, given the path split at its slashes. A
 * slash at the end leaves empty segments after it, which do not count.
 */
export function lastSegmentIndex(parts: string[]): number {
  let last = parts.length - 1
  while (last > 0 && parts[last] === '') --last
  return last
}

/**
 * True when the last segment of a path, split the same way as for
 * `endsInSecret`, is a `lobbyId`. One is only 13 or 14 characters long, so
 * the engine's log leaves it out rather than shortening it.
 */
export function endsInLobbyId(parts: string[]): boolean {
  const last = lastSegmentIndex(parts)
  switch (parts[1]) {
    case 'admin':
      return (
        last > 2 &&
        ['fetch-lobby-request', 'send-lobby-reply'].includes(parts[2])
      )
    case 'account':
      return (
        last > 3 && ['fetch-lobby', 'approve-login-request'].includes(parts[3])
      )
    default:
      return false
  }
}

/** The same text without the lobby ids in the login server's URLs. */
export function hideLobbyUrls(text: string): string {
  return text.replace(/(\/v2\/lobby\/)[^\s/?#"\\]+/g, '$1{redacted}')
}

/**
 * True when the last segment of a path is a secret, given the path split at
 * its slashes, without its query: `['', 'admin', 'repo-get', '<syncKey>']`.
 * `lastSegmentIndex` says which one that is.
 *
 * The admin routes carry their secret in the path, not the query: five of
 * them take a `syncKey` as the positional, two a `lobbyId` and one an
 * `objectId`. A `syncKey` with its `dataKey` is full offline read of an
 * account repo.
 *
 * The *last* segment, not segment 3: `routePath` appends the positional
 * after the whole command path, and `admin-lobby-handle-delete` is
 * `/admin/lobby-handle/delete/{objectId}`, two segments of command, so
 * segment 3 is the literal word `delete`. An admin route with no
 * positional is `/admin/<command>`, which is why the length test is for a
 * fourth segment; a future two-segment command with no positional loses
 * the tail of its own name to this and keeps enough to correlate, which is
 * the safe direction for a rule about credentials.
 *
 * Two account routes take a `lobbyId` the same way, and a `pendingId` is
 * all it takes to collect the session of a QR login once it is approved.
 */
export function endsInSecret(parts: string[]): boolean {
  const last = lastSegmentIndex(parts)
  switch (parts[1]) {
    case 'admin':
      return last > 2
    case 'account':
      return endsInLobbyId(parts)
    case 'pending-edge-login':
      return last > 1 && parts[last] !== 'cancel-request'
    default:
      return false
  }
}
