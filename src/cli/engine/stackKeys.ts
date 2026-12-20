/**
 * The key pairs `--stack` may sign with.
 *
 * Every stack registers the e2e fixture's `app` pair, which the app's e2e
 * build carries, and two pairs of its own that `stack up` generates and
 * keeps in the stack's handle: `harness`, which creates and deletes
 * accounts, and `cli`. Those two are known only to whoever holds the handle,
 * so the CLI reads them from `~/.edge-cli/stacks/<name>.json`: a copy of the
 * stack's handle (`npm run -s e2e -- stack handle <id>` prints where it is),
 * or any JSON whose `apiKeys` maps a name to `{ apiKey, apiSecret }`. The e2e
 * runner writes that file into each `ctx.cli` session's home, holding the
 * stack's `cli` pair only.
 *
 * Node-safe: no react-native, no core.
 */
import { asObject, asOptional, asString } from 'cleaners'
import { join } from 'path'

import STACK_FIXTURE_KEYS from '../../../e2e/fixtures/stack/apiKeys.json'
import type { StackApiKeys } from './apiCredentials'
import { cliHomeFile } from './cliHome'
import { readJsonConfig } from './readJsonConfig'

const asStackKeysFile = asObject({
  name: asOptional(asString),
  apiKeys: asOptional(
    asObject(asObject({ apiKey: asString, apiSecret: asString }))
  )
})

/** Where the CLI looks for a stack's own key pairs: `~/.edge-cli/stacks/<name>.json`. */
export function stackKeysPath(stack: string): string {
  return cliHomeFile(join('stacks', `${stack}.json`))
}

/**
 * The pairs a stack accepts that the CLI knows: the fixture's `app` pair,
 * and the stack's own from `stackKeysPath`, which win on a name both hold.
 * A missing file adds none, and `resolveApiCredentials` then says where the
 * `cli` pair belongs. A file that names another stack is refused: its keys
 * would only be rejected, by a stack that never registered them.
 */
export function loadStackKeys(stack: string): StackApiKeys {
  const path = stackKeysPath(stack)
  const file = readJsonConfig(path, asStackKeysFile, 'stack key file')
  if (file?.name != null && file.name !== stack) {
    throw new Error(
      `${path} holds the keys of stack ${file.name}, not ${stack}: copy ${stack}'s handle there`
    )
  }
  const out: StackApiKeys = { app: STACK_FIXTURE_KEYS.app }
  for (const [name, pair] of Object.entries(file?.apiKeys ?? {})) {
    out[name] = { apiKey: pair.apiKey, apiSecret: pair.apiSecret }
  }
  return out
}
