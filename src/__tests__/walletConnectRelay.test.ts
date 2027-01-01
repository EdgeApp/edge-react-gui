/**
 * The first WalletConnect link opened after the app has been idle has to
 * bring its message, on one relay socket. These tests run the installed
 * `@walletconnect/core` against a stand-in relay, with no network.
 *
 * Why package.json pins an exact version: from core 2.13 (web3wallet 1.12) the
 * library opens extra sockets and can lose the proposal when a link arrives
 * during a reconnect, and from core 2.15 (web3wallet 1.14) one failed request
 * for a verification key holds back every later message until the app restarts.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import type * as WalletConnectCore from '@walletconnect/core'
import type { CoreTypes } from '@walletconnect/types'

import { snooze } from '../util/utils'

// The library's timers run in real time, and loading it takes several seconds
// on a busy machine:
jest.useRealTimers()
jest.setTimeout(30000)

const OPEN_MS = 5
const SLOW_OPEN_MS = 200
const REPLY_MS = 5

/**
 * Longer than the library's 1 s wait before it reconnects, and shorter than its
 * 10 s idle timer, whose close must not overlap the one after each test.
 */
const WAIT_MS = 7000

/** Longer than the library's 10 s idle timer. */
const IDLE_WAIT_MS = 15000

/** Time for a second message or socket to show up, if there is one. */
const SETTLE_MS = 300

const PAIRING_TOPIC = 'ab'.repeat(32)
const PAIRING_URI = `wc:${PAIRING_TOPIC}@2?relay-protocol=irn&symKey=${'cd'.repeat(
  32
)}`
const STORED_TOPIC = '12'.repeat(32)
const OTHER_TOPIC = '34'.repeat(32)

/** Where the library keeps the topics it subscribes to again on a connect. */
const SUBSCRIPTIONS_KEY = 'wc@2:core:0.3//subscription'

const OPEN = 1
const CLOSED = 3

interface RelayRequest {
  id: string
  method?: string
  params: { topic: string; topics: string[]; message: string }
}

/**
 * A stand-in for the relay's end of a WebSocket. It answers every request. A
 * single `irn_subscribe` also brings one message on its topic, on the same
 * socket. A batch, which the library sends to subscribe again after a connect,
 * brings none, so every message in these tests comes from the link.
 */
class StandInSocket {
  static sockets: StandInSocket[] = []
  static openMs = OPEN_MS

  static get openSockets(): StandInSocket[] {
    return StandInSocket.sockets.filter(socket => socket.readyState === OPEN)
  }

  readyState = 0
  /** The messages published on this socket. */
  published: string[] = []
  onopen?: (event: object) => void
  onmessage?: (event: { data: string }) => void
  onclose?: (event: { code: number }) => void

  constructor() {
    StandInSocket.sockets.push(this)
    setTimeout(() => {
      if (this.readyState === CLOSED) return
      this.readyState = OPEN
      this.onopen?.({})
    }, StandInSocket.openMs)
  }

  send(data: string): void {
    const { id, method, params }: RelayRequest = JSON.parse(data)
    // The library's own answers to the relay's messages have no method:
    if (method == null) return
    if (method === 'irn_publish') this.published.push(params.message)
    setTimeout(() => {
      if (method === 'irn_batchSubscribe') {
        this.receive({ id, result: params.topics.map(topic => `id-${topic}`) })
        return
      }
      if (method !== 'irn_subscribe') {
        this.receive({ id, result: true })
        return
      }
      this.receive({ id, result: `id-${params.topic}` })
      this.receive({
        id: `${id}1`,
        method: 'irn_subscription',
        params: {
          id: `id-${params.topic}`,
          data: {
            topic: params.topic,
            message: 'proposal',
            publishedAt: 1,
            tag: 1100
          }
        }
      })
    }, REPLY_MS)
  }

  close(): void {
    if (this.readyState === CLOSED) return
    this.readyState = CLOSED
    setTimeout(() => this.onclose?.({ code: 1000 }), 1)
  }

  private receive(payload: object): void {
    if (this.readyState !== OPEN) return
    this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', ...payload }) })
  }
}

type Core = InstanceType<typeof WalletConnectCore.Core>

const waitUntil = async (
  what: string,
  check: () => boolean,
  waitMs: number = WAIT_MS
): Promise<void> => {
  const end = Date.now() + waitMs
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await snooze(5)
  }
}

/** The library's storage, in memory. */
const makeStorage = (
  initial: Record<string, unknown>
): NonNullable<CoreTypes.Options['storage']> => {
  const items = new Map<string, any>(Object.entries(initial))
  return {
    getKeys: async () => [...items.keys()],
    getEntries: async () => [...items.entries()],
    getItem: async key => items.get(key),
    setItem: async (key, value) => {
      items.set(key, value)
    },
    removeItem: async key => {
      items.delete(key)
    }
  }
}

describe('WalletConnect relay', () => {
  const originalWebSocket = global.WebSocket
  const originalSetTimeout = global.setTimeout
  const timers: Array<ReturnType<typeof setTimeout>> = []
  let library: typeof WalletConnectCore
  let core: Core | undefined

  const startCore = async (
    storage: Record<string, unknown> = {}
  ): Promise<{ core: Core; messages: string[] }> => {
    const started = new library.Core({
      projectId: 'test',
      logger: 'silent',
      storage: makeStorage(storage)
    })
    core = started
    const messages: string[] = []
    started.relayer.on('relayer_message', (event: { topic: string }) => {
      messages.push(event.topic)
    })
    await started.start()
    return { core: started, messages }
  }

  beforeAll(() => {
    // The library never clears its 10 s idle timer, which would outlive the
    // tests and hold Jest open:
    jest.spyOn(global, 'setTimeout').mockImplementation(((
      ...args: Parameters<typeof setTimeout>
    ) => {
      const timer = originalSetTimeout(...args)
      timers.push(timer)
      return timer
    }) as typeof setTimeout)

    // The library picks its socket class while it loads:
    global.WebSocket = StandInSocket as unknown as typeof WebSocket
    library = jest.requireActual<typeof WalletConnectCore>(
      '@walletconnect/core'
    )
  })

  afterEach(async () => {
    const stopping = core
    core = undefined
    // The close throws when the core failed to start, so it comes last:
    stopping?.heartbeat.stop()
    try {
      await stopping?.relayer.transportClose()
    } finally {
      StandInSocket.sockets = []
      StandInSocket.openMs = OPEN_MS
    }
  })

  afterAll(() => {
    for (const timer of timers) clearTimeout(timer)
    jest.restoreAllMocks()
    global.WebSocket = originalWebSocket
  })

  it('brings the message of the first link after idling', async () => {
    const { core, messages } = await startCore()
    expect(StandInSocket.openSockets).toHaveLength(1)

    // What the library's own timer does 10 s after it starts with no topics:
    await core.relayer.transportClose()
    core.relayer.transportExplicitlyClosed = false
    expect(StandInSocket.openSockets).toHaveLength(0)

    await core.pairing.pair({ uri: PAIRING_URI })
    await waitUntil('the message', () => messages.length > 0)
    await snooze(SETTLE_MS)
    expect(messages).toEqual([PAIRING_TOPIC])
    expect(StandInSocket.openSockets).toHaveLength(1)
  })

  it("brings the message after the library's own idle timer closes the socket", async () => {
    const { core, messages } = await startCore()
    expect(StandInSocket.openSockets).toHaveLength(1)

    await waitUntil(
      'the idle close',
      () => StandInSocket.openSockets.length === 0,
      IDLE_WAIT_MS
    )
    await snooze(SETTLE_MS)
    expect(StandInSocket.openSockets).toHaveLength(0)

    await core.pairing.pair({ uri: PAIRING_URI })
    await waitUntil('the message', () => messages.length > 0)
    await snooze(SETTLE_MS)
    expect(messages).toEqual([PAIRING_TOPIC])
    expect(StandInSocket.openSockets).toHaveLength(1)
  })

  it('pairs on the socket that is already open', async () => {
    const { core, messages } = await startCore()
    const [socket] = StandInSocket.openSockets
    expect(StandInSocket.openSockets).toEqual([socket])

    await core.pairing.pair({ uri: PAIRING_URI })
    await waitUntil('the message', () => messages.length > 0)
    await snooze(SETTLE_MS)
    expect(messages).toEqual([PAIRING_TOPIC])
    expect(StandInSocket.sockets).toEqual([socket])
  })

  it('shares one socket between all requests made during a reconnect', async () => {
    StandInSocket.openMs = SLOW_OPEN_MS
    const { core, messages } = await startCore({
      [SUBSCRIPTIONS_KEY]: [
        { id: 'stored', topic: STORED_TOPIC, relay: { protocol: 'irn' } }
      ]
    })
    await waitUntil('the stored topic', () =>
      core.relayer.subscriber.topics.includes(STORED_TOPIC)
    )

    expect(StandInSocket.openSockets).toHaveLength(1)
    const [dropped] = StandInSocket.openSockets
    dropped.close()
    await waitUntil('the reconnect', () => StandInSocket.sockets.length > 1)
    expect(StandInSocket.openSockets).toHaveLength(0)

    await Promise.all([
      core.pairing.pair({ uri: PAIRING_URI }),
      core.relayer.publish(OTHER_TOPIC, 'first'),
      core.relayer.publish(OTHER_TOPIC, 'second')
    ])
    await waitUntil('the message', () => messages.length > 0)
    await snooze(SLOW_OPEN_MS + SETTLE_MS)
    expect(messages).toEqual([PAIRING_TOPIC])
    expect(StandInSocket.openSockets).toHaveLength(1)

    // The library resolves a publish that failed, so look at what arrived:
    const [open] = StandInSocket.openSockets
    expect([...open.published].sort()).toEqual(['first', 'second'])
    expect(dropped.published).toEqual([])
  })
})
