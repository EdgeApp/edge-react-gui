/**
 * The key pairs `--stack` may sign with.
 *
 * Every stack registers the e2e fixture's `app` pair, which the app's e2e
 * build carries, and two pairs of its own that `stack up` generates and
 * keeps in the stack's handle: `harness`, which creates and deletes
 * accounts, and `cli`. Those two are known only to whoever holds the handle,
 * so the CLI reads them from `~/.edge-cli/stacks/<name>.json`: a copy of the
 * stack's handle (`npm run -s e2e -- stack handle <id>` prints where it is),
 * or any JSON whose `apiKeys` maps names to `{ apiKey, apiSecret }` pairs,
 * `cli` among them. The file belongs to one stack, not to its pool name, which
 * the next stack reuses with pairs of its own: it is copied again after each
 * `stack up`. The e2e runner writes that file into each `ctx.cli` session's
 * home, holding the stack's `cli` pair only.
 *
 * Node-safe: no react-native, no core.
 */
import { asDate, asObject, asOptional, asString, type Cleaner } from 'cleaners'
import { join } from 'path'

import STACK_FIXTURE_KEYS from '../../../e2e/fixtures/stack/apiKeys.json'
import { type ApiKeyPair, isApiKeyPair } from '../../util/apiKeyPair'
import { cliHomeFile } from './cliHome'
import { readJsonConfig } from './readJsonConfig'

const asPairStrings = asObject({ apiKey: asString, apiSecret: asString })

/** A key pair, by the rule the harness and the runner check one with. */
const asStackKeyPair: Cleaner<ApiKeyPair> = raw => {
  const pair = asPairStrings(raw)
  if (!isApiKeyPair(pair)) {
    throw new TypeError(
      'Expected an apiKey with no spaces, and an apiSecret in lowercase hexadecimal, 1 to 32 bytes'
    )
  }
  return pair
}

const asStackApiKeys = asObject(asStackKeyPair)

/**
 * The key pairs an end-to-end test stack registers that the CLI knows, by
 * name: the e2e fixture's `app` pair, and the stack's own `cli` pair (and any
 * other) from its key file. The only ones a stack's servers accept.
 */
export type StackApiKeys = ReturnType<typeof asStackApiKeys>

const asStackKeysFile = asObject({
  name: asOptional(asString),
  expiresAt: asOptional(asDate),
  apiKeys: asOptional(asStackApiKeys, {})
})

/** Where the CLI looks for a stack's own key pairs: `~/.edge-cli/stacks/<name>.json`. */
export function stackKeysPath(stack: string): string {
  return cliHomeFile(join('stacks', `${stack}.json`))
}

/**
 * The pairs a stack accepts that the CLI knows: the stack's own from
 * `stackKeysPath`, and the fixture's `app` pair, whatever the file says.
 * A missing file adds none, and `resolveApiCredentials` then says where the
 * `cli` pair belongs. A file that names another stack, or whose stack has
 * expired (its pool name may be another stack's by now), is refused: the stack
 * would only reject its keys, with nothing pointing at the file. A file with
 * no `cli` pair is refused too, since the error for a missing pair asks for
 * the very file that is there. A file from a stack taken down early, on a name
 * in use again, still passes; the engine's log names the file.
 */
export function loadStackKeys(stack: string, now = new Date()): StackApiKeys {
  const path = stackKeysPath(stack)
  const app = STACK_FIXTURE_KEYS.app
  const file = readJsonConfig(path, asStackKeysFile, 'stack key file')
  if (file == null) return { app }
  // A running engine keeps the pair it started with, so the copy alone does
  // not reach it:
  const copy = `copy ${stack}'s own handle there (npm run -s e2e -- stack handle <id> prints its path) and run engine-stop with the same --stack and -d`
  if (file.name != null && file.name !== stack) {
    throw new Error(
      `${path} holds the keys of stack ${file.name}, not ${stack}: ${copy}`
    )
  }
  if (file.expiresAt != null && file.expiresAt <= now) {
    throw new Error(
      `${path} is from a stack that ended at ${file.expiresAt.toISOString()}, and each stack has keys of its own: ${copy}`
    )
  }
  if (file.apiKeys.cli == null) {
    throw new Error(
      `${path} holds no cli key pair under "apiKeys": ${copy}, or remove the file. A stack brought up before stacks made their own keys has none; bring up a new one`
    )
  }
  return { ...file.apiKeys, app }
}
