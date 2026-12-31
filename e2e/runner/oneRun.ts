// A seed nobody has used before, for a scenario's `ctx.oneRunSeed()`:
//
//   - the scenario's own CLI session, signed in to its fresh account, makes a
//     wallet and reads its seed, outside `ctx.cli`, which refuses every
//     command that prints a key;
//   - redact.ts remembers the seed before anything else is done with it. The
//     CLI's transcript hides the answer's `key` field as it is written
//     (edgeCli.ts), so no file or line the runner writes holds the seed, and
//     `findRunKeys` looks for it in all of them once the run has ended;
//   - the wallet is never funded, so nothing here reads the fund pool's
//     secrets, and nothing is owed when the stack goes.
//
// And a private key nobody has used, for `ctx.oneRunPrivateKey()`:
//
//   - the first call opens a CLI session beside the scenario's, which keeps
//     its own account, and makes a throwaway account in it. Every key of the
//     scenario is of a wallet of that one, but for XRP's, which is made here
//     from random bytes and only imported there. Nothing of it is kept: the
//     session writes no answer to cli.log, and the run closes it with the
//     scenario's;
//   - each secret is remembered before anything else is done with it, and so
//     is the text a user would type, which is in no answer as it is typed;
//   - the same session imports the text into every type it is for, so each
//     plugin has taken it before a phone sees it, and the addresses it gives
//     there are what the phone's wallets are compared with;
//   - `findRunKeys` looks for each of these keys in all a run or a lane has
//     written, once it has ended. Only this process knows them, so nothing
//     outside it could look.

import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { asObject, asString, asUnknown } from 'cleaners'

import { errorMessage } from '../../src/util/errorMessage'
import type { CliRunner } from '../core/cliCalls'
import {
  ONE_RUN_WALLET,
  type OneRunPrivateKey,
  type OneRunSeed
} from '../core/context'
import { HarnessError } from '../core/result'
import { asAddressesAnswer, asCreatedWallets } from '../rigs/peerWallets'
import { xrpBase58Check } from '../rigs/seedAddresses'
import { type CliSession, cliStep } from './edgeCli'
import { makeFreshAccounts } from './freshAccount'
import { remember, rememberedRunKeys, rememberRunKey } from './redact'

export interface OneRunSeedDeps {
  /** The scenario's CLI session. */
  cli: CliRunner
}

/** One scenario's `ctx.oneRunSeed`. */
export function makeOneRunSeed(deps: OneRunSeedDeps): OneRunSeed {
  const { cli } = deps

  const failed = (why: string): HarnessError =>
    new HarnessError(`One-run seed: ${why}`)

  /** Runs one CLI command that must answer a string field, and never quotes its answer. */
  const stepField = async (field: string, args: string[]): Promise<string> => {
    const answer = await cliStep(cli, args).catch((error: unknown) => {
      throw failed(errorMessage(error))
    })
    const value = answer[field]
    if (typeof value !== 'string' || value === '') {
      throw failed(`${args[0]} answered no ${field}`)
    }
    return value
  }

  return async walletType => {
    const walletId = await stepField('walletId', [
      'create-currency-wallet',
      `--wallet-type=${walletType}`,
      `--name=${ONE_RUN_WALLET}`
    ])
    const key = await stepField('key', [
      'get-display-private-key',
      `--wallet-id=${walletId}`
    ])
    // Each line too, since a scenario or an error may quote one alone:
    const lines = key.split('\n').map(line => line.trim())
    rememberRunKey(key)
    remember(lines)
    if (lines.length > 1) {
      throw failed(
        `get-display-private-key of a ${walletType} wallet answered more than a seed`
      )
    }
    return key
  }
}

/** How a private key of one type is made, and what takes it. */
interface KeyKind {
  /** The field of the type's raw keys that has it; none for a key made here. */
  field?: string
  /** What the field holds, so that a plugin's change is no puzzle later. */
  shape: RegExp
  /** What goes before it, as a user may type it. */
  prefix?: string
  importsInto: string[]
}

/**
 * The types of `importsInto` are those of `PRIVATE_KEY_IMPORTS`
 * (rigs/walletTypes.ts), which says why Tron is not among them.
 */
const KEY_KINDS: Record<string, KeyKind> = {
  'wallet:ethereum': {
    field: 'ethereumKey',
    shape: /^[0-9a-f]{64}$/i,
    prefix: '0x',
    importsInto: [
      'wallet:ethereum',
      'wallet:base',
      'wallet:avalanche',
      'wallet:binancesmartchain',
      'wallet:hedera',
      'wallet:sui',
      'wallet:polkadot',
      'wallet:liberland'
    ]
  },
  'wallet:solana': {
    field: 'solanaKey',
    shape: /^[0-9a-f]{128}$/i,
    importsInto: ['wallet:solana']
  },
  'wallet:stellar': {
    field: 'stellarKey',
    shape: /^S[A-Z2-7]{55}$/,
    importsInto: ['wallet:stellar']
  },
  'wallet:fio': {
    field: 'fioKey',
    shape: /^5[1-9A-HJ-NP-Za-km-z]{50}$/,
    importsInto: ['wallet:fio']
  },
  // An XRP wallet that Edge makes has a phrase and no key:
  'wallet:ripple': {
    shape: /^s[1-9A-HJ-NP-Za-km-z]{24,28}$/,
    importsInto: ['wallet:ripple']
  }
}

/** The fields of a plugin's raw keys that are secret, FIO's bare `mnemonic` among them. */
const SECRET_FIELD = /(?:key|mnemonic)$/i
/** The one with such a name that is not: Solana's address. */
const PUBLIC_FIELD = 'publicKey'

/**
 * Remembers each secret in a wallet's raw keys, for redaction and as a key that
 * the run's files are searched for, and its public key. Answers how many secrets
 * it found, and which fields it could not remember, by name and never by value.
 */
export function rememberRawKeys(raw: Record<string, unknown>): {
  secrets: number
  refused: string[]
} {
  let secrets = 0
  const refused: string[] = []
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== 'string') continue
    if (name === PUBLIC_FIELD) remember(value)
    else if (SECRET_FIELD.test(name)) {
      try {
        rememberRunKey(value)
        ++secrets
      } catch (error) {
        refused.push(`${name}: ${errorMessage(error)}`)
      }
    }
  }
  return { secrets, refused }
}

/** The version byte of an XRP family seed, which makes it start with `s`. */
const FAMILY_SEED_VERSION = 0x21
const FAMILY_SEED_BYTES = 16

/** An XRP family seed: 16 bytes, as XRP's wallets write them. */
export const familySeed = (entropy: Uint8Array): string =>
  xrpBase58Check(Uint8Array.from([FAMILY_SEED_VERSION, ...entropy]))

export interface OneRunKeysDeps {
  /** The scenario's CLI session, which writes down no answer from the first key on. */
  cli: Pick<CliSession, 'withholdAnswers'>
  /** Opens a session of its own for the throwaway account, whose answers are not written down. */
  open: () => CliSession
  runId: string
  now?: () => number
  random?: (size: number) => Uint8Array
}

/** One scenario's `ctx.oneRunPrivateKey`, and the end of its CLI session. */
export interface OneRunKeys {
  oneRunPrivateKey: OneRunPrivateKey
  /** Closes the throwaway account's session, if one was opened. No key is made after. */
  close: () => Promise<void>
}

export function makeOneRunKeys(deps: OneRunKeysDeps): OneRunKeys {
  const { cli, open, runId, now, random = randomBytes } = deps

  const failed = (why: string): HarnessError =>
    new HarnessError(`One-run private key: ${why}`)

  let session: CliSession | undefined
  let signedIn: Promise<CliSession> | undefined
  let closed = false

  /** The session, signed in to the throwaway account, which its first caller makes. */
  const throwaway = async (): Promise<CliSession> => {
    signedIn ??= (async () => {
      if (closed) throw new Error('the scenario has ended')
      const opened = (session = open())
      const { freshAccount } = makeFreshAccounts({
        cli: opened,
        // Nothing else ever signs in to it, so whether a new device would be
        // challenged does not matter, and letting one in restarts the login
        // server, which the phone may be signing in to:
        control: { ipValidation: async () => {} },
        runId,
        now
      })
      await freshAccount()
      return opened
    })().catch((error: unknown) => {
      throw failed(errorMessage(error))
    })
    return await signedIn
  }

  /** Runs one CLI command, and never quotes its answer. */
  const step = async <T>(
    clean: (raw: unknown) => T,
    args: string[],
    env?: Record<string, string>
  ): Promise<T> => {
    const answer = await cliStep(await throwaway(), args, env).catch(
      (error: unknown) => {
        throw failed(errorMessage(error))
      }
    )
    try {
      return clean(answer)
    } catch {
      // Not the cleaner's message, which may quote what it was given:
      throw failed(`${args[0]} answered in another form than expected`)
    }
  }

  /** The key of a new wallet of the type, with all its secrets remembered. */
  const keyOf = async (walletType: string, field: string): Promise<string> => {
    const { walletId } = await step(asObject({ walletId: asString }), [
      'create-currency-wallet',
      `--wallet-type=${walletType}`,
      '--name=One-run key'
    ])
    const raw = await step(asObject(asUnknown), [
      'get-raw-private-key',
      `--wallet-id=${walletId}`
    ])
    const { refused } = rememberRawKeys(raw)
    if (refused.length > 0) {
      throw failed(
        `get-raw-private-key of ${walletType}, ${refused.join('; ')}`
      )
    }
    const key = raw[field]
    if (typeof key !== 'string') {
      throw failed(`get-raw-private-key answered no ${field}`)
    }
    return key
  }

  /** The address of a new wallet of each type, imported from the key. */
  const addressesOf = async (
    key: string,
    walletTypes: string[]
  ): Promise<Map<string, string>> => {
    // The CLI takes this flag, which holds the key, only from its variable:
    const { results } = await step(
      asCreatedWallets,
      ['create-currency-wallets', '--create-wallets=@env'],
      {
        EDGE_CLI_CREATE_WALLETS: JSON.stringify(
          walletTypes.map(walletType => ({ walletType, importText: key }))
        )
      }
    )
    const made: Array<[string, string]> = []
    const refused: string[] = []
    for (const [i, walletType] of walletTypes.entries()) {
      const result = results[i]
      if (result?.ok) made.push([walletType, result.wallet.id])
      // By its code alone: the text of the error may quote the key.
      else refused.push(`${walletType} (${result?.code ?? 'no answer'})`)
    }
    if (refused.length > 0) {
      throw failed(
        `create-currency-wallets imported no wallet of ${refused.join(', ')}`
      )
    }
    const out = new Map<string, string>()
    for (const [walletType, walletId] of made) {
      const { addresses } = await step(asAddressesAnswer, [
        'get-addresses',
        `--wallet-id=${walletId}`
      ])
      const address = addresses[0]?.publicAddress ?? ''
      if (address === '') {
        throw failed(
          `get-addresses answered no address of a ${walletType} wallet`
        )
      }
      remember([address, address.toLowerCase()])
      out.set(walletType, address)
    }
    return out
  }

  return {
    async oneRunPrivateKey(walletType) {
      const kind = KEY_KINDS[walletType]
      if (kind == null) {
        throw failed(
          `no private key is made for ${walletType}, only for ${Object.keys(
            KEY_KINDS
          ).join(', ')}`
        )
      }
      // The phone's account gets the key next, and what the scenario's own
      // session reads of its wallets may be wrong, so remembered nowhere:
      cli.withholdAnswers()
      const { field, shape, prefix = '', importsInto } = kind
      const bare =
        field == null
          ? familySeed(random(FAMILY_SEED_BYTES))
          : await keyOf(walletType, field)
      const key = `${prefix}${bare}`
      rememberRunKey(key)
      if (!shape.test(bare)) {
        throw failed(`the key of a ${walletType} wallet has another form`)
      }
      const addresses = await addressesOf(key, importsInto)
      return {
        key,
        importsInto: [...importsInto],
        isAddress: (type, address) => {
          const expected = addresses.get(type)
          if (expected == null) return false
          // The case of an EVM address is only its checksum:
          return expected.startsWith('0x')
            ? expected.toLowerCase() === address.toLowerCase()
            : expected === address
        }
      }
    },
    async close() {
      closed = true
      await session?.close()
    }
  }
}

/**
 * Looks for every private key and seed that this process met, those of funded
 * and borrowed wallets too (`rememberRunKey`), in each file under a directory,
 * and in the files' names, in any case of its letters. Says how many files it
 * read and how many keys it found, and answers, for the reason the run failed,
 * which files have one and which it could not read, a link among them, since
 * none is followed: the rest are searched all the same. Names only, never what
 * was found. Answers nothing when all is well, and says nothing when the run
 * made no key.
 */
export function findRunKeys(
  dir: string,
  say: (line: string) => void
): string | undefined {
  const keys = rememberedRunKeys().map(key => key.toLowerCase())
  if (keys.length === 0) return undefined
  let files = 0
  let hits = 0
  const found: string[] = []
  const unread: string[] = []
  /** A path under the directory, without a key it may hold. */
  const nameOf = (path: string): string => {
    let name = relative(dir, path)
    for (const key of keys)
      for (;;) {
        const at = name.toLowerCase().indexOf(key)
        if (at < 0) break
        name = `${name.slice(0, at)}<hidden>${name.slice(at + key.length)}`
      }
    return name === '' ? 'the directory itself' : name
  }
  /** Does the work on a file or a directory, or notes that it could not. */
  const orUnread = (path: string, work: () => void): void => {
    try {
      work()
    } catch (error) {
      const { code = 'unreadable' } = error as { code?: string }
      unread.push(`${nameOf(path)} (${code})`)
    }
  }
  const search = (path: string): void => {
    // One character for each byte, so a binary file is searched as it is:
    const text = `${relative(dir, path)}\n${readFileSync(path, 'latin1')}`
    const lower = text.toLowerCase()
    const held = keys.filter(key => lower.includes(key)).length
    ++files
    hits += held
    if (held > 0) found.push(nameOf(path))
  }
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name)
      if (entry.isDirectory())
        orUnread(path, () => {
          walk(path)
        })
      else if (entry.isFile())
        orUnread(path, () => {
          search(path)
        })
      else if (entry.isSymbolicLink())
        unread.push(`${nameOf(path)} (a link, not followed)`)
    }
  }
  orUnread(dir, () => {
    walk(dir)
  })
  say(
    `one-run keys: scanned ${files} files, ${hits} hits${
      unread.length === 0 ? '' : `, ${unread.length} could not be read`
    }`
  )
  const whys = [
    ...(found.length === 0 ? [] : [`a one-run key is in ${found.join(', ')}`]),
    ...(unread.length === 0
      ? []
      : [`not searched for one-run keys: ${unread.join(', ')}`])
  ]
  return whys.length === 0 ? undefined : whys.join('; ')
}
