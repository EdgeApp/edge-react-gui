/**
 * Edge end-to-end test stacks, for `--stack <name>`.
 *
 * A stack is a whole Edge server set run for one test session, named `p`
 * and two digits, with every service at `<service>.<name>.edgetest.co`. The
 * GUI selects one the same way, from its `e2eStack.ts`, and this mapping is
 * kept in step with that one: the core's login, info, sync and change
 * servers, the info servers the signed rollup and the public rollup come
 * from, the rates servers, and the info and rates lists a swap plugin is
 * handed.
 *
 * A leaf, with no runtime imports, so the client's bundle can read it: the client
 * hashes the stack's login server into the profile, exactly as the engine
 * does, or the two would look for each other on different sockets.
 */

import type { ServerResolver } from '../../util/network'

export const STACK_DOMAIN = 'edgetest.co'

export interface StackServers {
  loginServer: string
  infoServer: string
  syncServer: string
  changeServer: string
  ratesServer: string
  pushServer: string
  referralServer: string
}

/** A stack name: `p` and two digits. */
export function isStackName(name: unknown): name is string {
  return typeof name === 'string' && /^p\d{2}$/.test(name)
}

/** The hosts of stack `name`, which must already be a valid name. */
export function stackServers(name: string): StackServers {
  if (!isStackName(name)) throw new TypeError('Invalid stack name')
  const host = (service: string): string => `${service}.${name}.${STACK_DOMAIN}`
  return {
    loginServer: `https://${host('login')}`,
    infoServer: `https://${host('info')}`,
    syncServer: `https://${host('sync')}`,
    changeServer: `wss://${host('change')}`,
    ratesServer: `https://${host('rates')}`,
    pushServer: `https://${host('push')}`,
    referralServer: `https://${host('referral')}`
  }
}

/**
 * The shared network module's resolver for a stack: every info, rates (v2
 * and v3), push and referral request goes to the stack's own host, as the
 * GUI's `stackOr` sends them.
 */
export function stackServerResolver(stack: StackServers): ServerResolver {
  const hosts = {
    info: stack.infoServer,
    rates: stack.ratesServer,
    push: stack.pushServer,
    referral: stack.referralServer
  }
  return async service => [hosts[service]]
}

/**
 * Why a combination of server flags is refused, or undefined when it is not.
 *
 * `--stack` picks every server, so it cannot be combined with `-t`, which
 * picks the tester fleet, or `--fake`, which picks none. Only the argv flags
 * are checked: a `testMode` in the config file is overridden by `--stack`,
 * the way `-d` overrides its `directory`. `-t` with `--fake` predates this
 * and is left as it was.
 *
 * Shared by the client and the engine parsers, so both refuse the same argv
 * with the same words.
 */
export function serverFlagsError(flags: {
  test?: boolean
  fake?: boolean
  stack?: string
}): string | undefined {
  const { stack } = flags
  if (stack == null) return undefined
  if (!isStackName(stack)) {
    return `Invalid --stack name "${String(
      stack
    )}": expected p and two digits, e.g. p07`
  }
  if (flags.test === true) return '--stack cannot be combined with -t/--test'
  if (flags.fake === true) return '--stack cannot be combined with --fake'
  return undefined
}

/**
 * A swap plugin's init, pointed at the stack's info and rates servers.
 *
 * The GUI's `stackSwapInit`: an edge-exchange-plugins that reads
 * `infoServers`, `ratesServers` and `ratesServersV3` then asks the stack
 * rather than production. A disabled plugin (`false`) stays disabled.
 */
export function stackSwapInit<T extends object>(
  init: boolean | T,
  stack: StackServers
): boolean | T | Record<string, unknown> {
  if (init === false) return init
  return {
    ...(init === true ? {} : init),
    infoServers: [stack.infoServer],
    ratesServers: [stack.ratesServer],
    ratesServersV3: [stack.ratesServer]
  }
}
