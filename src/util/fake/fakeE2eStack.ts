import { type Disklet, makeMemoryDisklet } from 'disklet'

import { CONFIG } from '../../config'
import type { ConfigJson } from '../../configKeysSchema'
import { E2E_STACK_FILE } from '../e2eStack'

/** The server settings an e2e stack test case can turn on. */
export type FakeServerConfig = Partial<
  Pick<
    ConfigJson,
    | 'ENABLE_E2E_STACKS'
    | 'ENABLE_MAESTRO_BUILD'
    | 'ENABLE_TEST_SERVERS'
    | 'LOGIN_SERVER'
    | 'INFO_SERVER'
  >
>

/**
 * Sets every server setting in a fresh registry's CONFIG: each one off or
 * unset, then `overrides`. One list, so a case never inherits the servers
 * that config.json or an earlier case left there.
 */
export function setFakeServerConfig(
  config: typeof CONFIG,
  overrides: FakeServerConfig = {}
): void {
  Object.assign(config, {
    ENABLE_E2E_STACKS: false,
    ENABLE_MAESTRO_BUILD: false,
    ENABLE_TEST_SERVERS: undefined,
    LOGIN_SERVER: undefined,
    INFO_SERVER: undefined,
    ...overrides
  })
}

/**
 * Runs `body` with `CONFIG.ENABLE_E2E_STACKS` set as given, and puts the old
 * value back after, even when `body` throws. This is the test file's shared
 * registry's CONFIG; a case that loads its modules in a fresh registry sets
 * that registry's CONFIG with `setFakeServerConfig` instead.
 */
export async function withE2eStacks<T>(
  enabled: boolean,
  body: () => T | Promise<T>
): Promise<T> {
  const before = CONFIG.ENABLE_E2E_STACKS
  CONFIG.ENABLE_E2E_STACKS = enabled
  try {
    return await body()
  } finally {
    CONFIG.ENABLE_E2E_STACKS = before
  }
}

/** A memory disklet, holding the saved stack's file when given its text. */
export async function makeStackDisklet(file?: string): Promise<Disklet> {
  const disklet = makeMemoryDisklet()
  if (file != null) await disklet.setText(E2E_STACK_FILE, file)
  return disklet
}

/**
 * A disklet whose `e2eStack.json` read waits until `release()`, then gives
 * `file`, or fails as a missing file without one. Every other file reads as
 * missing. `isRead()` says whether the stack read has got past the wait.
 */
export function makeDeferredStackDisklet(file?: string): {
  disklet: Disklet
  release: () => void
  isRead: () => boolean
} {
  const disklet = makeMemoryDisklet()
  let read = false
  let release = (): void => {}
  const released = new Promise<void>(resolve => {
    release = resolve
  })
  disklet.getText = async (path: string) => {
    if (path !== E2E_STACK_FILE) throw new Error(`No file ${path}`)
    await released
    read = true
    if (file == null) throw new Error(`No file ${path}`)
    return file
  }
  return { disklet, release, isRead: () => read }
}

/** Lets every pending promise chain run its next steps, without timers. */
export async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

/** The core servers `chooseCoreServers()` gives for stack p07. */
export const P07_SERVERS = {
  loginServer: 'https://login.p07.edgetest.co',
  infoServer: 'https://info.p07.edgetest.co',
  syncServer: 'https://sync.p07.edgetest.co',
  changeServer: 'wss://change.p07.edgetest.co'
}

/** Every host of stack p07, as `e2eStackServers()` gives them. */
export const P07_ALL_SERVERS = {
  ...P07_SERVERS,
  ratesServer: 'https://rates.p07.edgetest.co',
  pushServer: 'https://push.p07.edgetest.co',
  referralServer: 'https://referral.p07.edgetest.co',
  logsServer: 'https://logs.p07.edgetest.co'
}

/** The lists `stackSwapInit` gives an enabled swap plugin for stack p07. */
export const P07_SWAP_LISTS = {
  infoServers: [P07_ALL_SERVERS.infoServer],
  ratesServers: [P07_ALL_SERVERS.ratesServer],
  ratesServersV3: [P07_ALL_SERVERS.ratesServer]
}
