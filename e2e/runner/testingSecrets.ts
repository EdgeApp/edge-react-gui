// The testing secrets: shared service credentials (never a Mason key) kept
// in one Mason project, read with the developer's tester key on the work
// target's origin and pin, over the library's client of the master
// (masonClient.ts `openMaster`). The runner names no project:
//
//   1. the projects list answers those the tester key's scopes cover
//      (projects.read); it must be exactly one, the secrets' project;
//   2. the project's secrets list answers its variants without their
//      contents (projects.read);
//   3. each name's default variant is the one whose `configs` is empty;
//   4. each is fetched by id, all at once (secrets.read, which Mason audits
//      as viewed);
//   5. its `{ value }`, `{ text }` or base64 `{ contents }` is remembered for
//      redaction at once.
//
// Nothing is written to disk. Only the names a command needs are fetched
// (`neededSecrets`), and the tester key is resolved only when one is needed.

import { createPrivateKey } from 'node:crypto'

import type { MasonMaster, SecretVariant } from '@edge.app/mason'
import {
  asArray,
  asJSON,
  asMaybe,
  asNumber,
  asObject,
  asString,
  asUnknown,
  type Cleaner
} from 'cleaners'
import { base64 } from 'rfc4648'

import { Blocked, HarnessFault, wireStatusOf } from './errors'
import type { PushMode } from './harness'
import { type MasonTarget, TESTER_KEY } from './mason'
import { isNotJson, type Master, unsentOf } from './masonClient'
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
  pushFirebaseAdmin: 'PUSH_FIREBASE_ADMIN',
  /** Where the fund pool's service is, and its certificate's pin. */
  poolUrl: 'E2E_POOL_URL',
  /** The runner's client key of that service. */
  poolKey: 'E2E_POOL_KEY',
  /** The private bucket that a funded scenario's keys are kept in. */
  escrowSpace: 'E2E_ESCROW_SPACE'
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
 * accessKeyId, secretAccessKey, bucket and region. The escrow's bucket is
 * hidden too, since nothing public may name it.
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
  if (name === SECRETS.escrowSpace) remember(bucket)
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

const asBase64: Cleaner<Uint8Array> = raw => base64.parse(asString(raw))

/**
 * Parses E2E_POOL_URL, `{ url, pin }`: the service's `https:` origin, and the
 * pin of its certificate as `curl --pinnedpubkey` takes it. Both are
 * remembered for redaction, and the host by itself. A refusal names the field
 * at fault and never its value.
 */
export function poolUrlOf(value: string): { url: string; pin: string } {
  const refuse = (why: string): Blocked =>
    new Blocked(
      `secret ${SECRETS.poolUrl} is not the fund pool's { url, pin }: ${why}`
    )
  const raw = asMaybe(asJSON(asObject({ url: asUnknown, pin: asUnknown })))(
    value
  )
  if (raw == null) throw refuse('it is no JSON object')
  // Also one that is refused, before anything can quote it:
  remember(raw)
  const url = asMaybe(asString, '')(raw.url)
  const pin = asMaybe(asString, '')(raw.pin)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch (error) {
    throw refuse('its url is no URL')
  }
  const { origin, host, hostname } = parsed
  remember([origin, host, hostname])
  if (parsed.protocol !== 'https:' || parsed.href !== `${origin}/`)
    throw refuse('its url is not an https origin with no path')
  const [, hash = ''] = /^sha256\/\/(.+)$/.exec(pin) ?? []
  const bytes = asMaybe(asBase64)(hash)
  if (bytes?.length !== 32 || base64.stringify(bytes) !== hash)
    throw refuse('its pin is not sha256// and 32 bytes of base64')
  remember(hash)
  return { url: origin, pin }
}

/** Checks E2E_POOL_KEY, which a header has to carry. */
export function poolKeyOf(value: string): string {
  if (!/^[\x21-\x7e]+$/.test(value))
    throw new Blocked(
      `secret ${SECRETS.poolKey} is not a client key of the fund pool: it is empty, or holds a space, a line's end or another character that no key has`
    )
  remember(value)
  return value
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

/** What paying a scenario and bringing its money home takes. */
const FUNDS_SECRETS = [SECRETS.poolUrl, SECRETS.poolKey, SECRETS.escrowSpace]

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
  | 'open funds'

/**
 * The names a command fetches. `stack` is a run's stack: `up` when it brings
 * its own, `reuse` with `--stack`. `packs` is true when the composition
 * packs a module locally. A stack is a Mason machine on the work key, so
 * only `up` (its servers' IP_API, its certificate's TESTING_SPACE, and a
 * delivering stack's PUSH_FIREBASE_ADMIN) needs a testing secret; every
 * other stack command runs on the work key alone. `funds` is true for a run
 * of a scenario or a lane that declares it. `open funds` is what `openFunds`
 * (fundsAccess.ts) needs for the pool and the escrow, whoever calls it: a run, a
 * lane, `lanes run` at its end, `escrow sweep` and `escrow selftest`.
 */
export function neededSecrets(options: {
  command: SecretsCommand
  stack?: 'up' | 'reuse'
  packs?: boolean
  specSecrets?: string[]
  /** The stack's push mode; only `deliver` needs the Firebase key. */
  push?: PushMode
  funds?: boolean
}): string[] {
  const { command, stack, packs = false, specSecrets = [] } = options
  const { funds = false } = options
  const deliver = options.push === 'deliver'
  const names: string[] = []
  switch (command) {
    case 'run':
      names.push(SECRETS.testingSpace)
      if (stack === 'up') names.push(SECRETS.ipApi)
      if (stack === 'up' && deliver) names.push(SECRETS.pushFirebaseAdmin)
      if (packs) names.push(SECRETS.devSpace)
      if (funds) names.push(...FUNDS_SECRETS)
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
    case 'open funds':
      names.push(...FUNDS_SECRETS)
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

/**
 * One call with the master's key. A refusal is answered as its status, for
 * the caller to say, since either key may be refused here: `secrets check`
 * expects the work key to be. A pin or a key of no use blocks, and a call
 * that met no answer is the harness's failure.
 */
async function ask<T>(
  master: Master,
  what: string,
  make: (client: MasonMaster) => Promise<T>
): Promise<{ status: number; value?: T }> {
  const { target } = master
  try {
    return { status: 200, value: await master.call(make) }
  } catch (error) {
    const status = wireStatusOf(error)
    if (status != null && !isNotJson(error)) return { status }
    const blocked = unsentOf(error, target, master.keyName)
    if (blocked != null) throw blocked
    throw new HarnessFault(
      `${what} on ${target.origin} failed: ${(error as Error).message}`
    )
  }
}

/** A list of Mason's, its rows cleaned; `what` names it when it is malformed. */
function rowsOf<T>(list: unknown, asRow: Cleaner<T>, what: string): T[] {
  try {
    return asArray(asRow)(list)
  } catch (error) {
    throw new HarnessFault(`${what} is malformed: ${(error as Error).message}`)
  }
}

const asProjectRow = asObject({ slug: asString })

const asVariant = asObject({
  id: asNumber,
  name: asString,
  configs: asArray(asString)
})

/**
 * A variant's contents, in the one field its kind has. What does not clean is
 * left out, never quoted: a cleaner's message holds the value it refuses, and
 * this one is a secret not yet remembered for redaction.
 */
const asContents = asMaybe(
  asObject({
    value: asMaybe(asString),
    text: asMaybe(asString),
    contents: asMaybe(asString)
  })
)

/** The refusal for a tester key that sees no project, or several. */
export const oneProject = (seen: number): string =>
  `the tester key (MASON_SECRETS_KEY) must be scoped to exactly the one Mason project that holds the testing secrets; it sees ${seen}`

/**
 * The project of the testing secrets: the one project Mason shows the tester
 * key, its scopes filtering the list.
 */
export async function secretsProjectOf(master: Master): Promise<string> {
  const { target } = master
  const { status, value: list } = await ask(
    master,
    `listing the projects ${TESTER_KEY} sees`,
    async client => await client.projects.list()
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
  const slugs = rowsOf(
    list,
    asProjectRow,
    `Mason's list of the projects ${TESTER_KEY} sees`
  )
    .map(item => item.slug)
    .filter(slug => slug !== '')
  if (slugs.length !== 1) throw new Blocked(oneProject(slugs.length))
  return slugs[0]
}

export type Variant = Pick<SecretVariant, 'id' | 'name' | 'configs'>

/** Lists a project's secret variants (no contents) with the master's key. */
export async function listVariants(
  master: Master,
  project: string
): Promise<{ status: number; variants?: Variant[] }> {
  const { status, value: list } = await ask(
    master,
    `the list of the ${project} project's secrets`,
    async client => await client.secrets.list(project)
  )
  if (status !== 200) return { status }
  return {
    status,
    variants: rowsOf(
      list,
      asVariant,
      `Mason's list of the ${project} project's secrets`
    )
  }
}

/**
 * A variant's contents with the master's key: a value, a text file's text, or
 * a binary file in base64.
 */
export async function fetchVariant(
  master: Master,
  project: string,
  variant: Variant
): Promise<{ status: number; value?: string }> {
  const { status, value: secret } = await ask(
    master,
    `${variant.name} of the ${project} project's secrets`,
    async client => await client.secrets.get(project, variant.id)
  )
  if (status !== 200) return { status }
  const { value, text, contents } = asContents(secret) ?? {}
  const read =
    value ??
    text ??
    (contents == null
      ? undefined
      : Buffer.from(contents, 'base64').toString('utf8'))
  if (read == null)
    throw new HarnessFault(
      `Mason's answer for ${variant.name} of the ${project} project's secrets holds no value`
    )
  remember(read)
  return { status, value: read }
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
    /** The master, on the tester key. */
    master: Master
    /** The secrets' project, when already found. */
    project?: string
    /** A name the spec declares, for its own refusal. */
    declared?: string[]
  },
  names: string[]
): Promise<Record<string, string>> {
  const { master, declared = [] } = ctx
  if (names.length === 0) return {}
  const { target } = master
  const project = ctx.project ?? (await secretsProjectOf(master))
  const listed = await listVariants(master, project)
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
    chosen.map(async variant => await fetchVariant(master, project, variant))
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
  master: Master,
  project: string
): Promise<Array<{ name: SecretName; state: SecretState }>> {
  const listed = await listVariants(master, project)
  const listRefusal = refusal(listed.status, 'the list', master.target, project)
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
  space: (
    name: 'TESTING_SPACE' | 'DEV_SPACE' | 'E2E_ESCROW_SPACE'
  ) => Promise<Space>
  /** One secret's value. */
  value: (name: string) => Promise<string>
}

export function testingSecrets(options: {
  /** Opens the master on the tester key, at the first name needed. */
  master: () => Master
}): TestingSecrets {
  const values = new Map<string, string>()
  // The secrets' project, found on the first fetch:
  let project: string | undefined
  const get: TestingSecrets['get'] = async (names, declared = []) => {
    const missing = [...new Set(names)].filter(name => !values.has(name))
    if (missing.length > 0) {
      const master = options.master()
      project ??= await secretsProjectOf(master)
      const fetched = await fetchTestingSecrets(
        { master, project, declared },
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
