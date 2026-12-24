/**
 * An API key pair, as a test stack's handle holds it. One type and one check,
 * for the CLI's `--stack` and for the end-to-end harness and runner under
 * `e2e/`, which import it from here: the CLI's bundle compiles only `src/`.
 *
 * Node-safe: no imports.
 */
export interface ApiKeyPair {
  apiKey: string
  /** Lowercase hex, 1 to 32 bytes. */
  apiSecret: string
}

/** Whether a value read from a handle or a fixture is a usable key pair. */
export function isApiKeyPair(raw: unknown): raw is ApiKeyPair {
  const pair = (raw ?? {}) as Partial<Record<keyof ApiKeyPair, unknown>>
  return (
    typeof pair.apiKey === 'string' &&
    /^\S+$/.test(pair.apiKey) &&
    typeof pair.apiSecret === 'string' &&
    /^(?:[0-9a-f]{2}){1,32}$/.test(pair.apiSecret)
  )
}
