/**
 * Edge end-to-end test stacks, for `--stack <name>`.
 *
 * A stack is a whole Edge server set run for one test session, named from
 * the pool `p01` … `p32`, with every service at
 * `<service>.<name>.edgetest.co`. This mapping repeats the GUI's own in
 * `src/util/e2eStack.ts` by hand (the GUI's module reads the app's saved
 * stack and cannot load here); `stackServers.test.ts` checks the two agree.
 * It covers the core's login, info, sync and change servers, the info
 * servers the signed rollup and the public rollup come from, the rates,
 * push and referral servers, and the info and rates lists a swap plugin is
 * handed. The GUI's `logs` host is left out: the CLI uploads no logs.
 *
 * A leaf, with no runtime imports, so the client's bundle can read it: the client
 * hashes the stack's login server into the profile, exactly as the engine
 * does, or the two would look for each other on different sockets.
 */

import type { JsonObject } from 'edge-core-js'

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

/** How many stacks the pool has: `p01` … `p32`, as the runner's `POOL`. */
export const STACK_POOL_SIZE = 32

/**
 * A stack name: one of the pool's, `p01` … `p32`. A name outside the pool
 * has no stack behind it, and its hosts would go to whatever DNS answers.
 */
export function isStackName(name: unknown): name is string {
  if (typeof name !== 'string' || !/^p\d{2}$/.test(name)) return false
  const n = Number(name.slice(1))
  return n >= 1 && n <= STACK_POOL_SIZE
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
export function stackServerResolver(stackHosts: StackServers): ServerResolver {
  const hosts = {
    info: stackHosts.infoServer,
    rates: stackHosts.ratesServer,
    push: stackHosts.pushServer,
    referral: stackHosts.referralServer
  }
  return async service => [hosts[service]]
}

/**
 * Why a combination of server flags is refused, or undefined when it is not.
 *
 * `--stack` picks every server, so it cannot be combined with `-t`, which
 * picks the tester fleet, or `--fake`, which picks none. Only the argv flags
 * are checked: a `testMode` in the config file is overridden by `--stack`,
 * the way `-d` overrides its `directory`. `-t` with `--fake` is accepted,
 * and `--fake` wins: the engine serves the fake world.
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
    )}": expected a stack of the pool, p01 to p${STACK_POOL_SIZE}, e.g. p07`
  }
  if (flags.test === true) return '--stack cannot be combined with -t/--test'
  if (flags.fake === true) return '--stack cannot be combined with --fake'
  return undefined
}

/**
 * A swap plugin's init, pointed at the stack's info and rates servers.
 *
 * The GUI's `stackSwapInit`. Only an edge-exchange-plugins that reads
 * `infoServers`, `ratesServers` and `ratesServersV3` then asks the stack;
 * the release this checkout installs (and `npm run build:cli` bundles) does
 * not read them, so its swap plugins still ask Edge's production info and
 * rates servers. A disabled plugin (`false`) stays disabled.
 */
export function stackSwapInit(
  init: boolean | JsonObject,
  stackHosts: StackServers
): boolean | JsonObject {
  if (init === false) return init
  return {
    ...(init === true ? {} : init),
    infoServers: [stackHosts.infoServer],
    ratesServers: [stackHosts.ratesServer],
    ratesServersV3: [stackHosts.ratesServer]
  }
}
