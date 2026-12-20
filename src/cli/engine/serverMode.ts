/**
 * Which server set a client or an engine is on, as the two flags and the
 * config file decide it.
 *
 * One copy for both halves, because both feed `profileHash` from it: a
 * client and an engine that answered differently would look for each other
 * on two sockets, which is a 30-second spawn timeout with a healthy engine
 * running. Its imports are leaves, so the client's bundle can read it.
 */
import { FAKE_SERVERS } from './fakeServers'
import { stackServers } from './stackServers'
import { TESTER_SERVERS } from './testerServers'

export interface ServerMode {
  /** The tester fleet. Never true under `--stack`. */
  testMode: boolean
  fake: boolean
  /** An end-to-end test stack name, already validated by the parser. */
  stack?: string
  /** The login server the profile is hashed over; undefined is production. */
  loginServer?: string
}

/**
 * `-t`, `--fake`, `--stack` and the config file's `testMode`, resolved.
 *
 * `--stack` overrides a config-file `testMode`, as `-d` overrides its
 * `directory`; `-t` with `--stack` never gets here, because both parsers
 * refuse it.
 */
export function resolveServerMode(opts: {
  test: boolean
  fileTestMode: boolean
  fake: boolean
  stack?: string
}): ServerMode {
  const { fake, stack } = opts
  const testMode = stack == null && (opts.test || opts.fileTestMode)
  const loginServer = fake
    ? FAKE_SERVERS.loginServer
    : stack != null
    ? stackServers(stack).loginServer
    : testMode
    ? TESTER_SERVERS.loginServer
    : undefined
  return { testMode, fake, stack, loginServer }
}
