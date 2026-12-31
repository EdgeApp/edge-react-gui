// The service's settings, `pool.json`, and the reading of every file only its
// owner may see. Nothing is guessed: an unknown field, a name given twice or a
// file that others can open stops the service. No message quotes a value.

import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync
} from 'node:fs'
import { isIPv4, isIPv6 } from 'node:net'
import { isAbsolute } from 'node:path'

import {
  asEither,
  asNull,
  asNumber,
  asOptional,
  asString,
  type Cleaner
} from 'cleaners'

import { OwnError } from './errors'
import { asNativeAmount, asPositiveAmount } from './money'
import { leastPaid, PLUGIN_IDS } from './plugins'

/** The settings, or a file they name, cannot be used. */
export class ConfigError extends OwnError {}

/** A private file was refused. `reason` leaves out the path. */
export class PrivateFileError extends ConfigError {
  readonly reason: string

  constructor(path: string, reason: string) {
    super(`${path} ${reason}`)
    this.reason = reason
  }
}

/**
 * Reads a file that only this user may open: a regular file, no link, owned by
 * this user, with no group or other permission bit. The file that is checked is
 * the one that is read, since both go through one descriptor.
 */
export function readPrivateFile(path: string): string {
  let fd: number
  try {
    // O_NONBLOCK, so that a pipe is refused below and not waited for:
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    )
  } catch (error: any) {
    throw new PrivateFileError(
      path,
      error?.code === 'ENOENT'
        ? 'is missing'
        : error?.code === 'ELOOP'
        ? 'is a link'
        : 'cannot be opened'
    )
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) {
      throw new PrivateFileError(path, 'is not a regular file')
    }
    if (stat.uid !== process.getuid?.()) {
      throw new PrivateFileError(path, 'belongs to another user')
    }
    if ((stat.mode & 0o077) !== 0) {
      throw new PrivateFileError(
        path,
        'is open to other users: its mode must be 0600'
      )
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      readFileSync(fd)
    )
  } catch (error) {
    if (error instanceof PrivateFileError) throw error
    throw new PrivateFileError(path, 'cannot be read as text')
  } finally {
    closeSync(fd)
  }
}

/** A field that does not fit, by its place in the file and never its value. */
class FieldError extends TypeError {
  constructor(readonly fault: string, readonly place: string) {
    super(`${fault} at ${place}`)
  }
}

export function inField<T>(step: string, clean: () => T): T {
  try {
    return clean()
  } catch (error) {
    if (error instanceof FieldError) {
      throw new FieldError(error.fault, step + error.place)
    }
    const text = error instanceof Error ? error.message : 'Not valid'
    // The cleaners end a message with the value they were given:
    throw new FieldError(text.replace(/, got [\s\S]*$/, ''), step)
  }
}

/** Any object that is no list. */
export function asPlainObject(raw: unknown): Record<string, unknown> {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('Expected an object')
  }
  return raw as Record<string, unknown>
}

/**
 * A cleaner of an object that holds the shape's fields and no other. The shape
 * has each field of the type, one that may be missing too.
 */
export function asExact<T extends object>(shape: {
  [K in keyof T]-?: Cleaner<T[K]>
}): Cleaner<T> {
  const fields = Object.entries<Cleaner<unknown>>(shape)
  return raw => {
    const object = asPlainObject(raw)
    for (const name of Object.keys(object)) {
      if (!Object.hasOwn(shape, name)) {
        throw new TypeError(`Unknown field ${JSON.stringify(name)}`)
      }
    }
    return Object.fromEntries(
      fields.map(([name, clean]) => [
        name,
        inField(`.${name}`, () => clean(object[name]))
      ])
    ) as T
  }
}

/** A string that is not empty. */
export const asText: Cleaner<string> = raw => {
  const text = asString(raw)
  if (text === '') throw new TypeError('Expected a string that is not empty')
  return text
}

/** A UTC day, `YYYY-MM-DD`, that the calendar has. */
export const asDay: Cleaner<string> = raw => {
  const text = asString(raw)
  const time = /^\d{4}-\d\d-\d\d$/.test(text) ? Date.parse(text) : NaN
  if (
    Number.isNaN(time) ||
    new Date(time).toISOString().slice(0, 10) !== text
  ) {
    throw new TypeError('Expected a day as YYYY-MM-DD')
  }
  return text
}

/** The name of a chain, a currency or a client. */
export const asName: Cleaner<string> = raw => {
  const name = asString(raw)
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) {
    throw new TypeError('Expected a name of a-z, 0-9 and dashes')
  }
  return name
}

/** An address or a txid. No `?` or `:`, so no payment URI is ever read. */
export const asPlain: Cleaner<string> = raw => {
  const text = asString(raw)
  if (!/^[a-z0-9]{1,200}$/i.test(text)) {
    throw new TypeError('Expected letters and digits only')
  }
  return text
}

/** A plugin that the service has rules for. */
const asPluginId: Cleaner<string> = raw => {
  const pluginId = asString(raw)
  if (!PLUGIN_IDS.includes(pluginId)) {
    throw new TypeError(`Expected one of ${PLUGIN_IDS.join(', ')}`)
  }
  return pluginId
}

/** A map by name. A Map, so that no name is one every object already has. */
function asNamed<T>(clean: Cleaner<T>): Cleaner<Map<string, T>> {
  return raw => {
    const entries = Object.entries(asPlainObject(raw))
    if (entries.length === 0) throw new TypeError('Expected one entry or more')
    return new Map(
      entries.map(([name, value]) =>
        inField(`.${name}`, () => [asName(name), clean(value)])
      )
    )
  }
}

export function asList<T>(clean: Cleaner<T>): Cleaner<T[]> {
  return raw => {
    if (!Array.isArray(raw)) throw new TypeError('Expected a list')
    return raw.map((item, i) => inField(`[${i}]`, () => clean(item)))
  }
}

/** A whole number above zero. */
export const asCount: Cleaner<number> = raw => {
  const count = asNumber(raw)
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new TypeError('Expected a whole number above zero')
  }
  return count
}

const asPort: Cleaner<number> = raw => {
  const port = asCount(raw)
  if (port > 65535) throw new TypeError('Expected a port')
  return port
}

/** An absolute path: launchd does not start the service in a known folder. */
const asPath: Cleaner<string> = raw => {
  const path = asString(raw)
  if (!isAbsolute(path)) throw new TypeError('Expected an absolute path')
  return path
}

/** An address literal that is loopback, or private to one network. */
const asPrivateHost: Cleaner<string> = raw => {
  const host = asString(raw)
  if (!isPrivateHost(host)) {
    throw new TypeError('Expected a private or loopback address, not a name')
  }
  return host
}

function isPrivateHost(host: string): boolean {
  if (isIPv4(host)) {
    const [a, b] = host.split('.').map(Number)
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    )
  }
  if (!isIPv6(host) || host.includes('%')) return false
  // URL writes every form of one address the same way:
  const short = new URL(`http://[${host}]`).hostname.slice(1, -1)
  return short === '::1' || /^f[cd][0-9a-f]{2}:/.test(short)
}

const asAsset = asExact({
  /** Null for the chain's own coin. */
  tokenId: asEither(asText, asNull),
  /** The most one `fund` sends, native. */
  maxFund: asPositiveAmount,
  /** `budget` warns below this balance, native. */
  floor: asNativeAmount,
  /** The most `fund`s and lease top-ups in one UTC day. */
  dailyFunds: asOptional(asCount)
})

const asSpendWallet = asExact({
  walletId: asText,
  /** A UTC day. */
  inServiceSince: asDay
})

const asChain = asExact({
  pluginId: asPluginId,
  walletType: asText,
  fundingWalletId: asText,
  /** By currency name. */
  assets: asNamed(asAsset),
  /** What a recovered token with no fee coin is given, native. */
  feeCoinTopUp: asOptional(asPositiveAmount),
  spendWallets: asOptional(asList(asSpendWallet)),
  /** What a spend wallet's replacement is given, native. */
  activation: asOptional(asPositiveAmount)
})

const asPoolConfig = asExact({
  listen: asExact({ host: asPrivateHost, port: asPort }),
  tls: asExact({ cert: asPath, key: asPath }),
  clients: asPath,
  ledgerDir: asPath,
  engineRunDir: asPath,
  maxLeaseMinutes: asCount,
  /** By chain name. */
  chains: asNamed(asChain)
})

export type AssetConfig = ReturnType<typeof asAsset>
export type ChainConfig = ReturnType<typeof asChain>
export type PoolConfig = ReturnType<typeof asPoolConfig>

/** Reads and checks `pool.json`. */
export function readPoolConfig(path: string): PoolConfig {
  const text = readPrivateFile(path)
  try {
    const config = asPoolConfig(parseStrictJson(text))
    checkChains(config.chains)
    return config
  } catch (error) {
    throw new ConfigError(
      `${path}: ${error instanceof Error ? error.message : 'not valid'}`
    )
  }
}

/**
 * The files the settings name that the service needs at start. The key and
 * the clients' file must be private.
 */
export function readStartFiles(config: PoolConfig): {
  cert: string
  key: string
  clients: string
} {
  const key = readPrivateFile(config.tls.key)
  const clients = readPrivateFile(config.clients)
  try {
    return { cert: readFileSync(config.tls.cert, 'utf8'), key, clients }
  } catch {
    throw new ConfigError(`${config.tls.cert} cannot be read`)
  }
}

/** What the chains must not share, or must name together. */
function checkChains(chains: Map<string, ChainConfig>): void {
  const seen = new Set<string>()
  const once = (what: string, value: string, where: string): void => {
    const item = `${what} ${value}`
    if (seen.has(item)) throw new TypeError(`${where} repeats a ${what}`)
    seen.add(item)
  }
  for (const [name, chain] of chains) {
    const where = `chains.${name}`
    once('pluginId', chain.pluginId, where)
    // A spend wallet must not be a funding wallet either, nor listed twice:
    once('wallet', chain.fundingWalletId, where)
    for (const { walletId } of chain.spendWallets ?? []) {
      once('wallet', walletId, where)
    }
    for (const [currency, { tokenId }] of chain.assets) {
      once('currency name', currency, where)
      once('tokenId', `${name} ${tokenId ?? ''}`, where)
    }
    if ((chain.spendWallets == null) !== (chain.activation == null)) {
      throw new TypeError(
        `${where} needs spendWallets and activation together, or neither`
      )
    }
    const least = leastPaid(chain.pluginId)
    for (const field of ['activation', 'feeCoinTopUp'] as const) {
      if (BigInt(chain[field] ?? least) < BigInt(least)) {
        throw new TypeError(`${where} needs ${least} or more at .${field}`)
      }
    }
    // The coin that a wallet holds or is given must have a name:
    const needsCoin = (['spendWallets', 'feeCoinTopUp'] as const).find(
      field => chain[field] != null
    )
    if (
      needsCoin != null &&
      [...chain.assets.values()].every(({ tokenId }) => tokenId != null)
    ) {
      throw new TypeError(`${where} needs its own coin beside ${needsCoin}`)
    }
  }
}

/** Reads JSON that names each field once. No message quotes a value. */
export function parseStrictJson(text: string): unknown {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    // Not the parser's message, which quotes the text:
    throw new TypeError('Expected valid JSON')
  }
  refuseRepeatedNames(text)
  return json
}

/**
 * Refuses a name given twice in one object of valid JSON. `JSON.parse` keeps
 * the last one and says nothing, so a second limit would win silently.
 */
function refuseRepeatedNames(text: string): void {
  const open: Array<Set<string>> = []
  for (const [token, colon] of text.matchAll(
    /"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g
  )) {
    if (token === '{') open.push(new Set())
    else if (token === '}') open.pop()
    else if (colon != null) {
      const name: string = JSON.parse(token.slice(0, -colon.length))
      const names = open[open.length - 1]
      if (names.has(name)) {
        throw new TypeError(`${JSON.stringify(name)} is given twice`)
      }
      names.add(name)
    }
  }
}
