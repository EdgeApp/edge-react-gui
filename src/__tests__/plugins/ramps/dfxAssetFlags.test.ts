import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import { makeDfxLiveCheck } from '../../../plugins/ramps/dfx/dfxAssetFlags'
import {
  installFakeFetch,
  makeTextResponse
} from '../../../util/fake/fakeFetch'

const ASSETS_URL =
  'https://api.dfx.swiss/v1/asset?blockchains=Bitcoin,Ethereum,Arbitrum,Optimism,Polygon,Base,BinanceSmartChain,Monero,Solana,Tron,Zano,Firo'

// DFX's live flags, with a token on Ethereum flagged unlike its native ETH:
const ASSETS = [
  { name: 'BTC', blockchain: 'Bitcoin', buyable: true, sellable: true },
  { name: 'ETH', blockchain: 'Ethereum', buyable: true, sellable: false },
  { name: 'WBTC', blockchain: 'Ethereum', buyable: false, sellable: true },
  { name: 'ETH', blockchain: 'Arbitrum', buyable: false, sellable: false },
  { name: 'FIRO', blockchain: 'Firo', buyable: false, sellable: false }
]

let fakeFetch: ReturnType<typeof installFakeFetch>
let respond: () => Response | Promise<Response>
const realWarn = console.warn

beforeEach(() => {
  respond = () => makeTextResponse(200, ASSETS)
  console.warn = jest.fn()
  fakeFetch = installFakeFetch(async () => await respond())
})

afterEach(() => {
  fakeFetch.restore()
  console.warn = realWarn
  jest.useRealTimers()
})

describe('makeDfxLiveCheck', () => {
  it("passes the directions DFX flags for a chain's native asset", async () => {
    const isLive = makeDfxLiveCheck()

    expect(await isLive('bitcoin', 'buy')).toBe(true)
    expect(await isLive('bitcoin', 'sell')).toBe(true)
    expect(await isLive('ethereum', 'buy')).toBe(true)
    expect(await isLive('ethereum', 'sell')).toBe(false)
    expect(await isLive('arbitrum', 'buy')).toBe(false)
    expect(await isLive('zcoin', 'buy')).toBe(false)
    expect(await isLive('zcoin', 'sell')).toBe(false)
  })

  it('fails a chain whose native asset DFX does not list', async () => {
    const isLive = makeDfxLiveCheck()

    expect(await isLive('monero', 'buy')).toBe(false)
  })

  it('fails a chain Edge does not log in to DFX, without a request', async () => {
    const isLive = makeDfxLiveCheck()

    expect(await isLive('cardano', 'buy')).toBe(false)
    expect(fakeFetch.calls).toEqual([])
  })

  it('fetches the flags of every chain in one request', async () => {
    const isLive = makeDfxLiveCheck()

    await Promise.all([isLive('bitcoin', 'buy'), isLive('ethereum', 'sell')])
    await isLive('arbitrum', 'buy')

    expect(fakeFetch.calls.map(call => call.url)).toEqual([ASSETS_URL])
  })

  it('fetches the flags again once they are two minutes old', async () => {
    jest.useFakeTimers({ now: 0 })
    const isLive = makeDfxLiveCheck()

    await isLive('bitcoin', 'buy')
    jest.setSystemTime(2 * 60 * 1000 - 1)
    await isLive('bitcoin', 'buy')
    expect(fakeFetch.calls).toHaveLength(1)

    jest.setSystemTime(2 * 60 * 1000)
    await isLive('bitcoin', 'buy')
    expect(fakeFetch.calls).toHaveLength(2)
  })

  it.each([
    ['DFX fails', () => makeTextResponse(500, { message: 'Internal error' })],
    [
      'DFX blocks the country of the IP address',
      () =>
        makeTextResponse(403, {
          message: 'The country of IP address is not allowed'
        })
    ],
    ['DFX changes its asset list', () => makeTextResponse(200, [{}])]
  ])('passes when %s, and tries again next time', async (reason, failure) => {
    respond = failure
    const isLive = makeDfxLiveCheck()

    expect(await isLive('ethereum', 'sell')).toBe(true)

    respond = () => makeTextResponse(200, ASSETS)
    expect(await isLive('ethereum', 'sell')).toBe(false)
    expect(fakeFetch.calls).toHaveLength(2)
  })

  it('passes when DFX takes more than 5 seconds to answer', async () => {
    jest.useFakeTimers()
    respond = async () => await new Promise<Response>(() => {})
    const isLive = makeDfxLiveCheck()

    const check = isLive('ethereum', 'sell')
    await jest.advanceTimersByTimeAsync(5000)

    expect(await check).toBe(true)
  })

  it('uses flags that arrive after the timeout for later checks', async () => {
    jest.useFakeTimers()
    let answer: (response: Response) => void = () => {}
    respond = async () =>
      await new Promise<Response>(resolve => {
        answer = resolve
      })
    const isLive = makeDfxLiveCheck()

    const check = isLive('ethereum', 'sell')
    await jest.advanceTimersByTimeAsync(5000)
    expect(await check).toBe(true)

    answer(makeTextResponse(200, ASSETS))
    expect(await isLive('ethereum', 'sell')).toBe(false)
    expect(fakeFetch.calls).toHaveLength(1)
  })
})
