import { type Disklet, makeMemoryDisklet } from 'disklet'

import type * as ConfigModule from '../../config'
import { E2E_STACK_FILE } from '../e2eStack'

/** The server settings an e2e stack test case can turn on. */
export interface FakeServerConfig {
  ENABLE_E2E_STACKS?: boolean
  ENABLE_MAESTRO_BUILD?: boolean
  ENABLE_TEST_SERVERS?: boolean
  LOGIN_SERVER?: string[]
  INFO_SERVER?: string[]
}

/**
 * Sets every server setting in a fresh registry's CONFIG: each one off or
 * unset, then `overrides`. One list, so a case never inherits the servers
 * that config.json or an earlier case left there.
 */
export function setFakeServerConfig(
  config: typeof ConfigModule.CONFIG,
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
