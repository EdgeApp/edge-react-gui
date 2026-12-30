import { describe, expect, it } from '@jest/globals'

import { addressRequestLinkOf } from '../core/appLinks'
import type { EdgeE2eContext } from '../core/context'
import { CheckpointFailure } from '../core/result'
import type { AccessLine } from '../core/serverChecks'
import { makeFakeClock } from '../test/fakeClock'
import { fakeServerLog } from '../test/fakeControl'
import { commandFailure } from '../test/fakeDevice'
import { LOG_HOSTS } from '../test/fakeWebLog'
import {
  CONFIRM_REQUEST,
  giveAddresses,
  openAddressRequest,
  REQUEST_MS,
  requireAddresses,
  requireNoRequest,
  waitForBrowserInFront,
  waitForRequest
} from './addressRequest'

const ETHER = '0xAbC0000000000000000000000000000000000001'
const WALLETS = [
  { code: 'BTC', name: 'Paid Bitcoin', address: 'bc1mine' },
  { code: 'ETH', name: 'Paid Ether', address: ETHER }
]
const REQUEST = { codes: 'BTC-ETH_ETH', payer: 'E2E Shop' }

interface Bench {
  ctx: EdgeE2eContext
  links: string[]
  taps: string[]
  webLog: string[]
  /** The apps in front, one for each look; the last one stays. */
  fronts: Array<string | undefined>
  /** What the phone shows. */
  texts: string[]
  /** The ids no tap finds. */
  missing: string[]
  clock: ReturnType<typeof makeFakeClock>['clock']
}

function bench(): Bench {
  const links: string[] = []
  const taps: string[] = []
  const webLog: string[] = ['{}']
  const fronts: Bench['fronts'] = ['edge']
  const texts = [CONFIRM_REQUEST]
  const missing: string[] = []
  const device = {
    openLink: async ({ link }: { link: string }) => {
      links.push(link)
    },
    hierarchy: async () => ({ children: texts.map(text => ({ text })) }),
    tapOn: async ({ text, id }: { text?: string; id?: string }) => {
      taps.push(String(id ?? text))
      if (id != null && missing.includes(id)) throw commandFailure('not found')
    },
    waitForAnimationToEnd: async () => {},
    foregroundApp: async () => (fronts.length > 1 ? fronts.shift() : fronts[0])
  }
  const ctx = {
    device: () => device,
    platform: () => 'android',
    app: () => 'edge',
    stack: {
      hosts: LOG_HOSTS,
      control: { serverLog: fakeServerLog(() => webLog.join('\n')) }
    }
  } as unknown as EdgeE2eContext
  return {
    ctx,
    links,
    taps,
    webLog,
    fronts,
    texts,
    missing,
    clock: makeFakeClock().clock
  }
}

const asked = (method: string, uri: string): string =>
  JSON.stringify({ request: { host: 'info', method, uri, headers: {} } })

describe('openAddressRequest', () => {
  it("opens a link whose page is this request's own, on the stack", async () => {
    const b = bench()
    const first = await openAddressRequest(b.ctx, 'redir', REQUEST, 'phone')
    const second = await openAddressRequest(b.ctx, 'post', REQUEST, 'phone')
    expect(first.path).not.toBe(second.path)
    expect(first.since).toBe('{}'.length)
    const page = new URL(first.path, LOG_HOSTS.info).href
    expect(b.links[0]).toBe(addressRequestLinkOf({ ...REQUEST, redir: page }))
    expect(b.links[1]).toContain('&post=')
    expect(b.links[1]).not.toContain('redir=')
  })

  it("is the app's failure without its modal, by no step that Mason would picture", async () => {
    const b = bench()
    b.texts.splice(0)
    await expect(
      openAddressRequest(b.ctx, 'redir', REQUEST, 'phone', b.clock)
    ).rejects.toThrow(
      new CheckpointFailure(
        'The app did not ask "Confirm request?" within 30 s of the link'
      )
    )
    // The fake phone has no `assertVisible`, so none was sent.
  })
})

describe('giveAddresses', () => {
  it('says Yes, then picks each wallet in turn', async () => {
    const b = bench()
    await giveAddresses(b.ctx, WALLETS, 'phone')
    expect(b.taps).toEqual([
      '^Yes$',
      'walletPickerRow.Paid Bitcoin.BTC',
      'walletPickerRow.Paid Ether.ETH'
    ])
  })

  it('finds a wallet by its name below the search when its row has no id', async () => {
    const b = bench()
    b.missing.push('walletPickerRow.Paid Bitcoin.BTC')
    await giveAddresses(b.ctx, WALLETS.slice(0, 1), 'phone')
    expect(b.taps.at(-1)).toBe('Paid Bitcoin')
  })
})

describe('waitForRequest', () => {
  const request = { path: '/page', since: 0 }

  it("answers the page's first request, and no other page's", async () => {
    const b = bench()
    b.webLog.push(asked('GET', '/other?a=1'), asked('GET', '/page?a=1'))
    const line = await waitForRequest(b.ctx, request, 'GET', b.clock)
    expect(line.uri).toBe('/page?a=1')
    await expect(requireNoRequest(b.ctx, request)).rejects.toThrow(
      /asked for 1 times/
    )
  })

  it('counts no request from before the link was opened', async () => {
    const b = bench()
    b.webLog.push(asked('GET', '/page?old=1'))
    const since = b.webLog.join('\n').length
    await requireNoRequest(b.ctx, { path: '/page', since })
    b.webLog.push(asked('GET', '/page?new=1'))
    const line = await waitForRequest(
      b.ctx,
      { path: '/page', since },
      'GET',
      b.clock
    )
    expect(line.uri).toBe('/page?new=1')
  })

  it('fails on another method, and when none comes', async () => {
    const b = bench()
    await requireNoRequest(b.ctx, request)
    await expect(
      waitForRequest(b.ctx, request, 'GET', b.clock)
    ).rejects.toThrow(/Nothing asked for the request's page within 30 s/)
    expect(b.clock.now()).toBeGreaterThanOrEqual(REQUEST_MS)
    b.webLog.push(asked('GET', '/page'))
    await expect(
      waitForRequest(b.ctx, request, 'POST', b.clock)
    ).rejects.toThrow(/got a GET, not a POST/)
  })
})

describe('requireAddresses', () => {
  const line = (uri: string): AccessLine => ({
    host: 'info',
    method: 'GET',
    uri,
    userAgent: ''
  })
  const failure = (uri: string): string => {
    try {
      requireAddresses(line(uri), WALLETS)
      return ''
    } catch (error: unknown) {
      return String(error)
    }
  }

  it("accepts the wallets' own, an Ethereum one in any case", () => {
    expect(failure(`/p?BTC_BTC=bc1mine&ETH_ETH=${ETHER.toLowerCase()}`)).toBe(
      ''
    )
  })

  it('says what is wrong, quoting no address', () => {
    const wrong: Array<[string, string]> = [
      ['/p', 'no BTC address, no ETH address'],
      [`/p?BTC_BTC=BC1MINE&ETH_ETH=${ETHER}`, 'another BTC address'],
      ['/p?BTC_BTC=bc1mine&ETH_ETH=0x02', 'another ETH address'],
      [`/p?BTC_BTC=bc1mine&ETH_ETH=${ETHER}&LTC_LTC=l`, '1 more values']
    ]
    for (const [uri, said] of wrong) {
      expect(failure(uri)).toContain(said)
      expect(failure(uri)).not.toMatch(/0x|bc1/i)
    }
  })
})

describe('waitForBrowserInFront', () => {
  it('waits for an app that is not Edge', async () => {
    const b = bench()
    b.fronts.splice(0, 1, 'edge', undefined, 'browser')
    await waitForBrowserInFront(b.ctx, 'phone', b.clock)
    b.fronts.splice(0, 1, 'edge')
    await expect(
      waitForBrowserInFront(b.ctx, 'phone', b.clock)
    ).rejects.toThrow(/did not hand the page/)
  })
})
