// The runner's one way to Mason's library: the only module that opens
// `@edge.app/mason`, and the only one that names a Mason route or header (a
// scan test holds that). From the work target (mason.ts: its origin, pin and
// work key) it opens the library's client on the devices target, the
// `<origin>/api/v2/test-devices` a master serves its nodes' phones under.
//
//   - Lazy, one per run. Opening is synchronous, the first call connects, and
//     a failed connect is not kept, so the next call connects again: an
//     outage masonOutage.ts rides out covers the connect too.
//   - Mason home. The library records its leases and reads its config under
//     MASON_DAEMON_HOME and MASON_CONFIG. Both point into the run's own
//     directory from the first call until `close`, so a run neither reads nor
//     writes the developer's `~/.mason`. A command with no run directory has
//     a temporary home, removed at `close`.
//   - Binary. The library runs a `mason` binary to pack a file it uploads and
//     to write its lease file. It is the one masonCli.ts resolves, checked
//     before the connect, never PATH's.
//   - Redaction. The key is remembered before the first call.
//
// `outcomeOf` is what a failed call comes to for the runner: a refused key or
// a certificate that does not match the pin blocks, naming the key's source;
// any other failure is the library's own error.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { Mason, MasonError } from '@edge.app/mason'
import type { ErrorCode } from '@edge.app/mason-types/testing'

import { ownSetupFailure } from './compositions/cache'
import { Blocked, sentenceOf, wireStatusOf } from './errors'
import { type MasonTarget, pinMismatchOf, workKeyOf } from './mason'
import { masonCliBin } from './masonCli'
import { remember } from './redact'

/** The route a master serves its nodes' test devices under. */
const DEVICES_ROUTE = '/api/v2/test-devices'

export interface MasonClientOptions {
  /** The work target: its origin, pin and work key. */
  target: MasonTarget
  /** Mason's home for this run; a temporary one, removed at `close`, when not given. */
  home?: string
  /** The caller's environment, which may name a `mason` binary (MASON_CLI_BIN). */
  env?: NodeJS.ProcessEnv
  /** Resolves the `mason` binary (masonCli.ts's, by default). */
  bin?: () => Promise<string>
}

export interface MasonClient {
  /** The library's client on the devices target, connected at the first call. */
  devices: () => Promise<Mason>
  /**
   * Closes the client, which first releases any lease it still holds, puts
   * the process's environment back, and removes a temporary home.
   */
  close: () => Promise<void>
}

/** Opens the library's client on the work target, sending nothing yet. */
export function openMason(options: MasonClientOptions): MasonClient {
  const { target, env = process.env } = options
  const bin = options.bin ?? (async () => await masonCliBin({ env }))
  remember(target.key)
  let connecting: Promise<Mason> | undefined
  let restore: (() => void) | undefined

  /** Points the library at the home and the binary, until `restore`. */
  const enter = (binary: string): void => {
    if (restore != null) return
    const temporary = options.home == null
    const home = temporary
      ? mkdtempSync(join(tmpdir(), 'edge-e2e-mason-'))
      : resolve(options.home ?? '')
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const set: Record<string, string> = {
      MASON_DAEMON_HOME: home,
      MASON_CONFIG: join(home, 'config.json'),
      MASON_CLI_BIN: binary
    }
    const before = Object.keys(set).map(name => [name, process.env[name]])
    Object.assign(process.env, set)
    restore = () => {
      for (const [name, value] of before as Array<[string, string?]>)
        if (value == null) Reflect.deleteProperty(process.env, name)
        else process.env[name] = value
      if (temporary) rmSync(home, { recursive: true, force: true })
      restore = undefined
    }
  }

  const connect = async (): Promise<Mason> => {
    const binary = await bin()
    enter(binary)
    return await Mason.connect({
      url: `${target.origin}${DEVICES_ROUTE}`,
      token: target.key,
      pin: target.pin,
      bin: binary
    })
  }

  return {
    devices: async () => {
      connecting =
        connecting ??
        connect().catch((error: unknown) => {
          connecting = undefined
          throw error
        })
      return await connecting
    },
    close: async () => {
      const mason = await connecting?.catch(() => undefined)
      connecting = undefined
      try {
        await mason?.close()
      } finally {
        restore?.()
      }
    }
  }
}

/** What a call was, for the message of its refusal. */
export interface MasonCall {
  target: MasonTarget
  /** The call, as people say it (`the devices target lease`). */
  call: string
  /** The permission the call needs. */
  permission: string
}

/**
 * What a failed call comes to. A 401, or a 403 that is Mason's own and not an
 * engine's `FORBIDDEN`, is `Blocked`, naming the call, the key's source and
 * the permission; a certificate that does not match the pin, and a pin that
 * is no pin, are `Blocked` too. Each is a failure of this run's own setup, so
 * a claim never passes it to its waiters. Anything else is the error itself.
 */
export function outcomeOf(error: unknown, of: MasonCall): unknown {
  const { target, call, permission } = of
  const status = wireStatusOf(error)
  if (status === 401 || status === 403) {
    const sentence = sentenceOf(error)
    return ownSetupFailure(
      new Blocked(
        `${
          new URL(target.origin).hostname
        } answered ${status} to ${call}: ${workKeyOf(
          target
        )} needs ${permission}${
          sentence === `HTTP ${status}` ? '' : ` (${sentence})`
        }`
      )
    )
  }
  if (!(error instanceof MasonError)) return error
  if (
    error.code === 'DAEMON_UNAVAILABLE' &&
    error.reason === `${target.origin}'s certificate does not match the pin`
  )
    return ownSetupFailure(new Blocked(pinMismatchOf(target)))
  if (error.code === 'USAGE' && error.reason.startsWith('pin: '))
    return ownSetupFailure(
      new Blocked(`the pin of ${workKeyOf(target)}: ${error.reason.slice(5)}`)
    )
  return error
}

/** The library's error for a call the runner itself cannot make. */
export const masonError = (code: ErrorCode, message: string): Error =>
  MasonError.of(code, message)
