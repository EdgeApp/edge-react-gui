import { describe, expect, it } from '@jest/globals'
import type { EdgeAccount, EdgeDisplayKeyPart } from 'edge-core-js'

import {
  displayKey,
  getDisplayPrivateKey,
  getDisplayPrivateKeyParts,
  getDisplayPublicKey,
  getDisplayPublicKeyParts
} from '../../cli/engine/routes/keys'
import { makeFakeWalletAccount } from '../../util/fake/fakeDisklet'

const account = (loaded: string[]): EdgeAccount =>
  makeFakeWalletAccount({ allKeys: loaded })

/**
 * A display key the plugin cannot produce is not an engine fault.
 *
 * Core asks the currency tools for the display form and, for a plugin whose
 * tools do not implement it, falls back to `waitForCurrencyEngine` — which
 * needs a running engine, and core builds those from `activeWalletIds`. On an
 * archived wallet that throws a plain `Error` reading `Wallet id … does not
 * exist in this account`, which would otherwise become `500 INTERNAL_ERROR`:
 * a knowable condition, on a route whose own resolver has just found the
 * wallet in `allKeys`, answering a caller who is usually recovering keys.
 */
describe('displayKey', () => {
  it('returns what the plugin produced', async () => {
    expect(
      await displayKey(account(['w1']), 'w1', async () => 'seed words here')
    ).toBe('seed words here')
  })

  it('says the wallet is not running when it is not loaded', async () => {
    const failed = displayKey(account([]), 'w1', async () => {
      throw new Error('Wallet id w1 does not exist in this account')
    })
    await expect(failed).rejects.toMatchObject({
      code: 'WALLET_NOT_RUNNING',
      status: 409
    })
    // And says what to do instead, because the raw routes do work.
    await expect(failed).rejects.toThrow(/get-raw-private-key/)
  })

  it('carries the plugin’s own message into the substitution', async () => {
    // The guard narrows which arm this is, not what went wrong inside it.
    // The substitution happens before the request sink, so a dropped cause
    // would be gone from `engine-<profile>.log` as well as from the response,
    // on the routes a caller reaches when they are already in trouble.
    await expect(
      displayKey(account([]), 'w1', async () => {
        throw new Error('Wallet id w1 does not exist in this account')
      })
    ).rejects.toThrow(/The plugin said: Wallet id w1 does not exist/)
  })

  it('does not rewrite a failure from a wallet that is running', async () => {
    // A plugin that threw for its own reasons is still a fault, and
    // relabelling it would hide the only description of what went wrong.
    const failed = displayKey(account(['w1']), 'w1', async () => {
      throw new Error('the plugin exploded')
    })
    await expect(failed).rejects.toThrow('the plugin exploded')
  })

  it('answers while archived for a plugin whose tools implement it', async () => {
    // The reason this cannot be a pre-check on `currencyWallets`: core only
    // needs an engine where the tools do not provide the display form.
    expect(
      await displayKey(account([]), 'w1', async () => 'from the tools')
    ).toBe('from the tools')
  })
})

/**
 * The routes themselves: the prefix is resolved before core sees it, and
 * core's answer goes under the documented field.
 */
describe('the display key routes', () => {
  const WALLET_ID = 'wallet-1'
  const PARTS: EdgeDisplayKeyPart[] = [
    { name: 'mnemonic', value: 'seed words here', secret: true },
    { name: 'aNameThisAppNeverSaw', value: "m/44'/60'", secret: false }
  ]

  /** A context whose account holds one wallet and the given core methods. */
  const makeCtx = (
    methods: Partial<EdgeAccount>,
    loaded: string[] = [WALLET_ID]
  ): any => ({
    params: { sessionId: 's1' },
    query: { valid: { walletId: 'wal' } },
    state: {
      sessions: {
        get: () => ({
          lastActivityAt: 0,
          account: {
            ...makeFakeWalletAccount({ allKeys: [WALLET_ID], loaded }),
            ...methods
          }
        })
      }
    }
  })

  const PARTS_ROUTES = [
    {
      method: 'getDisplayPrivateKeyParts',
      route: getDisplayPrivateKeyParts
    },
    { method: 'getDisplayPublicKeyParts', route: getDisplayPublicKeyParts }
  ] as const

  it.each(PARTS_ROUTES)(
    'answers $method just as core gave it',
    async ({ method, route }) => {
      const asked: string[] = []
      const ctx = makeCtx({
        [method]: async (walletId: string) => {
          asked.push(walletId)
          return PARTS
        }
      })
      expect(await route.handler(ctx)).toStrictEqual({ parts: PARTS })
      expect(asked).toStrictEqual([WALLET_ID])
    }
  )

  it.each(PARTS_ROUTES)(
    'says the wallet is not running when $method needs an engine',
    async ({ method, route }) => {
      const ctx = makeCtx(
        {
          [method]: async () => {
            throw new Error('Wallet id wallet-1 does not exist in this account')
          }
        },
        []
      )
      await expect(route.handler(ctx)).rejects.toMatchObject({
        code: 'WALLET_NOT_RUNNING',
        status: 409
      })
    }
  )

  it('answers each string form under `key`', async () => {
    const ctx = makeCtx({
      getDisplayPrivateKey: async walletId => `private ${walletId}`,
      getDisplayPublicKey: async walletId => `public ${walletId}`
    })
    expect(await getDisplayPrivateKey.handler(ctx)).toStrictEqual({
      key: 'private wallet-1'
    })
    expect(await getDisplayPublicKey.handler(ctx)).toStrictEqual({
      key: 'public wallet-1'
    })
  })
})
