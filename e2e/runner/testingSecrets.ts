// The testing secrets: shared service credentials (never a Mason key) kept
// in Mason's `edge-tester` project, read with the developer's tester key on
// the work target's origin and pin:
//
//   1. `GET /api/v2/projects/edge-tester/secrets` lists the variants without
//      their contents (projects.read);
//   2. each name's default variant is the one whose `configs` is empty;
//   3. each is fetched by id, all at once (`GET …/secrets/:id`, secrets.read,
//      which Mason audits as viewed);
//   4. its `{ value }`, `{ text }` or base64 `{ contents }` is remembered for
//      redaction at once.
//
// Nothing is written to disk. Only the names a command needs are fetched
// (`neededSecrets`), and the tester key is resolved only when one is needed.

import { MasonTransport } from './compositions/build/mason'
import { Blocked, HarnessFault } from './errors'
import {
  masonJson,
  MasonTarget,
  SecretsKey,
  secretsKeyOf,
  TESTER_KEY
} from './mason'
import { remember } from './redact'
import { SpaceKey } from './spaces'

export const PROJECT = 'edge-tester'

/** The runner's names for the project's secrets, and Mason's. */
export const SECRETS = {
  /** The testing bucket: goldens, pack records and certificates. */
  testingSpace: 'TESTING_SPACE',
  /** The Edge dev Space local packs upload to. */
  devSpace: 'DEV_SPACE',
  /** The ip-api pro key a stack's servers use. */
  ipApi: 'IP_API'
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
export function spaceKeyOf(name: string, value: string): Space {
  const refuse = (): Blocked =>
    new Blocked(
      `secret ${name} in Mason's ${PROJECT} project is not Space JSON ({ accessKeyId, secretAccessKey, bucket, region })`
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
      `secret ${name} in Mason's ${PROJECT} project names a bucket outside ${String(
        BUCKET
      )}`
    )
  if (!REGION.test(region))
    throw new Blocked(
      `secret ${name} in Mason's ${PROJECT} project names a region outside ${String(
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
 * only `up` (its servers' IP_API, its certificate's TESTING_SPACE) needs a
 * testing secret; every other stack command runs on the work key alone.
 */
export function neededSecrets(options: {
  command: SecretsCommand
  stack?: 'up' | 'reuse'
  packs?: boolean
  specSecrets?: string[]
}): string[] {
  const { command, stack, packs = false, specSecrets = [] } = options
  const names: string[] = []
  switch (command) {
    case 'run':
      names.push(SECRETS.testingSpace)
      if (stack === 'up') names.push(SECRETS.ipApi)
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
  target: MasonTarget
): Error | undefined {
  if (status === 401)
    return new Blocked(`Mason refused ${TESTER_KEY} (${status})`)
  if (status === 403 || status === 404)
    return new Blocked(
      `Mason answered ${status} for ${what} of the ${PROJECT} project's secrets on ${target.origin} with ${TESTER_KEY}; it needs projects.read and secrets.read on ${PROJECT}`
    )
  if (status !== 200)
    return new HarnessFault(
      `Mason answered ${status} for ${what} of the ${PROJECT} project's secrets on ${target.origin}`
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
      `${what} of the ${PROJECT} project's secrets on ${
        target.origin
      } failed: ${(error as Error).message}`
    )
  }
}

export interface Variant {
  id: string
  name: string
  configs: unknown[]
}

export const listPath = `/api/v2/projects/${PROJECT}/secrets`

/** Lists the project's secret variants (no contents) with a key. */
export async function listVariants(
  target: MasonTarget,
  key: string,
  transport?: MasonTransport
): Promise<{ status: number; variants?: Variant[] }> {
  const { status, json } = await call(
    target,
    key,
    listPath,
    'the list',
    transport
  )
  if (status !== 200) return { status }
  const list = Array.isArray(json) ? json : json?.secrets
  if (!Array.isArray(list))
    throw new HarnessFault(
      `Mason's list of the ${PROJECT} project's secrets is not a list`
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
  variant: Variant,
  transport?: MasonTransport
): Promise<{ status: number; value?: string }> {
  const { status, json } = await call(
    target,
    key,
    `${listPath}/${encodeURIComponent(variant.id)}`,
    variant.name,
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
      `Mason's answer for ${variant.name} of the ${PROJECT} project's secrets holds no value`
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
function absent(variants: Variant[], name: string, asked: string): Blocked {
  return variants.some(variant => variant.name === name)
    ? new Blocked(
        `secret ${asked} has no default variant in Mason's ${PROJECT} secrets (${name})`
      )
    : new Blocked(
        `secret ${asked} is not among Mason's ${PROJECT} secrets (${name})`
      )
}

/** The runner's name for a Mason name, for refusals. */
const runnerNameOf = (name: string): string =>
  Object.entries(SECRETS).find(([, mason]) => mason === name)?.[0] ?? name

/**
 * Fetches the named secrets with the tester key: the list, then each
 * default variant by id, all at once. Answers name → value.
 */
export async function fetchTestingSecrets(
  ctx: {
    target: MasonTarget
    secretsKey: SecretsKey
    transport?: MasonTransport
    /** A name the spec declares, for its own refusal. */
    declared?: string[]
  },
  names: string[]
): Promise<Record<string, string>> {
  const { target, secretsKey, transport, declared = [] } = ctx
  if (names.length === 0) return {}
  const listed = await listVariants(target, secretsKey.key, transport)
  const listRefusal = refusal(listed.status, 'the list', target)
  if (listRefusal != null) throw listRefusal
  const variants = listed.variants as Variant[]
  const chosen = names.map(name => {
    const variant = defaultVariantOf(variants, name)
    if (variant != null) return variant
    if (declared.includes(name))
      throw new Blocked(
        `the spec declares the secret ${name}, which Mason's ${PROJECT} project does not hold`
      )
    throw absent(variants, name, runnerNameOf(name))
  })
  const fetched = await Promise.all(
    chosen.map(
      async variant =>
        await fetchVariant(target, secretsKey.key, variant, transport)
    )
  )
  const out: Record<string, string> = {}
  fetched.forEach((answer, i) => {
    const failed = refusal(answer.status, chosen[i].name, target)
    if (failed != null) throw failed
    out[chosen[i].name] = answer.value as string
  })
  return out
}

export type SecretState = 'present' | 'missing' | 'no default variant'

/** Each required name's state, listed with the tester key (names only). */
export async function checkTestingSecrets(
  target: MasonTarget,
  secretsKey: SecretsKey,
  transport?: MasonTransport
): Promise<Array<{ name: SecretName; state: SecretState }>> {
  const listed = await listVariants(target, secretsKey.key, transport)
  const listRefusal = refusal(listed.status, 'the list', target)
  if (listRefusal != null) throw listRefusal
  const variants = listed.variants as Variant[]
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
  const get: TestingSecrets['get'] = async (names, declared = []) => {
    const missing = [...new Set(names)].filter(name => !values.has(name))
    if (missing.length > 0) {
      const target = options.target()
      const secretsKey = secretsKeyOf(options.env)
      const fetched = await fetchTestingSecrets(
        { target, secretsKey, transport: options.transport, declared },
        missing
      )
      for (const [name, value] of Object.entries(fetched))
        values.set(name, value)
    }
    const out: Record<string, string> = {}
    for (const name of names) out[name] = values.get(name) as string
    return out
  }
  const value = async (name: string): Promise<string> =>
    (await get([name]))[name]
  return {
    get,
    value,
    space: async name => spaceKeyOf(name, await value(name))
  }
}
