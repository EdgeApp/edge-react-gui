// Who may call the service. The clients' file holds a name and a hash for each
// key, `[{ name, sha256 }]`, and never a key. A key is 32 random bytes, so its
// plain SHA-256 gives nothing away.

import { createHash, timingSafeEqual } from 'node:crypto'

import { asString, type Cleaner } from 'cleaners'

import { asExact, asList, asName, ConfigError, parseStrictJson } from './config'

const digest = (key: string): Buffer =>
  createHash('sha256').update(key).digest()

/** What the clients' file holds for a key. */
export const hashKey = (key: string): string => digest(key).toString('hex')

/** The hash of no key at all, which must never be anybody's. */
const NO_KEY = hashKey('')

const asHash: Cleaner<string> = raw => {
  const hash = asString(raw)
  if (!/^[0-9a-f]{64}$/.test(hash) || hash === NO_KEY) {
    throw new TypeError('Expected the SHA-256 of a key')
  }
  return hash
}

/** Its name is what the log shows. */
const asClientEntry = asExact({ name: asName, sha256: asHash })
const asClients = asList(asClientEntry)

type ClientEntry = ReturnType<typeof asClientEntry>

export class ClientKeys {
  private readonly entries: ClientEntry[]
  private readonly clients: Array<{ name: string; hash: Buffer }>

  /** Takes the text of the clients' file. One that names nobody is refused. */
  constructor(text: string) {
    let entries: ClientEntry[]
    try {
      entries = asClients(parseStrictJson(text))
      if (entries.length === 0) throw new TypeError('Expected one or more')
      for (const field of ['name', 'sha256'] as const) {
        if (new Set(entries.map(entry => entry[field])).size < entries.length) {
          throw new TypeError(`Expected each ${field} once`)
        }
      }
    } catch (error) {
      throw new ConfigError(
        `The clients' file: ${
          error instanceof Error ? error.message : 'not valid'
        }`
      )
    }
    this.entries = entries
    this.clients = entries.map(({ name, sha256 }) => ({
      name,
      hash: Buffer.from(sha256, 'hex')
    }))
  }

  get names(): string[] {
    return this.clients.map(({ name }) => name)
  }

  /** The clients' file with one more key. */
  static add(
    before: ClientKeys | undefined,
    name: string,
    key: string
  ): string {
    const entries: ClientEntry[] = [
      ...(before?.entries ?? []),
      { name, sha256: hashKey(key) }
    ]
    return JSON.stringify(entries, null, 2) + '\n'
  }

  /**
   * The name of a key's client, or undefined. It compares with every stored
   * hash and never stops at a match, so its time does not tell which matched.
   */
  nameOf(key: string): string | undefined {
    const given = digest(key)
    let found: string | undefined
    for (const { name, hash } of this.clients) {
      if (timingSafeEqual(hash, given)) found = name
    }
    return found
  }
}
