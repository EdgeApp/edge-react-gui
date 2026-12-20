/**
 * Which key and which signer every request is made with.
 *
 * Which signer is chosen decides which `appKeys` layer the info server
 * serves, so a regression here surfaces as a plugin starting with no keys —
 * the failure this engine is hardest to trace back. Pure, so the
 * combinations are a table, and out of `makeCoreContext`, where it would sit
 * after an `if (opts.fake === true) return` that jest never passes (both
 * offline suites are `--fake`).
 *
 * Node-safe: no react-native, no core, no I/O.
 */
import { base16 } from 'rfc4648'

interface ApiCredentialsInput {
  /** `-k`, or `EDGE_CLI_API_KEY` by way of it. An override. */
  apiKey?: string
  /** `apiKey` from the config file. Where the key came from, not an override. */
  configApiKey?: string
}

/**
 * The key pairs an end-to-end test stack registers that the CLI knows, by
 * name (`stackKeys.ts`): the e2e fixture's `app` pair, and the stack's own
 * `cli` pair (and any other) from its key file. The only ones a stack's
 * servers accept.
 */
export type StackApiKeys = Record<string, { apiKey: string; apiSecret: string }>

interface ApiCredentialsEnv {
  /** Whether the N-API HMAC signer addon is present. */
  hasSigner: boolean
  /** `EDGE_CLI_FORCE_KEYS_JSON=1`. */
  forceKeysJson: boolean
}

interface ApiCredentials {
  effectiveApiKey: string
  /**
   * The secret paired with `effectiveApiKey`, parsed: `keys.json`'s, or under
   * `--stack` the stack key pair's; undefined when it does not apply.
   */
  apiSecret?: Uint8Array
  useNativeSigner: boolean
  /**
   * That the native signer is ruled out whatever the addon: `-k`, a key
   * that does not own `keys.json`'s secret, `EDGE_CLI_FORCE_KEYS_JSON=1`,
   * or `--stack`. False when the signer is skipped only because its addon
   * could not be loaded.
   *
   * The engine logs the reasons apart: `--stack` (which it tests first, by
   * its plan's stack keys), "I asked for keys.json", and "the addon could
   * not be loaded". An operator who has built the addon and is still being
   * served the floor `appKeys` layer has to be able to tell the last two
   * apart.
   */
  forceKeysJson: boolean
}

export class ApiCredentialsError extends Error {}

export function resolveApiCredentials(
  opts: ApiCredentialsInput,
  keys: { edgeApiKey: string; edgeApiSecret?: string },
  env: ApiCredentialsEnv,
  /** Under `--stack`: the stack's own key pairs, the only ones it may use. */
  stackKeys?: StackApiKeys,
  /** Under `--stack`: the file the stack's own pairs come from, for messages. */
  stackKeysFile = 'the stack key file'
): ApiCredentials {
  // Order: an explicit `-k`, then the config file, then keys.json. Only the
  // first is an override.
  const effectiveApiKey = opts.apiKey ?? opts.configApiKey ?? keys.edgeApiKey
  if (stackKeys != null)
    return stackCredentials(opts, effectiveApiKey, stackKeys, stackKeysFile)
  // The secret in `keys.json` and the secret the native addon was built
  // with both belong to `keys.edgeApiKey`, so neither is usable once the
  // effective key is a different one: signing key B with A's secret fails
  // the `infoRollup` fetch, and `makeCoreContext` swallows that into a
  // single warn line, so every plugin quietly boots on the floor `appKeys`
  // layer. The test is which key is in use, not how it got there: a
  // config-file `apiKey` that differs from `keys.json` is the same
  // mismatched pair as an explicit `-k`. A config key that *equals* it keeps
  // both, because then the pair is intact, and treating any config key as an
  // override would turn off HMAC signing for anyone who wrote their own key
  // into `edge-cli.conf`.
  const keyOwnsKeysJsonSecret = effectiveApiKey === keys.edgeApiKey
  const apiSecretHex = keyOwnsKeysJsonSecret
    ? keys.edgeApiSecret ?? undefined
    : undefined
  // Explicit -k / EDGE_CLI_FORCE_KEYS_JSON skips the N-API signer so
  // operators can point a native-built engine at alternate keys for
  // tester/debug. A key the addon's secret does not belong to skips it for
  // the same reason, and with no `keys.json` secret to fall back to the
  // engine then runs unsigned rather than wrongly signed.
  const forceKeysJson =
    opts.apiKey != null || !keyOwnsKeysJsonSecret || env.forceKeysJson
  const useNativeSigner = !forceKeysJson && env.hasSigner

  return {
    effectiveApiKey,
    apiSecret: parseSecret(apiSecretHex),
    useNativeSigner,
    forceKeysJson
  }
}

/**
 * Under `--stack`, every request is signed with one of the stack's own test
 * pairs (`stackKeys.ts`), never with the operator's. The HMAC signed text
 * names no host, so a request signed with a production pair or the native
 * addon's built-in secret and sent to a stack (whose traffic its operator can read) could be replayed
 * against production. The key that would be used without `--stack` (`-k`,
 * else the config file's, else `keys.json`'s) is kept when it is one of the
 * stack's, with the stack's own secret for it; otherwise the stack's `cli`
 * pair is used. An explicit `-k` that is not a stack
 * key is refused rather than replaced, since the operator asked for it.
 */
function stackCredentials(
  opts: ApiCredentialsInput,
  /** The key that would be used without `--stack`. */
  named: string,
  stackKeys: StackApiKeys,
  stackKeysFile: string
): ApiCredentials {
  const pairs = Object.values(stackKeys)
  const pair = pairs.find(p => p.apiKey === named) ?? stackKeys.cli
  if (opts.apiKey != null && pair?.apiKey !== opts.apiKey) {
    throw new ApiCredentialsError(
      `--stack signs only with one of the stack's keys (the e2e fixture's app key, or a pair in ${stackKeysFile}), so -k must name one of them`
    )
  }
  if (pair == null) {
    throw new ApiCredentialsError(
      `--stack has no cli test key to sign with: copy the stack's handle (npm run -s e2e -- stack handle <id>) to ${stackKeysFile}`
    )
  }
  const source =
    pair === stackKeys.app ? 'e2e/fixtures/stack/apiKeys.json' : stackKeysFile
  return {
    effectiveApiKey: pair.apiKey,
    apiSecret: parseSecret(pair.apiSecret, `the stack test key in ${source}`),
    useNativeSigner: false,
    forceKeysJson: true
  }
}

function parseSecret(
  apiSecretHex: string | undefined,
  /** Where the secret came from, for the message when it is not hex. */
  source = 'edgeApiSecret in keys.json'
): Uint8Array | undefined {
  let apiSecret: Uint8Array | undefined
  if (apiSecretHex != null) {
    // Named, because `base16.parse` throws its own `Error: Invalid base16
    // character` with no mention of the file or the field: a hand-edited
    // `keys.json` with a typo in the secret would fail the engine's start
    // with a message that reads like a bug in the CLI.
    try {
      apiSecret = base16.parse(apiSecretHex.replace(/^0x/i, '').toUpperCase())
    } catch {
      throw new ApiCredentialsError(`${source} is not hexadecimal`)
    }
  }
  return apiSecret
}
