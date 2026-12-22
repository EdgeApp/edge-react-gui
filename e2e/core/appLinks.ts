/**
 * The links scenarios open on a phone, the only place they are spelled:
 * specs and rigs may not spell a link (the lint's `hostname` rule), so they
 * take each one from here, as the stack link comes from `stackLink.ts`. It
 * imports nothing, so a spec may import it.
 */

/**
 * The Edge login link for a lobby, `edge://edge/<lobbyId>`, which the app
 * opens on its Edge Login scene (`DeepLinkParser.ts`, `edgeLogin`). The CLI's
 * `request-edge-login` answers the same link as its `uri`.
 */
export function edgeLoginLinkOf(lobbyId: string): string {
  return `edge://edge/${encodeURIComponent(lobbyId)}`
}
