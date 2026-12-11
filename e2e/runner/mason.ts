// The one place a developer's two Mason keys are resolved:
//
//   - the work key, for builds, runs, packs and test devices:
//       1. MASON_API_KEY, with MASON_URL and MASON_PIN (the runner names no
//          server, so without MASON_URL it blocks);
//       2. else the client config `mason login` writes (MASON_CONFIG, else
//          ~/.mason/config.json, `{ version: 1, defaults, targets }`), at
//          target MASON_TARGET, else defaults.test, else defaults.builds;
//       3. else blocked.
//   - the tester key, MASON_SECRETS_KEY: the token itself, used on the work
//     target's origin and pin to read the testing secrets (testingSecrets.ts).
//     There is no second target, and a `mason login` target is never used as
//     the tester key.
//
// Each key is remembered for redaction the moment it is read. A refusal
// names a key by its source (`MASON_API_KEY`, `<config file>#<target>` or
// `MASON_SECRETS_KEY`), never by its value.

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  httpsTransport,
  type MasonHttpResponse,
  type MasonTransport
} from './compositions/build/mason'
import { Blocked } from './errors'
import { remember } from './redact'

/** The work target: one Mason master, its pin and the work key. */
export interface MasonTarget {
  /** The master's origin (`https://host:port`). */
  origin: string
  key: string
  /** `sha256//…`, for a master with a self-signed certificate. */
  pin?: string
  /** Where the key came from, for messages: never the key. */
  source: string
}

/** The tester key, on the work target's origin and pin. */
export interface SecretsKey {
  key: string
  source: 'MASON_SECRETS_KEY'
}

export const NO_TARGET =
  'no Mason target: set MASON_API_KEY with MASON_URL (and MASON_PIN for a self-signed master), or run mason login'

export const NO_TESTER_KEY =
  'no tester key: set MASON_SECRETS_KEY to your tester key (see "Your Mason keys" in e2e/runner/README.md)'

const set = (value: string | undefined): value is string =>
  value != null && value.trim() !== ''

/** The `mason login` client config's path. */
export function masonConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return set(env.MASON_CONFIG)
    ? env.MASON_CONFIG
    : join(env.HOME ?? homedir(), '.mason', 'config.json')
}

/** A URL's origin, blocking on one that does not parse. */
export function originOf(url: string, source: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch (error) {
    throw new Blocked(`${source} names ${url}, which is not a URL`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    throw new Blocked(`${source} names ${url}, which is not an http(s) URL`)
  return parsed.origin
}

/** Reads the client config, or undefined when there is none of its shape. */
function readClientConfig(
  path: string,
  readFile: (path: string) => string
): any {
  let text: string
  try {
    text = readFile(path)
  } catch (error) {
    return undefined
  }
  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return undefined
  }
  // A node's data directory holds a config.json of another shape:
  if (
    parsed == null ||
    typeof parsed !== 'object' ||
    parsed.version !== 1 ||
    parsed.targets == null ||
    typeof parsed.targets !== 'object'
  )
    return undefined
  return parsed
}

/** Resolves the work target, remembering its key. */
export function workTarget(
  env: NodeJS.ProcessEnv = process.env,
  readFile: (path: string) => string = path => readFileSync(path, 'utf8')
): MasonTarget {
  if (set(env.MASON_API_KEY)) {
    remember(env.MASON_API_KEY)
    if (!set(env.MASON_URL))
      throw new Blocked(
        'MASON_API_KEY is set without MASON_URL: set MASON_URL (and MASON_PIN for a self-signed master)'
      )
    return {
      origin: originOf(env.MASON_URL, 'MASON_URL'),
      key: env.MASON_API_KEY,
      ...(set(env.MASON_PIN) ? { pin: env.MASON_PIN } : {}),
      source: 'MASON_API_KEY'
    }
  }
  const path = masonConfigPath(env)
  const config = readClientConfig(path, readFile)
  if (config == null) throw new Blocked(NO_TARGET)
  const name: unknown = set(env.MASON_TARGET)
    ? env.MASON_TARGET
    : config.defaults?.test ?? config.defaults?.builds
  if (typeof name !== 'string' || name === '') throw new Blocked(NO_TARGET)
  const source = `${path}#${name}`
  const target = config.targets[name]
  if (target == null || typeof target !== 'object')
    throw new Blocked(`${path} has no target ${name}`)
  if (typeof target.key === 'string') remember(target.key)
  if (!set(target.url) || !set(target.key))
    throw new Blocked(`${source} has no url or no key: run mason login again`)
  return {
    origin: originOf(target.url, source),
    key: target.key,
    ...(set(target.pin) ? { pin: target.pin } : {}),
    source
  }
}

/** The tester key, on the work target's origin and pin. */
export function secretsKeyOf(env: NodeJS.ProcessEnv = process.env): SecretsKey {
  const key = env.MASON_SECRETS_KEY
  if (!set(key)) throw new Blocked(NO_TESTER_KEY)
  remember(key)
  return { key, source: 'MASON_SECRETS_KEY' }
}

/** How a refusal names the work key. */
export const workKeyOf = (target: MasonTarget): string =>
  `your work key (${target.source})`

/** How a refusal names the tester key. */
export const TESTER_KEY = 'your tester key (MASON_SECRETS_KEY)'

/** The block a certificate that does not match the target's pin raises. */
export const pinMismatchOf = (target: MasonTarget): string =>
  `Mason's certificate at ${
    target.origin
  } does not match the pin of ${workKeyOf(target)}`

/**
 * One JSON request to the work target's master with a key (the work key,
 * or the tester key on the same origin and pin). Answers the status and the
 * parsed body (`undefined` when it is empty or not JSON) beside the raw
 * answer; the caller decides what a status means.
 */
export async function masonJson(
  target: MasonTarget,
  key: string,
  method: string,
  path: string,
  transport: MasonTransport = httpsTransport
): Promise<{ status: number; json: any; answer: MasonHttpResponse }> {
  const answer = await transport({
    method,
    url: new URL(`${target.origin}${path}`),
    headers: { accept: 'application/json', authorization: `Bearer ${key}` },
    pin: target.pin,
    pinMismatch: pinMismatchOf(target)
  })
  const text = answer.body.toString('utf8')
  let json: any
  try {
    json = text === '' ? undefined : JSON.parse(text)
  } catch (error) {
    json = undefined
  }
  return { status: answer.status, json, answer }
}
