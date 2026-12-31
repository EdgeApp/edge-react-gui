// The runner's client of the fund pool's service (e2e/fundPool), which pays
// for a scenario's coins, lends spend wallets and brings back what is left.
// The service's README, "The routes", is the contract.
//
//   - The pin comes before the key. Each request has a TLS connection of its
//     own, and nothing is written to it until the certificate it was shown
//     has the pin.
//   - A question is asked again only as itself, with the same body and so the
//     same `requestId`, which the service never pays twice. `ASKED_AGAIN`
//     says for how long. The one exception is a lease that is over before
//     anybody had it, or whose top-up nobody can tell the end of: one new one
//     is asked for.
//   - It goes by an answer's `code`. An error names the route and the code, or
//     Node's own error code, and nothing else that the service or Node said:
//     that could hold an address or a key.
//   - A service that is down is asked no more: every further call of the same
//     client is blocked at once, for the same reason.

import { createHash } from 'node:crypto'
import { type ClientRequest, request as httpRequest } from 'node:http'
import { connect as tlsConnect } from 'node:tls'

import {
  asArray,
  asBoolean,
  asEither,
  asJSON,
  asMaybe,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString,
  asUnknown,
  asValue,
  type Cleaner
} from 'cleaners'

import type { RefusalCode } from '../fundPool/server'
import { Blocked, HarnessFault } from './errors'
import { remember } from './redact'

const SECONDS = 1000
const MINUTES = 60 * SECONDS

/** Runs something later, and answers its cancel. */
export type After = (ms: number, run: () => void) => () => void

export const realAfter: After = (ms, run) => {
  const timer = setTimeout(run, ms)
  return () => {
    clearTimeout(timer)
  }
}

export const realSleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

// The routes --------------------------------------------------------------

export type PoolRoute =
  | 'fund'
  | 'lease'
  | 'release'
  | 'recover'
  | 'budget'
  | 'record'

/** How long one request may take, in minutes: the README's times. */
const LIMIT_MINUTES: Record<PoolRoute, number> = {
  fund: 19,
  lease: 25,
  release: 30,
  recover: 50,
  budget: 2,
  record: 2
}
/** What each further currency adds to a `release`. */
const RELEASE_MORE_MINUTES = 20

/** Who asks. The ledger keeps it. */
export interface PoolRun {
  runId: string
  lane: string
  scenario: string
  surface: string
}

/**
 * A caller's own name for something, cut to what the service takes: 200
 * characters, and no half of one.
 */
export const labelOf = (text: string): string =>
  Array.from(text).slice(0, 200).join('')

export interface FundAsk extends PoolRun {
  /** The caller's own name for the payment, noted before it asks. */
  requestId: string
  currency: string
  address: string
  nativeAmount: string
}

export interface LeaseAsk extends PoolRun {
  requestId: string
  chain: string
  ttlMinutes: number
  /** The top-up's, only together. */
  currency?: string
  nativeAmount?: string
}

/** A key as `recover` takes it, with a wallet's raw keys or a lone WIF. */
export interface RecoverKey {
  name: string
  walletType: string
  privateKeys?: object
  wif?: string
}

export interface RecoverAsk extends PoolRun {
  folder: string
  keys: RecoverKey[]
}

export interface RecordAsk extends PoolRun {
  kind: 'send' | 'return' | 'swap' | 'topUp'
  currency: string
  nativeAmount: string
  txid: string
  feeNative: string
  /** What a swap gave, and only for one. */
  received?: { currency: string; nativeAmount: string }
}

// The answers, as far as the runner reads them:

const asPaid = asObject({
  id: asString,
  txid: asString,
  feeUsd: asNumber
})

const asLease = asObject({
  leaseId: asString,
  walletType: asString,
  address: asString,
  /** The wallet's private key, remembered for redaction already. */
  importText: asString,
  /** When the service takes the wallet back by itself. */
  expiresAt: asString,
  topUp: asEither(asNull, asPaid)
})

const asReleased = asObject({
  returned: asArray(
    asObject({
      txid: asString,
      feeUsd: asNumber
    })
  )
})

const asRecovery = asObject({
  results: asArray(
    asObject({
      name: asString,
      /** Any text: one that is not known deletes no key. */
      outcome: asString,
      reason: asOptional(asString),
      sent: asArray(
        asObject({
          currency: asString,
          nativeAmount: asString,
          txid: asString,
          feeNative: asString,
          feeUsd: asNumber
        })
      ),
      dust: asArray(
        asObject({
          currency: asString,
          nativeAmount: asEither(asString, asNull)
        })
      )
    })
  )
})

const asTotal = asObject({ remaining: asNumber })

const asBudget = asObject({
  day: asTotal,
  month: asTotal,
  balances: asArray(
    asObject({
      currency: asString,
      belowFloor: asEither(asBoolean, asNull)
    })
  ),
  ranToday: asArray(asObject({ lane: asString, surface: asString })),
  /** The payments whose end is not known. */
  unresolved: asArray(
    asObject({
      id: asString,
      currency: asString,
      nativeAmount: asString
    })
  ),
  engine: asObject({ state: asValue('ready', 'loading', 'unavailable') })
})

const asEntry = asObject({
  feeUsd: asNumber,
  spreadUsd: asNumber
})

export type Paid = ReturnType<typeof asPaid>
export type PoolLease = ReturnType<typeof asLease>
export type Returned = ReturnType<typeof asReleased>['returned']
export type Recovery = ReturnType<typeof asRecovery>
export type PoolBudget = ReturnType<typeof asBudget>

/** What became of a `record`. */
export type Recorded =
  | ({ state: 'entered' } & ReturnType<typeof asEntry>)
  /** The ledger had it. This answer does not tell its costs. */
  | { state: 'already recorded' }
  /** For good: the pool lacks the currency, or the cost is above a day's cap. */
  | { state: 'refused'; code: PoolCode }
  /** It may be an open payment of the pool's, which a person closes first. */
  | { state: 'waiting'; code: PoolCode; id?: string }

// The codes ---------------------------------------------------------------

export type PoolCode = RefusalCode | 'internal error'

/**
 * What the client does on a code: `busy`, `unavailable` and `lost` ask again,
 * `down` asks nothing any more, `blocked` and `fault` end the call, and `tell`
 * leaves it to the route's own function.
 */
type Rule = Wait | 'down' | 'blocked' | 'fault' | 'tell'
type Wait = 'busy' | 'unavailable' | 'lost'

const RULES: Record<PoolCode, Rule> = {
  'bad request': 'fault',
  'request id reused': 'fault',
  'bad key': 'down',
  'no route': 'fault',
  'unknown lease': 'fault',
  'already recorded': 'fault',
  'blocked: no free spend wallet': 'busy',
  'blocked: payment amount': 'blocked',
  'blocked: pool budget': 'blocked',
  'blocked: pool funds': 'blocked',
  'lease over': 'blocked',
  'wallet on hold': 'busy',
  'too large': 'fault',
  'refused by the engine': 'blocked',
  unresolved: 'blocked',
  busy: 'busy',
  'engine unavailable': 'unavailable',
  'ledger unavailable': 'down',
  'no price': 'busy',
  stopping: 'unavailable',
  'wallets loading': 'busy',
  'internal error': 'lost'
}

/** Where a route differs from that. */
const ROUTE_RULES: Partial<Record<PoolRoute, Partial<Record<PoolCode, Rule>>>> =
  {
    fund: { unresolved: 'busy' },
    lease: { unresolved: 'tell', 'lease over': 'tell' },
    // A call with this folder and other keys is still under way:
    recover: { 'request id reused': 'busy' },
    record: {
      'already recorded': 'tell',
      'bad request': 'tell',
      unresolved: 'tell'
    }
  }

/**
 * The pause before a question is asked again, how long after the first such
 * answer that may still begin, and whether the service is down after that.
 */
const ASKED_AGAIN: Record<
  Wait,
  { pauseMs: number; forMinutes: number; isDown: boolean }
> = {
  busy: { pauseMs: MINUTES, forMinutes: 15, isDown: false },
  unavailable: { pauseMs: MINUTES, forMinutes: 5, isDown: true },
  lost: { pauseMs: 10 * SECONDS, forMinutes: 5, isDown: true }
}

const asCode: Cleaner<PoolCode> = raw => {
  const code = asString(raw)
  if (!Object.hasOwn(RULES, code)) throw new TypeError('Expected a known code')
  return code as PoolCode
}
const asRefusal = asMaybe(
  asJSON(asObject({ code: asCode, id: asMaybe(asString) }))
)

// The errors --------------------------------------------------------------

/** What a call that failed can tell besides its words. */
export interface PoolFailure {
  route: PoolRoute
  /** The service's last code, when it gave one. */
  code?: PoolCode
  /** The payment that an `unresolved` is about. */
  id?: string
  /** Whether the client asks this service nothing any more. */
  isDown: boolean
  /**
   * Whether a payment that this call asked for may have been made. False only
   * when no request was written, or when each answer's code says that none
   * was.
   */
  mayHavePaid: boolean
}

export class PoolBlocked extends Blocked {
  constructor(message: string, readonly failure: PoolFailure) {
    super(message)
  }
}

export class PoolFault extends HarnessFault {
  constructor(message: string, readonly failure: PoolFailure) {
    super(message)
  }
}

/** The certificate is not the pinned one, so nothing was written. */
class WrongPin extends Error {}

/** A request that got no whole answer. */
class Lost extends Error {
  constructor(readonly why: string) {
    super(why)
  }
}

/** Why Node gave up on a connection: its code, since its words hold the address. */
const lossOf = (error: unknown): Lost => {
  if (error instanceof Lost) return error
  const { code } = error as { code?: unknown }
  return new Lost(
    typeof code === 'string' && /^\w+$/.test(code) ? code : 'connection failed'
  )
}

// The client --------------------------------------------------------------

export interface PoolOptions {
  /** An `https:` origin, as `poolUrlOf` answers it with its pin. */
  url: string
  pin: string
  /** The client key. */
  key: string
  now?: () => Date
  /** The pause before a question is asked again. */
  sleep?: (ms: number) => Promise<void>
  /** Runs something later, for a request's limit. */
  after?: After
}

/**
 * Called before each request of a call, a first one as well. It throws when
 * nobody waits for the answer any more: then nothing more is asked, and the
 * call ends with that error. What the service has already goes on there.
 */
export type GoOn = () => void

export interface PoolClient {
  /** Pays an address once for its `requestId`. */
  fund: (ask: FundAsk, goOn?: GoOn) => Promise<Paid>
  /**
   * Borrows a spend wallet. After a lease that is over, or an `unresolved`
   * top-up, it asks for one new lease, whose `requestId` is the first one's
   * with `-2`.
   */
  lease: (ask: LeaseAsk, goOn?: GoOn) => Promise<PoolLease>
  /** Gives a wallet back and waits until it is home, with this many currencies. */
  release: (leaseId: string, currencies?: number) => Promise<Returned>
  /**
   * Asks for that once and resolves when the request is written. The service
   * goes on with the return by itself, so nobody waits for the answer, and it
   * holds up neither the caller nor the end of the process.
   */
  beginRelease: (leaseId: string) => Promise<void>
  /** How many returns were begun so and have no answer yet. */
  openReturns: () => number
  recover: (ask: RecoverAsk, goOn?: GoOn) => Promise<Recovery>
  budget: (goOn?: GoOn) => Promise<PoolBudget>
  record: (ask: RecordAsk, goOn?: GoOn) => Promise<Recorded>
}

/** One question to the service, however often it is asked. */
interface Question {
  route: PoolRoute
  /** When each kind of answer came first. */
  since: Partial<Record<Wait, number>>
  mayHavePaid: boolean
  goOn?: GoOn
}

interface Refusal {
  code: PoolCode
  id?: string
}

type Told<T> = { body: T } | { refusal: Refusal }

/** Answers the client of one service. It connects to nothing yet. */
export function openPool(options: PoolOptions): PoolClient {
  const {
    pin,
    key,
    now = () => new Date(),
    sleep = realSleep,
    after = realAfter
  } = options
  const url = new URL(options.url)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const port = url.port === '' ? 443 : Number(url.port)
  remember([options.url, url.origin, url.host, url.hostname, pin, key])

  /** Why the service is asked no more. */
  let down: { reason: string; code?: PoolCode } | undefined
  let openReturns = 0

  /**
   * One request on a connection of its own. `onWritten` is told when the
   * request is about to be written, from when on it may have been heard, and
   * `onSent` when all of it was. That one is given a way to let go of the
   * request: it then has no limit, and does not keep the process alive.
   */
  const send = async (
    route: PoolRoute,
    body: object | undefined,
    minutes: number,
    onWritten: () => void,
    onSent: (letGo: () => void) => void = () => {}
  ): Promise<{ status: number; text: string }> =>
    await new Promise((resolve, reject) => {
      const socket = tlsConnect({
        host,
        port,
        minVersion: 'TLSv1.2',
        // The certificate is the service's own. Its pin is checked below:
        rejectUnauthorized: false
      })
      const cancel = after(minutes * MINUTES, () => {
        fail(new Lost(`no answer in ${minutes} minutes`))
      })
      const fail = (error: unknown): void => {
        cancel()
        reject(error instanceof WrongPin ? error : lossOf(error))
        socket.destroy()
      }
      socket.on('error', fail)
      socket.on('close', () => {
        fail(new Lost('connection closed'))
      })
      socket.once('secureConnect', () => {
        const spki = socket
          .getPeerX509Certificate()
          ?.publicKey.export({ type: 'spki', format: 'der' })
        const shown =
          spki == null
            ? undefined
            : `sha256//${createHash('sha256').update(spki).digest('base64')}`
        if (shown !== pin) {
          fail(new WrongPin())
          return
        }
        // Nothing passes while the service works, for up to 50 minutes:
        socket.setKeepAlive(true, MINUTES)
        let asked: ClientRequest
        try {
          asked = httpRequest({
            method: body == null ? 'GET' : 'POST',
            path: `/${route}`,
            host: url.hostname,
            port,
            headers: {
              authorization: `Bearer ${key}`,
              ...(body == null ? {} : { 'content-type': 'application/json' })
            },
            createConnection: () => socket
          })
        } catch (error) {
          fail(error)
          return
        }
        onWritten()
        asked.on('error', fail)
        asked.once('finish', () => {
          onSent(() => {
            cancel()
            socket.unref()
          })
        })
        asked.once('response', answer => {
          const parts: Buffer[] = []
          answer.on('data', (part: Buffer) => parts.push(part))
          answer.on('error', fail)
          answer.on('end', () => {
            cancel()
            resolve({
              status: answer.statusCode ?? 0,
              text: Buffer.concat(parts).toString('utf8')
            })
            socket.destroy()
          })
        })
        asked.end(body == null ? undefined : JSON.stringify(body))
      })
    })

  const goDown = (reason: string, code?: PoolCode): void => {
    down ??= { reason, code }
  }

  /** Throws for a service that is down. */
  const checkUp = ({ route, mayHavePaid }: Question): void => {
    if (down == null) return
    const { reason, code } = down
    throw new PoolBlocked(`the fund pool is down: ${reason}`, {
      route,
      code,
      mayHavePaid,
      isDown: true
    })
  }

  const blocked = (
    { route, mayHavePaid }: Question,
    { code, id }: Refusal,
    howLong = ''
  ): PoolBlocked =>
    new PoolBlocked(`the fund pool answered ${route}: ${code}${howLong}`, {
      route,
      code,
      id,
      mayHavePaid,
      isDown: false
    })

  const fault = (question: Question, why: string, code?: PoolCode): PoolFault =>
    new PoolFault(`the fund pool answered ${question.route}: ${why}`, {
      route: question.route,
      code,
      isDown: false,
      mayHavePaid: question.mayHavePaid
    })

  /** Pauses before a question is asked again, or throws when it no longer is. */
  const pause = async (
    question: Question,
    wait: Wait,
    why: string,
    refusal?: Refusal
  ): Promise<void> => {
    const { pauseMs, forMinutes, isDown } = ASKED_AGAIN[wait]
    const time = now().getTime()
    const first = (question.since[wait] ??= time)
    if (time + pauseMs > first + forMinutes * MINUTES) {
      if (isDown || refusal == null) {
        goDown(`${question.route}: ${why}`, refusal?.code)
        checkUp(question)
      } else {
        throw blocked(question, refusal, ` for ${forMinutes} minutes`)
      }
    }
    await sleep(pauseMs)
  }

  /** Asks until there is an answer that the route's own function can use. */
  const ask = async <T>(
    question: Question,
    body: object | undefined,
    asAnswer: Cleaner<T>,
    minutes = LIMIT_MINUTES[question.route]
  ): Promise<Told<T>> => {
    const { route } = question
    for (;;) {
      checkUp(question)
      question.goOn?.()
      let reply: { status: number; text: string }
      let isWritten = false
      try {
        reply = await send(route, body, minutes, () => {
          isWritten = true
        })
      } catch (error) {
        if (error instanceof WrongPin) {
          goDown('its certificate does not match the pin')
          continue
        }
        question.mayHavePaid ||= isWritten
        await pause(question, 'lost', lossOf(error).why)
        continue
      }

      const { status, text } = reply
      if (status === 200) {
        // A cleaner's own words quote what it refuses, so they go nowhere:
        const answer = asMaybe(asJSON(asAnswer))(text)
        if (answer != null) return { body: answer }
        question.mayHavePaid = true
        throw fault(question, 'something that does not fit')
      }

      const refusal = asRefusal(text)
      if (refusal == null) {
        question.mayHavePaid = true
        if (status !== 408 && status < 500) {
          throw fault(question, `status ${status} with no known code`)
        }
        await pause(question, 'lost', `status ${status}`)
        continue
      }
      const { code } = refusal
      // The service is there. Another loss begins a new wait:
      if (code !== 'internal error') question.since.lost = undefined
      question.mayHavePaid ||= [
        'internal error',
        'lease over',
        'unresolved'
      ].includes(code)
      const rule = ROUTE_RULES[route]?.[code] ?? RULES[code]
      // So is its engine, and it may be away again later. An `internal error`
      // says nothing of it:
      if (code !== 'internal error' && rule !== 'unavailable') {
        question.since.unavailable = undefined
      }
      switch (rule) {
        case 'tell':
          return { refusal }
        case 'down':
          goDown(`${route}: ${code}`, code)
          break
        case 'blocked':
          throw blocked(question, refusal)
        case 'fault':
          throw fault(question, code, code)
        default:
          await pause(question, rule, code, refusal)
      }
    }
  }

  const questionOf = (route: PoolRoute, goOn?: GoOn): Question => ({
    route,
    since: {},
    mayHavePaid: false,
    goOn
  })

  /** For a route whose every refusal ends the call. */
  const answerOf = async <T>(
    route: PoolRoute,
    body: object | undefined,
    asAnswer: Cleaner<T>,
    goOn?: GoOn,
    minutes?: number
  ): Promise<T> => {
    const question = questionOf(route, goOn)
    const told = await ask(question, body, asAnswer, minutes)
    if ('refusal' in told) throw blocked(question, told.refusal)
    return told.body
  }

  return {
    fund: async (body, goOn) => await answerOf('fund', body, asPaid, goOn),

    lease: async (body, goOn) => {
      const question = questionOf('lease', goOn)
      const answer: Cleaner<PoolLease> = raw => {
        // Before anything else can meet it:
        remember(asMaybe(asObject({ importText: asUnknown }))(raw)?.importText)
        return asLease(raw)
      }
      let told = await ask(question, body, answer)
      if ('refusal' in told && told.refusal.code === 'unresolved') {
        await sleep(ASKED_AGAIN.busy.pauseMs)
        told = await ask(question, body, answer)
      }
      if ('refusal' in told) {
        const again = { ...body, requestId: `${body.requestId}-2` }
        told = await ask(question, again, answer)
      }
      if ('refusal' in told) throw blocked(question, told.refusal)
      return told.body
    },

    release: async (leaseId, currencies = 1) => {
      const more = Math.max(0, currencies - 1) * RELEASE_MORE_MINUTES
      const minutes = LIMIT_MINUTES.release + more
      const body = { leaseId }
      return (await answerOf('release', body, asReleased, undefined, minutes))
        .returned
    },

    beginRelease: async leaseId => {
      const question = questionOf('release')
      checkUp(question)
      ++openReturns
      await new Promise<void>((resolve, reject) => {
        send(
          'release',
          { leaseId },
          LIMIT_MINUTES.release,
          () => {
            question.mayHavePaid = true
          },
          letGo => {
            letGo()
            resolve()
          }
        )
          .finally(() => {
            --openReturns
          })
          .then(
            () => {
              resolve()
            },
            // Of no effect once the request was written:
            reject
          )
      }).catch((error: unknown) => {
        if (error instanceof WrongPin) {
          goDown('its certificate does not match the pin')
          checkUp(question)
        }
        throw new PoolBlocked(
          `the fund pool did not take release: ${lossOf(error).why}`,
          {
            route: 'release',
            isDown: false,
            mayHavePaid: question.mayHavePaid
          }
        )
      })
    },

    openReturns: () => openReturns,

    recover: async (body, goOn) =>
      await answerOf('recover', body, asRecovery, goOn),

    budget: async goOn => await answerOf('budget', undefined, asBudget, goOn),

    record: async (body, goOn) => {
      const told = await ask(questionOf('record', goOn), body, asEntry)
      if ('body' in told) return { state: 'entered', ...told.body }
      const { code, id } = told.refusal
      if (code === 'already recorded') return { state: code }
      if (code === 'bad request') return { state: 'refused', code }
      return { state: 'waiting', code, id }
    }
  }
}
