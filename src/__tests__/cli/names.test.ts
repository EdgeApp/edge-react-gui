import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { ethers } from 'ethers'

import {
  fioAddressCache,
  lookupEnsName,
  nameServiceOf,
  resolveName,
  setLookupEnsName
} from '../../cli/engine/routes/names'
import { makeFakeCurrencyConfig } from '../../util/fake/fakeCurrencyConfig'

interface ThrownEngineError extends Error {
  code: string
  status: number
}

async function codeOf(
  result: unknown
): Promise<{ code: string; message: string }> {
  try {
    await Promise.resolve(result)
  } catch (error) {
    const engineError = error as ThrownEngineError
    return { code: engineError.code, message: engineError.message }
  }
  throw new Error('expected a rejection')
}

const LTC = 'ltc-wallet-id'
const ETH = 'eth-wallet-id'
/** Wallets whose FIO chain code is not their currency code. */
const ARB = 'arb-wallet-id'
const BASE = 'base-wallet-id'
const OPT = 'opt-wallet-id'
const BSC = 'bsc-wallet-id'
/** A layer two the FIO table does not list. */
const ZKSYNC = 'zksync-wallet-id'
const USDC = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'

interface FakeAccount {
  account: any
  getConnectedPublicAddress: jest.Mock<
    (name: string, chainCode: string, tokenCode: string) => Promise<unknown>
  >
  resolveEnsName: jest.Mock<
    (name: string) => Promise<string | null | undefined>
  >
  parseUri: jest.Mock<
    (uri: string, currencyCode?: string) => Promise<{ publicAddress?: string }>
  >
}

function makeAccount(opts: {
  cacheText?: string | Error
  fioResult?: unknown
  fioError?: Error
  ensAddress?: string | null
  ensError?: Error
  parseError?: Error
  /** What the wallet's parser answers. Defaults to the text it was given. */
  parsed?: { publicAddress?: string }
  noFio?: boolean
}): FakeAccount {
  const getConnectedPublicAddress = jest.fn(
    async (name: string, chainCode: string, tokenCode: string) => {
      if (opts.fioError != null) throw opts.fioError
      return opts.fioResult
    }
  )
  const resolveEnsName = jest.fn(async (name: string) => {
    if (opts.ensError != null) throw opts.ensError
    return opts.ensAddress
  })
  const parseUri = jest.fn(async (uri: string, currencyCode?: string) => {
    if (opts.parseError != null) throw opts.parseError
    return opts.parsed ?? { publicAddress: uri }
  })
  const wallet = (pluginId: string, currencyCode: string): unknown => {
    const currencyConfig = makeFakeCurrencyConfig(
      { pluginId, currencyCode, displayName: pluginId },
      {
        [USDC]: {
          currencyCode: 'USDC',
          displayName: 'USD Coin',
          denominations: [{ multiplier: '1', name: 'USDC' }],
          networkLocation: undefined
        }
      }
    )
    return {
      currencyInfo: currencyConfig.currencyInfo,
      currencyConfig,
      parseUri
    }
  }
  const account = {
    disklet: {
      getText: jest.fn(async (path: string) => {
        if (opts.cacheText instanceof Error) throw opts.cacheText
        if (opts.cacheText == null) throw new Error('missing')
        return opts.cacheText
      })
    },
    currencyWallets: {
      [LTC]: wallet('litecoin', 'LTC'),
      [ETH]: wallet('ethereum', 'ETH'),
      [ARB]: wallet('arbitrum', 'ETH'),
      [BASE]: wallet('base', 'ETH'),
      [OPT]: wallet('optimism', 'ETH'),
      [BSC]: wallet('binancesmartchain', 'BNB'),
      [ZKSYNC]: wallet('zksync', 'ETH')
    },
    currencyConfig: {
      ...(opts.noFio === true
        ? {}
        : { fio: { otherMethods: { getConnectedPublicAddress } } }),
      ethereum: { otherMethods: { resolveEnsName } }
    }
  }
  return { account, getConnectedPublicAddress, resolveEnsName, parseUri }
}

const warn = jest.fn()

/** The body goes through the route's cleaner, as the server sends it. */
function makeCtx(account: unknown, body?: unknown): any {
  return {
    params: { sessionId: 'sess_test' },
    state: {
      logger: { warn },
      sessions: {
        get: () => ({ account }),
        touch: () => {}
      }
    },
    body: body == null ? undefined : resolveName.body?.(body),
    query: Object.assign(new URLSearchParams(), { valid: {} })
  }
}

describe('fio-address-cache', () => {
  it('returns the cached names, lowercased and sorted', async () => {
    const { account } = makeAccount({
      cacheText: JSON.stringify({
        addresses: { 'Paul@Edge': true, 'bob@edge': true, 'paul@edge': true }
      })
    })
    expect(await fioAddressCache.handler(makeCtx(account))).toEqual({
      names: ['bob@edge', 'paul@edge']
    })
  })

  it('leaves out a name that is switched off', async () => {
    const { account } = makeAccount({
      cacheText: JSON.stringify({
        addresses: { 'on@edge': true, 'off@edge': false, 'odd@edge': 'x' }
      })
    })
    expect(await fioAddressCache.handler(makeCtx(account))).toEqual({
      names: ['on@edge']
    })
  })

  it.each([
    ['missing', undefined],
    ['corrupt', '{not json'],
    ['null', 'null'],
    ['without addresses', '{"other":1}']
  ])('reads a file that is %s as empty', async (_label, cacheText) => {
    const { account } = makeAccount({ cacheText })
    expect(await fioAddressCache.handler(makeCtx(account))).toEqual({
      names: []
    })
  })
})

describe('response shapes', () => {
  it('match their documented cleaners', () => {
    const cache: any = fioAddressCache
    expect(cache.returns({ names: ['a@b'] })).toEqual({ names: ['a@b'] })
    expect(() => cache.returns({ names: 'a@b' })).toThrow('array')
    const resolve: any = resolveName
    expect(
      resolve.returns({
        name: 'a.eth',
        service: 'ens',
        address: '0x',
        reverseName: null
      }).reverseName
    ).toBeNull()
    expect(
      resolve.returns({
        name: 'a.eth',
        service: 'ens',
        address: '0x',
        reverseName: 'a.eth'
      }).reverseName
    ).toBe('a.eth')
    expect(() =>
      resolve.returns({ name: 'a.eth', service: 'ens', address: '0x' })
    ).toThrow('reverseName')
  })
})

describe('the default reverse lookup', () => {
  it("reuses one of ethers' mainnet default providers", async () => {
    const lookupAddress = jest.fn(async (address: string) => 'alice.eth')
    const spy = jest
      .spyOn(ethers, 'getDefaultProvider')
      .mockReturnValue({ lookupAddress } as any)
    expect(await lookupEnsName('0xabc')).toBe('alice.eth')
    expect(await lookupEnsName('0xdef')).toBe('alice.eth')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith('mainnet')
    expect(lookupAddress.mock.calls).toEqual([['0xabc'], ['0xdef']])
    spy.mockRestore()
  })
})

describe('nameServiceOf', () => {
  it('tells FIO, ENS and everything else apart by shape', () => {
    expect(nameServiceOf('paul@edge')).toBe('fio')
    expect(nameServiceOf('alice.eth')).toBe('ens')
    expect(nameServiceOf('alice.base.eth')).toBe('ens')
    expect(nameServiceOf('someone.cb.id')).toBeUndefined()
    expect(nameServiceOf('alice.com')).toBeUndefined()
    expect(nameServiceOf('eth')).toBeUndefined()
    expect(nameServiceOf('.eth')).toBeUndefined()
    expect(nameServiceOf('a@b@c')).toBeUndefined()
    expect(nameServiceOf('ltc1qsz6cr2hmatn9z92del82vf979ufdqhd2qdkndy')).toBe(
      undefined
    )
    expect(
      nameServiceOf('0x7e517ce6cfdb9b079f833a183fc374d06564d6dc')
    ).toBeUndefined()
  })
})

describe('resolve-name', () => {
  beforeEach(() => {
    setLookupEnsName(async () => null)
    warn.mockClear()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('resolves a FIO name for a chain asset', async () => {
    const { account, getConnectedPublicAddress } = makeAccount({
      fioResult: { public_address: 'MU1pcw' }
    })
    const result = await resolveName.handler(
      makeCtx(account, { walletId: LTC, name: ' Paul@Edge ' })
    )
    expect(getConnectedPublicAddress).toHaveBeenCalledWith(
      'paul@edge',
      'LTC',
      'LTC'
    )
    expect(result).toEqual({
      name: 'paul@edge',
      service: 'fio',
      address: 'MU1pcw',
      reverseName: null
    })
  })

  it('passes the token code for a token', async () => {
    const { account, getConnectedPublicAddress } = makeAccount({
      fioResult: { public_address: '0xabc' }
    })
    await resolveName.handler(
      makeCtx(account, { walletId: ETH, tokenId: USDC, name: 'paul@edge' })
    )
    expect(getConnectedPublicAddress).toHaveBeenCalledWith(
      'paul@edge',
      'ETH',
      'USDC'
    )
  })

  it.each([
    [ARB, 'ARB'],
    [BASE, 'BASE'],
    [OPT, 'OPT'],
    [BSC, 'BSC']
  ])('asks FIO about %s by its FIO chain code', async (walletId, code) => {
    const { account, getConnectedPublicAddress } = makeAccount({
      fioResult: { public_address: '0xabc' }
    })
    for (const tokenId of [undefined, USDC]) {
      await resolveName.handler(
        makeCtx(account, { walletId, tokenId, name: 'paul@edge' })
      )
    }
    expect(getConnectedPublicAddress.mock.calls).toEqual([
      ['paul@edge', code, code],
      ['paul@edge', code, 'USDC']
    ])
  })

  it('refuses a chain whose code FIO uses for another', async () => {
    const { account, getConnectedPublicAddress } = makeAccount({
      fioResult: { public_address: '0xabc' }
    })
    const err = await codeOf(
      resolveName.handler(
        makeCtx(account, { walletId: ZKSYNC, name: 'paul@edge' })
      )
    )
    expect(err).toEqual({
      code: 'BAD_REQUEST',
      message: 'zksync is not supported by FIO'
    })
    expect(getConnectedPublicAddress).not.toHaveBeenCalled()
  })

  it('reads the text "null" as the chain asset', async () => {
    const { account, getConnectedPublicAddress } = makeAccount({
      fioResult: { public_address: 'MU1pcw' }
    })
    await resolveName.handler(
      makeCtx(account, { walletId: LTC, tokenId: 'null', name: 'paul@edge' })
    )
    expect(getConnectedPublicAddress).toHaveBeenCalledWith(
      'paul@edge',
      'LTC',
      'LTC'
    )
  })

  it.each([
    ['WALLET_NOT_FOUND', { walletId: 'nope' }],
    ['AMBIGUOUS_WALLET_ID', { walletId: 'b' }],
    ['TOKEN_NOT_FOUND', { walletId: ETH, tokenId: 'nope' }]
  ])('answers %s before calling a plugin', async (code, body) => {
    const { account, getConnectedPublicAddress } = makeAccount({
      fioResult: { public_address: 'x' }
    })
    const err = await codeOf(
      resolveName.handler(makeCtx(account, { ...body, name: 'paul@edge' }))
    )
    expect(err.code).toBe(code)
    expect(resolveName.errors).toContain(code)
    expect(getConnectedPublicAddress).not.toHaveBeenCalled()
  })

  it('refuses a FIO name that reads like an address', async () => {
    const { account, getConnectedPublicAddress } = makeAccount({
      fioResult: { public_address: 'x' }
    })
    const err = await codeOf(
      resolveName.handler(
        makeCtx(account, {
          walletId: LTC,
          name: 'ltc1qsz6cr2hmatn9z92del82vf979ufdqhd2qdkndy@thorchain'
        })
      )
    )
    expect(err.code).toBe('BAD_REQUEST')
    expect(err.message).toContain('reads like an address')
    expect(getConnectedPublicAddress).not.toHaveBeenCalled()
  })

  it('says so when the FIO plugin is off', async () => {
    const { account } = makeAccount({ noFio: true })
    const err = await codeOf(
      resolveName.handler(makeCtx(account, { walletId: LTC, name: 'x@y' }))
    )
    expect(err.code).toBe('BAD_REQUEST')
    expect(err.message).toContain('`fio` plugin')
  })

  it('follows a FIO name linked to an ENS name', async () => {
    const { account, resolveEnsName, parseUri } = makeAccount({
      fioResult: { public_address: 'Bob.eth' },
      ensAddress: '0xb0b'
    })
    const result = await resolveName.handler(
      makeCtx(account, { walletId: ETH, name: 'bob@edge' })
    )
    expect(resolveEnsName).toHaveBeenCalledWith('bob.eth')
    expect(parseUri).toHaveBeenCalledWith('0xb0b', 'ETH')
    expect(result).toEqual({
      name: 'bob@edge',
      service: 'fio',
      address: '0xb0b',
      reverseName: null
    })
  })

  it('refuses an address the wallet cannot parse', async () => {
    const parseError = new Error('InvalidPublicAddressError')
    const fio = makeAccount({
      fioResult: { public_address: 'bob.eth' },
      parseError
    })
    const linked = await codeOf(
      resolveName.handler(makeCtx(fio.account, { walletId: LTC, name: 'x@y' }))
    )
    expect(linked).toEqual({
      code: 'NOT_FOUND',
      message:
        'x@y is linked to something that is not a LTC address on litecoin'
    })
    expect(fio.resolveEnsName).not.toHaveBeenCalled()

    const ens = makeAccount({ ensAddress: '0xabc', parseError })
    const direct = await codeOf(
      resolveName.handler(
        makeCtx(ens.account, { walletId: ETH, name: 'alice.eth' })
      )
    )
    expect(direct.code).toBe('NOT_FOUND')
  })

  it.each([
    ['no', {}],
    ['an empty', { publicAddress: '' }]
  ])('refuses a name whose parsed text has %s address', async (_l, parsed) => {
    const fio = makeAccount({ fioResult: { public_address: 'pay:' }, parsed })
    expect(
      await codeOf(
        resolveName.handler(
          makeCtx(fio.account, { walletId: LTC, name: 'x@y' })
        )
      )
    ).toEqual({
      code: 'NOT_FOUND',
      message:
        'x@y is linked to something that is not a LTC address on litecoin'
    })

    const ens = makeAccount({ ensAddress: '0xabc', parsed })
    expect(
      await codeOf(
        resolveName.handler(
          makeCtx(ens.account, { walletId: ETH, name: 'alice.eth' })
        )
      )
    ).toEqual({
      code: 'NOT_FOUND',
      message: 'alice.eth has no ETH address on ethereum'
    })
  })

  it.each([null, undefined, ''])(
    'refuses a FIO name linked to an ENS name whose address is %p',
    async ensAddress => {
      const { account, resolveEnsName, parseUri } = makeAccount({
        fioResult: { public_address: 'bob.eth' },
        ensAddress
      })
      expect(
        await codeOf(
          resolveName.handler(
            makeCtx(account, { walletId: ETH, name: 'bob@edge' })
          )
        )
      ).toEqual({
        code: 'NOT_FOUND',
        message: 'bob@edge has no ETH address on ethereum'
      })
      expect(resolveEnsName).toHaveBeenCalledWith('bob.eth')
      expect(parseUri).not.toHaveBeenCalled()
    }
  )

  it('does not blame the address when its check cannot connect', async () => {
    const { account } = makeAccount({
      fioResult: { public_address: 'MU1pcw' },
      parseError: new Error('fetch failed')
    })
    await expect(
      resolveName.handler(makeCtx(account, { walletId: LTC, name: 'x@y' }))
    ).rejects.toThrow('fetch failed')
  })

  it.each([
    ['INVALID_FIO_ADDRESS', 'BAD_REQUEST', 'x@y is not a valid FIO name'],
    [
      'FIO_ADDRESS_IS_NOT_EXIST',
      'NOT_FOUND',
      'x@y is not a registered FIO name'
    ],
    [
      'FIO_ADDRESS_IS_NOT_LINKED',
      'NOT_FOUND',
      'x@y has no LTC address on litecoin'
    ]
  ])('maps the FIO error label %s', async (labelCode, code, message) => {
    const { account } = makeAccount({
      fioError: Object.assign(new Error('fio'), { labelCode })
    })
    const err = await codeOf(
      resolveName.handler(makeCtx(account, { walletId: LTC, name: 'x@y' }))
    )
    expect(err).toEqual({ code, message })
  })

  it('passes other FIO failures through', async () => {
    const { account } = makeAccount({ fioError: new Error('network down') })
    await expect(
      resolveName.handler(makeCtx(account, { walletId: LTC, name: 'x@y' }))
    ).rejects.toThrow('network down')
  })

  it('treats an empty or zero FIO address as not found', async () => {
    for (const fioResult of [{ public_address: '0' }, {}]) {
      const { account } = makeAccount({ fioResult })
      const err = await codeOf(
        resolveName.handler(makeCtx(account, { walletId: LTC, name: 'x@y' }))
      )
      expect(err).toEqual({
        code: 'NOT_FOUND',
        message: 'x@y has no LTC address on litecoin'
      })
    }
  })

  it('does not take a malformed FIO reply for an answer', async () => {
    for (const fioResult of [undefined, { public_address: 5 }]) {
      const { account } = makeAccount({ fioResult })
      await expect(
        resolveName.handler(makeCtx(account, { walletId: LTC, name: 'x@y' }))
      ).rejects.toThrow(TypeError)
    }
  })

  it('resolves an ENS name with a matching primary name', async () => {
    const { account, resolveEnsName } = makeAccount({ ensAddress: '0xAbC' })
    setLookupEnsName(async address => 'Alice.eth')
    const result = await resolveName.handler(
      makeCtx(account, { walletId: ETH, name: 'alice.eth' })
    )
    expect(resolveEnsName).toHaveBeenCalledWith('alice.eth')
    expect(result).toEqual({
      name: 'alice.eth',
      service: 'ens',
      address: '0xAbC',
      reverseName: 'alice.eth'
    })
  })

  it('reports a different or absent primary name', async () => {
    const { account } = makeAccount({ ensAddress: '0xabc' })
    setLookupEnsName(async () => 'bob.eth')
    const other = (await resolveName.handler(
      makeCtx(account, { walletId: ETH, name: 'alice.base.eth' })
    )) as { reverseName: string | null }
    expect(other.reverseName).toBe('bob.eth')

    setLookupEnsName(async () => null)
    const none = (await resolveName.handler(
      makeCtx(account, { walletId: ETH, name: 'alice.base.eth' })
    )) as { reverseName: string | null }
    expect(none.reverseName).toBeNull()
  })

  it('answers without a primary name when that lookup fails', async () => {
    const { account } = makeAccount({ ensAddress: '0xabc' })
    setLookupEnsName(async () => {
      throw Object.assign(new Error('quorum (url="https://node/key")'), {
        reason: 'failed to meet quorum'
      })
    })
    expect(
      await resolveName.handler(
        makeCtx(account, { walletId: ETH, name: 'alice.eth' })
      )
    ).toEqual({
      name: 'alice.eth',
      service: 'ens',
      address: '0xabc',
      reverseName: null
    })
    expect(warn.mock.calls).toEqual([
      ['Reverse ENS lookup failed', { message: 'failed to meet quorum' }]
    ])
  })

  it('answers without a primary name when that lookup stalls', async () => {
    jest.useFakeTimers()
    const { account } = makeAccount({ ensAddress: '0xabc' })
    let failLate: (error: Error) => void = () => {}
    setLookupEnsName(
      async () =>
        await new Promise((resolve, reject) => {
          failLate = reject
        })
    )
    const onUnhandled = jest.fn()
    process.on('unhandledRejection', onUnhandled)
    try {
      const settled = jest.fn()
      const result = Promise.resolve(
        resolveName.handler(
          makeCtx(account, { walletId: ETH, name: 'alice.eth' })
        )
      )
      result.then(settled, settled)

      await jest.advanceTimersByTimeAsync(4999)
      expect(settled).not.toHaveBeenCalled()
      await jest.advanceTimersByTimeAsync(1)
      expect(settled).toHaveBeenCalledTimes(1)
      expect(await result).toEqual({
        name: 'alice.eth',
        service: 'ens',
        address: '0xabc',
        reverseName: null
      })
      expect(warn.mock.calls).toEqual([
        ['Reverse ENS lookup failed', { message: 'no answer within 5000ms' }]
      ])

      // Node reports an unhandled rejection only after a real turn of the loop:
      jest.useRealTimers()
      failLate(new Error('late'))
      await new Promise(resolve => setImmediate(resolve))
      expect(onUnhandled).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('leaves no timer behind when the primary name arrives', async () => {
    jest.useFakeTimers()
    const { account } = makeAccount({ ensAddress: '0xabc' })
    setLookupEnsName(async () => 'alice.eth')
    await resolveName.handler(
      makeCtx(account, { walletId: ETH, name: 'alice.eth' })
    )
    expect(jest.getTimerCount()).toBe(0)
  })

  it('passes a failed ENS lookup through', async () => {
    const { account } = makeAccount({ ensError: new Error('node down') })
    await expect(
      resolveName.handler(
        makeCtx(account, { walletId: ETH, name: 'alice.eth' })
      )
    ).rejects.toThrow('node down')
  })

  it('treats an unregistered ENS name as not found', async () => {
    const { account } = makeAccount({ ensAddress: null })
    const err = await codeOf(
      resolveName.handler(makeCtx(account, { walletId: ETH, name: 'no.eth' }))
    )
    expect(err.code).toBe('NOT_FOUND')
  })

  it('refuses ENS on a non-Ethereum wallet before calling a plugin', async () => {
    const { account, resolveEnsName } = makeAccount({ ensAddress: '0xabc' })
    const err = await codeOf(
      resolveName.handler(
        makeCtx(account, { walletId: LTC, name: 'alice.eth' })
      )
    )
    expect(err).toEqual({
      code: 'BAD_REQUEST',
      message: 'ENS names pay Ethereum wallets only'
    })
    expect(resolveEnsName).not.toHaveBeenCalled()
  })

  it('refuses addresses and other names before calling a plugin', async () => {
    const { account, getConnectedPublicAddress, resolveEnsName } = makeAccount({
      fioResult: { public_address: 'x' },
      ensAddress: '0x1'
    })
    for (const name of [
      'ltc1qsz6cr2hmatn9z92del82vf979ufdqhd2qdkndy',
      '0x7e517ce6cfdb9b079f833a183fc374d06564d6dc',
      'someone.cb.id',
      'alice.com',
      'alice'
    ]) {
      const err = await codeOf(
        resolveName.handler(makeCtx(account, { walletId: ETH, name }))
      )
      expect(err.code).toBe('BAD_REQUEST')
    }
    expect(getConnectedPublicAddress).not.toHaveBeenCalled()
    expect(resolveEnsName).not.toHaveBeenCalled()
  })
})
