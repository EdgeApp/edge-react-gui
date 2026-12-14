// The testing secrets: shared service credentials (never a Mason key) kept
// in one Mason project, read with the developer's tester key on the work
// target's origin and pin. The runner names no project:
//
//   1. `GET /api/v2/projects` answers the projects the tester key's scopes
//      cover (projects.read); it must be exactly one, the secrets' project;
//   2. `GET /api/v2/projects/<project>/secrets` lists its variants without
//      their contents (projects.read);
//   3. each name's default variant is the one whose `configs` is empty;
//   4. each is fetched by id, all at once (`GET …/secrets/:id`, secrets.read,
//      which Mason audits as viewed);
//   5. its `{ value }`, `{ text }` or base64 `{ contents }` is remembered for
//      redaction at once.
//
// Nothing is written to disk. Only the names a command needs are fetched
// (`neededSecrets`), and the tester key is resolved only when one is needed.

import { createPrivateKey } from 'node:crypto'

import type { MasonTransport } from './compositions/build/mason'
import { Blocked, HarnessFault } from './errors'
import type { PushMode } from './harness'
import {
  masonJson,
  type MasonTarget,
  type SecretsKey,
  secretsKeyOf,
  TESTER_KEY
} from './mason'
import { remember } from './redact'
import type { SpaceKey } from './spaces'

/** The runner's names for the project's secrets, and Mason's. */
export const SECRETS = {
  /** The testing bucket: goldens, pack records and certificates. */
  testingSpace: 'TESTING_SPACE',
  /** The Edge dev Space local packs upload to. */
  devSpace: 'DEV_SPACE',
  /** The ip-api pro key a stack's servers use. */
  ipApi: 'IP_API',
  /**
   * The Firebase service account (FCM only) a delivering stack's push
   * server sends with, as the app key's `adminsdk`. Fetched only for a
   * `push: 'deliver'` stack.
   */
  pushFirebaseAdmin: 'PUSH_FIREBASE_ADMIN'
} as const

export type SecretName = (typeof SECRETS)[keyof typeof SECRETS]

/** Every name `secrets check` requires. */
export const REQUIRED: SecretName[] = Object.values(SECRETS)

/** A Space secret, parsed: its key, bucket, region and endpoint. */
export interface Space {
  key: SpaceKey
  bucket: string
  region: string
  endpoint: string
}

const BUCKET = /^[a-z0-9.-]+$/
const REGION = /^[a-z0-9-]+$/

/**
 * Parses a Space secret as the module Masonfiles' `spaceKey` does: JSON with
 * accessKeyId, secretAccessKey, bucket and region.
 */
export function spaceKeyOf(
  name: string,
  value: string,
  project: string
): Space {
  const refuse = (): Blocked =>
    new Blocked(
      `secret ${name} in Mason's ${project} project is not Space JSON ({ accessKeyId, secretAccessKey, bucket, region })`
    )
  let json: any
  try {
    json = JSON.parse(value)
  } catch (error) {
    throw refuse()
  }
  if (json == null || typeof json !== 'object') throw refuse()
  const { accessKeyId, secretAccessKey, bucket, region } = json
  for (const field of [accessKeyId, secretAccessKey, bucket, region])
    if (typeof field !== 'string' || field === '') throw refuse()
  remember(secretAccessKey)
  if (!BUCKET.test(bucket))
    throw new Blocked(
      `secret ${name} in Mason's ${project} project names a bucket outside ${String(
        BUCKET
      )}`
    )
  if (!REGION.test(region))
    throw new Blocked(
      `secret ${name} in Mason's ${project} project names a region outside ${String(
        REGION
      )}`
    )
  return {
    key: { accessKey: accessKeyId, secretKey: secretAccessKey },
    bucket,
    region,
    endpoint: `https://${region}.digitaloceanspaces.com`
  }
}

/**
 * The fields of a Firebase service account's key that are hidden: the key
 * and its id, which are the credential, and `client_email` and `client_id`,
 * which name the account. The rest (`type`, `project_id`, the URIs,
 * `universe_domain`) stay visible, so a Firebase error that names the
 * project or googleapis.com can still be read. `client_x509_cert_url` ends
 * in the email, URL-encoded, which is hidden there too.
 */
const FIREBASE_SECRET_FIELDS = [
  'private_key',
  'private_key_id',
  'client_email',
  'client_id'
]

/** The fields PUSH_FIREBASE_ADMIN must hold as text. */
const FIREBASE_REQUIRED_FIELDS = ['private_key', 'client_email', 'project_id']

/**
 * Parses PUSH_FIREBASE_ADMIN, a Firebase service account's JSON key, and
 * remembers for redaction the whole value and each secret field, as text,
 * as the JSON string it is written back as (the private key's newlines
 * escaped), and URL-encoded. Its `private_key` must be an RSA key in PEM,
 * which the push server's Firebase library can read: a key whose newlines
 * were escaped once more when it was pasted blocks here, before any build
 * or machine, instead of failing every send. A refusal names the field at
 * fault and never its value.
 */
export function firebaseAdminOf(value: string): object {
  const refuse = (why: string): Blocked =>
    new Blocked(
      `secret ${SECRETS.pushFirebaseAdmin} is not a Firebase service account's JSON key: ${why}`
    )
  let json: any
  try {
    json = JSON.parse(value)
  } catch (error) {
    throw refuse('it is not JSON')
  }
  if (json == null || typeof json !== 'object' || Array.isArray(json))
    throw refuse('it is not a JSON object')
  for (const name of FIREBASE_REQUIRED_FIELDS) {
    if (typeof json[name] !== 'string' || json[name] === '')
      throw refuse(`it has no ${name}`)
  }
  remember(value)
  for (const name of FIREBASE_SECRET_FIELDS) {
    const field: unknown = json[name]
    if (typeof field !== 'string') continue
    remember(field)
    remember(JSON.stringify(field).slice(1, -1))
    remember(encodeURIComponent(field))
  }
  // Only the error's code is quoted: it never carries the key.
  const privateKey: string = json.private_key
  let keyType: string | undefined
  try {
    keyType = createPrivateKey(privateKey).asymmetricKeyType
  } catch (error: unknown) {
    const code = (error as { code?: unknown }).code
    const escaped = privateKey.includes('\\n')
      ? '; its newlines are escaped as \\n'
      : ''
    throw refuse(
      `its private_key is not a PEM private key${
        typeof code === 'string' ? ` (${code})` : ''
      }${escaped}`
    )
  }
  if (keyType !== 'rsa')
    throw refuse(`its private_key is not an RSA key (${String(keyType)})`)
  return json
}

export type SecretsCommand =
  | 'run'
  | 'build'
  | 'goldens'
  | 'stack up'
  | 'stack down'
  | 'stack status'
  | 'stack reap'
  | 'stack handle'
  | 'stack ssh'
  | 'stack image'

/**
 * The names a command fetches. `stack` is a run's stack: `up` when it brings
 * its own, `reuse` with `--stack`. `packs` is true when the composition
 * packs a module locally. A stack is a Mason machine on the work key, so
 * only `up` (its servers' IP_API, its certificate's TESTING_SPACE, and a
 * delivering stack's PUSH_FIREBASE_ADMIN) needs a testing secret; every
 * other stack command runs on the work key alone.
 */
export function neededSecrets(options: {
  command: SecretsCommand
  stack?: 'up' | 'reuse'
  packs?: boolean
  specSecrets?: string[]
  /** The stack's push mode; only `deliver` needs the Firebase key. */
  push?: PushMode
}): string[] {
  const { command, stack, packs = false, specSecrets = [] } = options
  const deliver = options.push === 'deliver'
  const names: string[] = []
  switch (command) {
    case 'run':
      names.push(SECRETS.testingSpace)
      if (stack === 'up') names.push(SECRETS.ipApi)
      if (stack === 'up' && deliver) names.push(SECRETS.pushFirebaseAdmin)
      if (packs) names.push(SECRETS.devSpace)
      break
    case 'build':
      if (packs) names.push(SECRETS.testingSpace, SECRETS.devSpace)
      break
    case 'goldens':
      names.push(SECRETS.testingSpace)
      break
    case 'stack up':
      names.push(SECRETS.ipApi, SECRETS.testingSpace)
      if (deliver) names.push(SECRETS.pushFirebaseAdmin)
      break
    default:
      break
  }
  return [...new Set([...names, ...specSecrets])]
}

/** The tester key's refusal for one call. */
function refusal(
  status: number,
  what: string,
  target: MasonTarget,
  project: string
): Error | undefined {
  if (status === 401)
    return new Blocked(`Mason refused ${TESTER_KEY} (${status})`)
  if (status === 403 || status === 404)
    return new Blocked(
      `Mason answered ${status} for ${what} of the ${project} project's secrets on ${target.origin} with ${TESTER_KEY}; it needs projects.read and secrets.read on ${project}`
    )
  if (status !== 200)
    return new HarnessFault(
      `Mason answered ${status} for ${what} of the ${project} project's secrets on ${target.origin}`
    )
  return undefined
}

/** One call with a key, a network failure being the harness's. */
async function call(
  target: MasonTarget,
  key: string,
  path: string,
  what: string,
  transport?: MasonTransport
): Promise<{ status: number; json: any }> {
  try {
    return await masonJson(target, key, 'GET', path, transport)
  } catch (error) {
    // A pin mismatch is the caller's to fix:
    if ((error as Error).name === 'Blocked') throw error
    throw new HarnessFault(
      `${what} on ${target.origin} failed: ${(error as Error).message}`
    )
  }
}

export const PROJECTS_PATH = '/api/v2/projects'

/** The refusal for a tester key that sees no project, or several. */
export const oneProject = (seen: number): string =>
  `the tester key (MASON_SECRETS_KEY) must be scoped to exactly the one Mason project that holds the testing secrets; it sees ${seen}`

/**
 * The project of the testing secrets: the one project Mason shows the tester
 * key, its scopes filtering the list.
 */
export async function secretsProjectOf(
  target: MasonTarget,
  key: string,
  transport?: MasonTransport
): Promise<string> {
  const { status, json } = await call(
    target,
    key,
    PROJECTS_PATH,
    `listing the projects ${TESTER_KEY} sees`,
    transport
  )
  if (status === 401)
    throw new Blocked(`Mason refused ${TESTER_KEY} (${status})`)
  if (status === 403)
    throw new Blocked(
      `Mason answered ${status} for the projects ${TESTER_KEY} sees on ${target.origin}; it needs projects.read`
    )
  if (status !== 200)
    throw new HarnessFault(
      `Mason answered ${status} for the projects ${TESTER_KEY} sees on ${target.origin}`
    )
  const list: unknown = Array.isArray(json) ? json : json?.projects
  if (!Array.isArray(list))
    throw new HarnessFault(
      `Mason's list of the projects ${TESTER_KEY} sees is not a list`
    )
  const slugs = list
    .map((item: unknown) =>
      typeof item === 'string'
        ? item
        : (item as { slug?: unknown } | null)?.slug
    )
    .filter((slug): slug is string => typeof slug === 'string' && slug !== '')
  if (slugs.length !== 1) throw new Blocked(oneProject(slugs.length))
  return slugs[0]
}

export interface Variant {
  id: string
  name: string
  configs: unknown[]
}

/** Where a project's secrets are listed, and each is read by id under. */
export const listPathOf = (project: string): string =>
  `${PROJECTS_PATH}/${encodeURIComponent(project)}/secrets`

/** Lists a project's secret variants (no contents) with a key. */
export async function listVariants(
  target: MasonTarget,
  key: string,
  project: string,
  transport?: MasonTransport
): Promise<{ status: number; variants?: Variant[] }> {
  const { status, json } = await call(
    target,
    key,
    listPathOf(project),
    `the list of the ${project} project's secrets`,
    transport
  )
  if (status !== 200) return { status }
  const list = Array.isArray(json) ? json : json?.secrets
  if (!Array.isArray(list))
    throw new HarnessFault(
      `Mason's list of the ${project} project's secrets is not a list`
    )
  return {
    status,
    variants: list
      .filter(item => item != null && typeof item === 'object')
      .map(item => ({
        id: String(item.id),
        name: String(item.name),
        configs: Array.isArray(item.configs) ? item.configs : []
      }))
  }
}

/** A variant's contents with a key: `{ value }`, `{ text }` or base64 `{ contents }`. */
export async function fetchVariant(
  target: MasonTarget,
  key: string,
  project: string,
  variant: Variant,
  transport?: MasonTransport
): Promise<{ status: number; value?: string }> {
  const { status, json } = await call(
    target,
    key,
    `${listPathOf(project)}/${encodeURIComponent(variant.id)}`,
    `${variant.name} of the ${project} project's secrets`,
    transport
  )
  if (status !== 200) return { status }
  const value =
    typeof json?.value === 'string'
      ? json.value
      : typeof json?.text === 'string'
      ? json.text
      : typeof json?.contents === 'string'
      ? Buffer.from(json.contents, 'base64').toString('utf8')
      : undefined
  if (value == null)
    throw new HarnessFault(
      `Mason's answer for ${variant.name} of the ${project} project's secrets holds no value`
    )
  remember(value)
  return { status, value }
}

/** The default variant of each name: the one whose configs are empty. */
export const defaultVariantOf = (
  variants: Variant[],
  name: string
): Variant | undefined =>
  variants.find(
    variant => variant.name === name && variant.configs.length === 0
  )

/** Why a name has no default variant, as a refusal. */
function absent(
  variants: Variant[],
  name: string,
  asked: string,
  project: string
): Blocked {
  return variants.some(variant => variant.name === name)
    ? new Blocked(
        `secret ${asked} has no default variant in Mason's ${project} secrets (${name})`
      )
    : new Blocked(
        `secret ${asked} is not among Mason's ${project} secrets (${name})`
      )
}

/** The runner's name for a Mason name, for refusals. */
const runnerNameOf = (name: string): string =>
  Object.entries(SECRETS).find(([, mason]) => mason === name)?.[0] ?? name

/**
 * Fetches the named secrets with the tester key: the project it sees (unless
 * given), the list, then each default variant by id, all at once. Answers
 * name → value.
 */
export async function fetchTestingSecrets(
  ctx: {
    target: MasonTarget
    secretsKey: SecretsKey
    transport?: MasonTransport
    /** The secrets' project, when already found. */
    project?: string
    /** A name the spec declares, for its own refusal. */
    declared?: string[]
  },
  names: string[]
): Promise<Record<string, string>> {
  const { target, secretsKey, transport, declared = [] } = ctx
  if (names.length === 0) return {}
  const project =
    ctx.project ?? (await secretsProjectOf(target, secretsKey.key, transport))
  const listed = await listVariants(target, secretsKey.key, project, transport)
  const listRefusal = refusal(listed.status, 'the list', target, project)
  if (listRefusal != null) throw listRefusal
  const variants = listed.variants!
  const chosen = names.map(name => {
    const variant = defaultVariantOf(variants, name)
    if (variant != null) return variant
    if (declared.includes(name))
      throw new Blocked(
        `the spec declares the secret ${name}, which Mason's ${project} project does not hold`
      )
    throw absent(variants, name, runnerNameOf(name), project)
  })
  const fetched = await Promise.all(
    chosen.map(
      async variant =>
        await fetchVariant(target, secretsKey.key, project, variant, transport)
    )
  )
  const out: Record<string, string> = {}
  fetched.forEach((answer, i) => {
    const failed = refusal(answer.status, chosen[i].name, target, project)
    if (failed != null) throw failed
    out[chosen[i].name] = answer.value!
  })
  return out
}

export type SecretState = 'present' | 'missing' | 'no default variant'

/** Each required name's state in the project, listed with the tester key (names only). */
export async function checkTestingSecrets(
  target: MasonTarget,
  secretsKey: SecretsKey,
  project: string,
  transport?: MasonTransport
): Promise<Array<{ name: SecretName; state: SecretState }>> {
  const listed = await listVariants(target, secretsKey.key, project, transport)
  const listRefusal = refusal(listed.status, 'the list', target, project)
  if (listRefusal != null) throw listRefusal
  const variants = listed.variants!
  return REQUIRED.map(name => ({
    name,
    state:
      defaultVariantOf(variants, name) != null
        ? 'present'
        : variants.some(variant => variant.name === name)
        ? 'no default variant'
        : 'missing'
  }))
}

/** A command's secrets, fetched once each, the tester key resolved on first need. */
export interface TestingSecrets {
  /** Fetches the names not fetched yet; answers every name asked. */
  get: (names: string[], declared?: string[]) => Promise<Record<string, string>>
  /** A Space secret, parsed. */
  space: (name: 'TESTING_SPACE' | 'DEV_SPACE') => Promise<Space>
  /** One secret's value. */
  value: (name: string) => Promise<string>
}

export function testingSecrets(options: {
  target: () => MasonTarget
  env: NodeJS.ProcessEnv
  transport?: MasonTransport
}): TestingSecrets {
  const values = new Map<string, string>()
  // The secrets' project, found on the first fetch:
  let project: string | undefined
  const get: TestingSecrets['get'] = async (names, declared = []) => {
    const missing = [...new Set(names)].filter(name => !values.has(name))
    if (missing.length > 0) {
      const target = options.target()
      const secretsKey = secretsKeyOf(options.env)
      project ??= await secretsProjectOf(
        target,
        secretsKey.key,
        options.transport
      )
      const fetched = await fetchTestingSecrets(
        { target, secretsKey, transport: options.transport, project, declared },
        missing
      )
      for (const [name, value] of Object.entries(fetched))
        values.set(name, value)
    }
    const out: Record<string, string> = {}
    for (const name of names) out[name] = values.get(name)!
    return out
  }
  const value = async (name: string): Promise<string> =>
    (await get([name]))[name]
  return {
    get,
    value,
    space: async name => {
      const text = await value(name)
      // value() found the project:
      return spaceKeyOf(name, text, project!)
    }
  }
}
