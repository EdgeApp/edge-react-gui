import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { renderHook } from '@testing-library/react-native'
import { EventEmitter } from 'events'
import * as React from 'react'

import {
  UNSUPPORTED_WC_VERSION,
  useWalletConnect,
  walletConnectClient
} from '../../hooks/useWalletConnect'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'

// Jest cannot parse this module, and the hook only needs its side effects on
// a phone:
jest.mock('@walletconnect/react-native-compat', () => ({}))

const fakeState: FakeState = {
  core: { account: { currencyWallets: {}, watch: () => () => {} } }
}

const wrapper: React.FC<{ children: React.ReactNode }> = props => (
  <FakeProviders initialState={fakeState}>{props.children}</FakeProviders>
)

const TOPIC_A = 'ab'.repeat(32)
const TOPIC_B = 'cd'.repeat(32)

interface FakeProposal {
  id: number
  params: { id: number; pairingTopic?: string }
}

const makeUri = (topic: string): string =>
  `wc:${topic}@2?relay-protocol=irn&symKey=${'ef'.repeat(32)}`

const makeProposal = (id: number, pairingTopic?: string): FakeProposal => ({
  id,
  params: { id, pairingTopic }
})

describe('useWalletConnect initSession', () => {
  let events: EventEmitter
  let records: Map<number, { topic: string }>
  const pair = jest.fn<(opts: { uri: string }) => Promise<object>>()

  /** Records the topic a proposal arrives on, then emits it, as the client does. */
  const emitProposal = (
    proposal: FakeProposal,
    topic = proposal.params.pairingTopic
  ): void => {
    if (topic != null) records.set(proposal.id, { topic })
    events.emit('session_proposal', proposal)
  }
  const listenerCount = (): number => events.listenerCount('session_proposal')

  /**
   * Opens a link and lets the pending work run. The session is wrapped in an
   * object, so that awaiting this function does not await the session too.
   */
  const openLink = async (
    uri: string
  ): Promise<{ session: Promise<unknown> }> => {
    const { result } = renderHook(() => useWalletConnect(), { wrapper })
    const session = result.current.initSession(uri)
    // The test awaits this later. Until then, keep an early rejection from
    // being reported as unhandled:
    session.catch(() => {})
    await jest.advanceTimersByTimeAsync(0)
    return { session }
  }

  beforeEach(() => {
    events = new EventEmitter()
    records = new Map()
    pair.mockReset()
    pair.mockResolvedValue({})
    const client: unknown = Object.assign(events, {
      core: { history: { records }, pairing: { pair } }
    })
    walletConnectClient.client = client as typeof walletConnectClient.client
  })

  afterEach(() => {
    walletConnectClient.client = undefined
  })

  it('returns the proposal of the opened link when another arrives first', async () => {
    const own = makeProposal(2, TOPIC_A)
    const { session } = await openLink(makeUri(TOPIC_A))
    expect(pair).toHaveBeenCalledWith({
      uri: makeUri(TOPIC_A),
      activatePairing: true
    })

    emitProposal(makeProposal(1, TOPIC_B))
    emitProposal(own)

    expect(await session).toBe(own)
    expect(listenerCount()).toBe(0)
  })

  it('goes by the topic a proposal arrives on', async () => {
    const own = makeProposal(2, TOPIC_A)
    const { session } = await openLink(makeUri(TOPIC_A))

    emitProposal(makeProposal(1, TOPIC_A), TOPIC_B)
    emitProposal(own)

    expect(await session).toBe(own)
    expect(listenerCount()).toBe(0)
  })

  it('gives each of two links opened at once its own proposal', async () => {
    const proposalA = makeProposal(1, TOPIC_A)
    const proposalB = makeProposal(2, TOPIC_B)
    const { session: sessionA } = await openLink(makeUri(TOPIC_A))
    const { session: sessionB } = await openLink(makeUri(TOPIC_B))

    emitProposal(proposalB)
    emitProposal(proposalA)

    expect(await sessionA).toBe(proposalA)
    expect(await sessionB).toBe(proposalB)
    expect(listenerCount()).toBe(0)
  })

  it('returns a proposal that arrives while pairing', async () => {
    const own = makeProposal(1, TOPIC_A)
    pair.mockImplementation(async () => {
      emitProposal(own)
      return {}
    })
    const { session } = await openLink(makeUri(TOPIC_A))

    expect(await session).toBe(own)
    expect(listenerCount()).toBe(0)
  })

  it('times out when no proposal matches the opened link', async () => {
    const { session } = await openLink(makeUri(TOPIC_A))
    const onSettled = jest.fn()
    session.then(onSettled, onSettled)

    emitProposal(makeProposal(1, TOPIC_B))
    emitProposal(makeProposal(2))
    await jest.advanceTimersByTimeAsync(19999)
    expect(onSettled).not.toHaveBeenCalled()
    expect(listenerCount()).toBe(1)

    await jest.advanceTimersByTimeAsync(1)
    await expect(session).rejects.toThrow('Timeout of 20000ms exceeded')
    expect(listenerCount()).toBe(0)
  })

  it('rejects with the pairing error', async () => {
    const error = new Error('Pairing already exists')
    pair.mockRejectedValue(error)
    const { session } = await openLink(makeUri(TOPIC_A))

    await expect(session).rejects.toBe(error)
    expect(listenerCount()).toBe(0)
  })

  it('rejects a link that is not version 2', async () => {
    const { session } = await openLink(
      `wc:${TOPIC_A}@1?bridge=https%3A%2F%2Fexample.com&key=${'ef'.repeat(32)}`
    )

    await expect(session).rejects.toThrow(UNSUPPORTED_WC_VERSION)
    expect(pair).not.toHaveBeenCalled()
    expect(listenerCount()).toBe(0)
  })
})
