// How the runner tells whether a secret world's wallet has sent anything.
//
// A chain is never assumed readable. With no plugin key, a wallet whose
// history source drops out can read as complete and empty, which would say
// "nothing was sent" of a wallet nobody could look at. So `SPEND_READERS`
// names each chain shown to be readable without a key, and how:
//
//   - `evm-nonce`: every transaction an account sends, of the coin or of a
//     token, raises its nonce on that chain, and a receipt does not. The
//     count at capture is kept in the world's blob, and a higher one later is
//     a spend. It needs no history, no key and no sync, only a public RPC
//     server (`evmRpcServers`, config.ts). It does not see a token that
//     another's contract pulls through an approval given earlier;
//   - `cli-history`: the wallet's own transactions, as the CLI lists them
//     once the wallet has synced. Its plugin must reach a sync ratio of 1
//     only after every read has succeeded.
//
// A chain joins the list with proof of that. The RPC host sees the address it
// is asked about, as it does when the app asks it.

import { pluginIdOf } from '../core/worlds'
import { HarnessFault } from './errors'

export type SpendReader =
  | { reader: 'evm-nonce'; chainId: number }
  | { reader: 'cli-history' }

/** Plugin id → how its spends are read. No other chain may be in a secret world. */
export const SPEND_READERS: Record<string, SpendReader> = {
  ethereum: { reader: 'evm-nonce', chainId: 1 },
  base: { reader: 'evm-nonce', chainId: 8453 },
  bitcoin: { reader: 'cli-history' },
  litecoin: { reader: 'cli-history' },
  dogecoin: { reader: 'cli-history' }
}

/**
 * How the spends of a wallet type, or of a plugin id, are read, or nothing for
 * a chain where they cannot be.
 */
export function spendReaderOf(type: string): SpendReader | undefined {
  const pluginId = pluginIdOf(type)
  return Object.prototype.hasOwnProperty.call(SPEND_READERS, pluginId)
    ? SPEND_READERS[pluginId]
    : undefined
}

/** An address `eth_getTransactionCount` takes. */
export const isEvmAddress = (raw: unknown): raw is string =>
  typeof raw === 'string' && /^0x[0-9a-fA-F]{40}$/.test(raw)

/** How long one request may take. */
const ANSWER_MS = 10_000
/** The greatest age of a server's newest block, when no time is asked for. */
const MAX_BLOCK_AGE_MS = 60_000
/**
 * How long a server may take to have a block that will do, from when it is
 * first asked: five of Ethereum's blocks, so one it lags behind by, or a node
 * of it that has not seen the newest yet, is no failure.
 */
export const BLOCK_WAIT_MS = 60_000
/** How long before a server that is behind is asked again. */
const BLOCK_POLL_MS = 3000

/** Why a server was passed over. It holds no text of the server's, which may quote the address. */
class ServerFailure extends Error {}
/**
 * One that asking again in a moment may mend: a newest block too old, or any
 * JSON-RPC error, which is how a node without the asked block refuses (see
 * `ask`), so a rate limit or an unknown method gets here too.
 */
class ServerMayMend extends ServerFailure {}

/** Neither of a chain's servers answered: the count is unknown, not zero. */
export class NonceUnread extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NonceUnread'
  }
}

export interface NonceClient {
  /**
   * How many transactions an address has sent on a chain. A count below
   * `atLeast`, the captured one, is a server's failure.
   */
  nonce: (
    pluginId: string,
    address: string,
    atLeast?: number
  ) => Promise<number>
}

/** What one capture or one check asks of its counts. */
export interface NonceTerms {
  /**
   * Each count is of a block stamped at or after this, in milliseconds. When
   * absent, of one at most a minute old.
   */
  after?: number
  sleep?: (ms: number) => Promise<void>
}

export interface NonceClientOptions extends NonceTerms {
  /** The settings' `evmRpcServers`. */
  servers: Record<string, string[]>
  fetchFn?: typeof fetch
  now?: () => number
  answerMs?: number
  /** The servers whose chain id was right: this process's, unless a test gives its own. */
  provenChains?: Set<string>
}

/** A server's chain does not change, so it is asked once in a process. */
const PROVEN_CHAINS = new Set<string>()

/**
 * Reads nonces for one capture or one check. A server first proves itself,
 * by its chain id and the time of its newest block, and each count is then
 * read at that block, so a server that lags never reads as "unspent". When
 * nothing lags that is at most two requests a server and one a wallet. One
 * that is behind, or answers a JSON-RPC error, is asked again every 3 s for
 * a minute, and one that failed is not asked again.
 */
export function nonceClient(options: NonceClientOptions): NonceClient {
  const {
    servers,
    fetchFn = fetch,
    now = Date.now,
    answerMs = ANSWER_MS,
    provenChains = PROVEN_CHAINS,
    after,
    sleep = async ms => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = options
  /** Each server's block that the counts are read at, as it wrote the number. */
  const proofs = new Map<string, Promise<string>>()
  const failures = new Map<string, string>()

  const ask = async (
    url: string,
    method: string,
    params: unknown[]
  ): Promise<unknown> => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
    }, answerMs)
    let status: number
    let text: string
    try {
      const response = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        // The address goes to the server that was chosen, and to no other. A
        // redirect is then an answer like any that is not a 200:
        redirect: 'manual',
        signal: controller.signal
      })
      status = response.status
      text = await response.text()
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        throw new ServerFailure(`no answer in ${answerMs / 1000} s`)
      }
      // Node's code alone, such as ENOTFOUND: the messages may quote anything.
      const { cause } = (error ?? {}) as { cause?: { code?: unknown } }
      const code = String(cause?.code)
      throw new ServerFailure(
        `no connection${/^[A-Z][A-Z0-9_]+$/.test(code) ? ` (${code})` : ''}`
      )
    } finally {
      clearTimeout(timer)
    }
    if (status !== 200) throw new ServerFailure(`HTTP ${status}`)
    let reply: { result?: unknown; error?: { code?: unknown } } | null
    try {
      reply = JSON.parse(text)
    } catch {
      throw new ServerFailure('an answer that is not JSON')
    }
    if (reply?.error != null) {
      // A node without the asked block refuses with an ordinary JSON-RPC
      // error, which no code tells apart from a rate limit or an unknown
      // method. So every one is taken as possibly behind, and a lasting one
      // costs BLOCK_WAIT_MS of asking again before the other server is asked.
      const { code } = reply.error
      throw new ServerMayMend(
        `JSON-RPC error${Number.isInteger(code) ? ` ${String(code)}` : ''}`
      )
    }
    return reply?.result
  }

  const asCount = (raw: unknown, method: string): number => {
    const count =
      typeof raw === 'string' && /^0x[0-9a-f]+$/i.test(raw) ? Number(raw) : NaN
    if (!Number.isSafeInteger(count)) {
      throw new ServerFailure(`a malformed ${method} result`)
    }
    return count
  }

  /**
   * Asks again, until `ends`, while the server fails in a way that may mend:
   * it is behind, or answered a JSON-RPC error.
   */
  const untilCaughtUp = async <T>(
    ends: number,
    work: () => Promise<T>
  ): Promise<T> => {
    while (true) {
      try {
        return await work()
      } catch (error: unknown) {
        if (!(error instanceof ServerMayMend) || now() >= ends) throw error
      }
      await sleep(BLOCK_POLL_MS)
    }
  }

  const prove = async (url: string, chainId: number): Promise<string> => {
    const proven = `${chainId} ${url}`
    if (!provenChains.has(proven)) {
      const answered = asCount(await ask(url, 'eth_chainId', []), 'eth_chainId')
      if (answered !== chainId) {
        throw new ServerFailure(`chain id ${answered}, not ${chainId}`)
      }
      provenChains.add(proven)
    }
    const method = 'eth_getBlockByNumber'
    return await untilCaughtUp(now() + BLOCK_WAIT_MS, async () => {
      const block = await ask(url, method, ['latest', false])
      const { number, timestamp } = (block ?? {}) as Record<string, unknown>
      asCount(number, method)
      const stamped = asCount(timestamp, method) * 1000
      if (stamped < (after ?? now() - MAX_BLOCK_AGE_MS)) {
        const age = Math.round((now() - stamped) / 1000)
        throw new ServerMayMend(`a newest block ${age} s old`)
      }
      return String(number)
    })
  }

  return {
    async nonce(pluginId, address, atLeast = 0) {
      const reader = spendReaderOf(pluginId)
      const urls = servers[pluginId] ?? []
      if (reader?.reader !== 'evm-nonce' || urls.length === 0) {
        throw new HarnessFault(`No RPC server reads ${pluginId}`)
      }
      const whys: string[] = []
      for (const url of urls) {
        const { host } = new URL(url)
        let why = failures.get(url)
        if (why == null) {
          try {
            const proof = proofs.get(url) ?? prove(url, reader.chainId)
            proofs.set(url, proof)
            const block = await proof
            const method = 'eth_getTransactionCount'
            // Another node of the server's may not have that block yet, and
            // then refuses, where 'latest' would be its own older one:
            const nonce = asCount(
              await untilCaughtUp(
                now() + BLOCK_WAIT_MS,
                async () => await ask(url, method, [address, block])
              ),
              method
            )
            // A count only grows, so a lower one is an older state's:
            if (nonce >= atLeast) return nonce
            why = 'a count below the captured one'
          } catch (error: unknown) {
            if (!(error instanceof ServerFailure)) throw error
            why = error.message
          }
          failures.set(url, why)
        }
        whys.push(`${host}: ${why}`)
      }
      throw new NonceUnread(
        `no RPC server of ${pluginId} could be read (${whys.join('; ')})`
      )
    }
  }
}
