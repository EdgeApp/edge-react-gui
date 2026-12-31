/**
 * The fixtures the shared GUI/CLI suites read and write files with.
 *
 * One copy of "an account whose disklet returns this text" and "a bitcoin
 * wallet with one denomination", with one absent-file sentinel, so a change
 * to what counts as an absent file reaches every suite that uses them.
 *
 * The denominations and the token map are here with them because the same
 * suites need both halves: a wallet to read a threshold from and a config
 * to look a denomination up in. The `currencyConfig` inside comes from the
 * GUI's own `makeFakeCurrencyConfig`.
 */
import type {
  EdgeAccount,
  EdgeCurrencyWallet,
  EdgeTokenMap
} from 'edge-core-js'

import { makeFakeCurrencyConfig } from './fakeCurrencyConfig'

/**
 * The error disklet raises for a file that is not there.
 *
 * Verbatim from `node_modules/disklet/lib/disklet.js`, which rejects a
 * missing `getText` with `Cannot load "<path>"` from every in-memory backend,
 * and core's `encryptDisklet` passes that rejection through unchanged. A stub
 * that invents its own wording tests the predicate against a string
 * production never produces.
 */
export function missingFileError(path = 'file.json'): Error {
  return new Error(`Cannot load "${path}"`)
}

/**
 * The same thing from disklet's node backend, which fails with an errno.
 *
 * `isMissingFile` matches this by `code`, not by message, so it is the one
 * absent-file shape that does not depend on anyone's prose.
 */
export function missingFileErrnoError(path = 'file.json'): Error {
  return Object.assign(
    new Error(`ENOENT: no such file or directory, open '${path}'`),
    { code: 'ENOENT' }
  )
}

export interface FakeDiskletAccountOpts {
  /** Text the *synced* disklet returns, or absent for a missing file. */
  synced?: string
  /** Text the *local* disklet returns, or absent for a missing file. */
  local?: string
  /**
   * What the *local* disklet holds, by path, in place of `local`. Writes and
   * deletes land here, so a later read sees them as a real disklet's would.
   */
  localFiles?: Map<string, string>
  /** Runs before each local read, so a test can hold one open. */
  onLocalRead?: () => Promise<void>
  /**
   * An error the *local* disklet raises instead of answering.
   *
   * For a file that is present and unreadable, which is a different case
   * from absent: an error that does not match `isMissingFile`.
   */
  localError?: Error
  /** The same, for the *synced* disklet — `Categories.json` lives there. */
  syncedError?: Error
  /** Runs before each synced read, so a test can count them or hold one. */
  onSyncedRead?: () => void | Promise<void>
  /**
   * Every write, so a suite can assert what reached the disklet without
   * replacing the fixture's own `setText` through a cast, which is the
   * hazard this module exists to remove. Without a callback, `setText`
   * resolves and discards. The write lands once this resolves, so a test
   * can hold one open, or fail it by throwing.
   */
  onLocalWrite?: (path: string, text: string) => void | Promise<void>
  /** The same for the synced disklet, where `Categories.json` lives. */
  onSyncedWrite?: (path: string, text: string) => void | Promise<void>
  /**
   * Every delete on the *local* disklet.
   *
   * `quarantineUnreadableLocalSettings` moves an unreadable `Settings.json`
   * aside and removes the original, which is a `setText` and a `delete`
   * together — so a suite that only watched writes could not tell a file
   * that was filed away from one that is still there.
   */
  onLocalDelete?: (path: string) => void
  /** An error either `setText` raises instead of resolving. */
  writeError?: Error
  /** An error `delete` raises instead of resolving. */
  deleteError?: Error
  username?: string
  rootLoginId?: string
  isDuressAccount?: boolean
}

/**
 * An account that is nothing but two disklets.
 *
 * After `logout`, reading `localDisklet` throws, as core's getter does. A
 * disklet taken before that still works, which is also what core does.
 */
export function makeFakeDiskletAccount(
  opts: FakeDiskletAccountOpts = {}
): EdgeAccount {
  const read = async (text: string | undefined): Promise<string> => {
    if (text == null) throw missingFileError()
    return text
  }
  let loggedOut = false
  const localDisklet = {
    getText: async (path: string) => {
      await opts.onLocalRead?.()
      if (opts.localError != null) throw opts.localError
      if (opts.localFiles == null) return await read(opts.local)
      const text = opts.localFiles.get(path)
      if (text == null) throw missingFileError(path)
      return text
    },
    setText: async (path: string, text: string) => {
      if (opts.writeError != null) throw opts.writeError
      await opts.onLocalWrite?.(path, text)
      opts.localFiles?.set(path, text)
    },
    delete: async (path: string) => {
      if (opts.deleteError != null) throw opts.deleteError
      opts.onLocalDelete?.(path)
      opts.localFiles?.delete(path)
    }
  }
  return {
    username: opts.username ?? 'demo-user',
    rootLoginId: opts.rootLoginId ?? 'root123',
    isDuressAccount: opts.isDuressAccount ?? false,
    logout: async () => {
      loggedOut = true
    },
    waitForAllWallets: async () => {},
    disklet: {
      getText: async () => {
        await opts.onSyncedRead?.()
        if (opts.syncedError != null) throw opts.syncedError
        return await read(opts.synced)
      },
      setText: async (path: string, text: string) => {
        if (opts.writeError != null) throw opts.writeError
        await opts.onSyncedWrite?.(path, text)
      },
      delete: async () => {
        if (opts.deleteError != null) throw opts.deleteError
      }
    },
    get localDisklet() {
      if (loggedOut) {
        throw new TypeError(
          "Cannot read properties of undefined (reading 'localDisklet')"
        )
      }
      return localDisklet
    }
  } as unknown as EdgeAccount
}

/**
 * The same account, with one kind of read or write waiting for `release`.
 *
 * `held` names the callback that waits, in place of any `opts` has for it.
 */
export function makeHeldAccount(
  held: 'onLocalRead' | 'onLocalWrite' | 'onSyncedRead' | 'onSyncedWrite',
  opts: FakeDiskletAccountOpts = {}
): { account: EdgeAccount; release: () => void } {
  let release = (): void => {}
  const released = new Promise<void>(resolve => {
    release = resolve
  })
  const account = makeFakeDiskletAccount({
    ...opts,
    [held]: async () => {
      await released
    }
  })
  return { account, release }
}

/** Lets everything that is not held run. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 100; ++i) await Promise.resolve()
}

/**
 * A wallet that is nothing but a disklet, for the per-wallet files.
 *
 * `exportTxInfo.json` lives on `wallet.disklet`, and `mergeExportTxInfo`
 * keys its serialisation on `wallet.id`, so a suite needs both — and a
 * writable one, since the whole point of that module is what it leaves on
 * disk after a merge. Reads come from the map this holds, so a write is
 * visible to the next read the way a real disklet is.
 */
export function makeFakeDiskletWallet(
  opts: {
    id?: string
    currencyCode?: string
    files?: Record<string, string>
    readError?: Error
    onWrite?: (path: string, text: string) => void
  } = {}
): EdgeCurrencyWallet {
  const files = opts.files ?? {}
  return {
    id: opts.id ?? 'wallet-1',
    currencyInfo: {
      pluginId: 'bitcoin',
      currencyCode: opts.currencyCode ?? 'BTC',
      denominations: [BTC_DENOM]
    },
    disklet: {
      getText: async (path: string) => {
        if (opts.readError != null) throw opts.readError
        const text = files[path]
        if (text == null) throw missingFileError(path)
        return text
      },
      setText: async (path: string, text: string) => {
        files[path] = text
        opts.onWrite?.(path, text)
      }
    }
  } as unknown as EdgeCurrencyWallet
}

/** Bitcoin's real display denomination, as core reports it. */
export const BTC_DENOM = { name: 'BTC', multiplier: '100000000', symbol: '₿' }

/** A six-decimal token denomination, for the token arm of a denom lookup. */
export const USDC_DENOM = { name: 'USDC', multiplier: '1000000', symbol: '' }

/** One token map with `deadbeef` as its id, which the denom tests look up. */
export const USDC_TOKENS: EdgeTokenMap = {
  deadbeef: {
    currencyCode: 'USDC',
    displayName: 'USD Coin',
    denominations: [USDC_DENOM],
    networkLocation: {}
  }
}

/**
 * A wallet with one denomination, and tokens if a test asks for them.
 *
 * Its `currencyConfig` comes from the GUI's own `makeFakeCurrencyConfig`, so
 * a wallet fixture and a config fixture are the same shape. One shared
 * fixture keeps `allTokens` and the denomination list from answering
 * differently in two tests of the same function.
 */
export function makeFakeDenomWallet(
  opts: { pluginId?: string; id?: string; tokens?: EdgeTokenMap } = {}
): EdgeCurrencyWallet {
  const pluginId = opts.pluginId ?? 'bitcoin'
  const tokens = opts.tokens ?? {}
  return {
    id: opts.id ?? 'wallet-1',
    currencyInfo: {
      pluginId,
      currencyCode: 'BTC',
      denominations: [BTC_DENOM]
    },
    currencyConfig: makeFakeCurrencyConfig(
      { pluginId, currencyCode: 'BTC', denominations: [BTC_DENOM] },
      tokens
    )
  } as unknown as EdgeCurrencyWallet
}

/**
 * An account whose wallet ids are all a resolver needs.
 *
 * `findWallet`, `findWalletId` and `displayKey` read `currencyWallets` — and
 * `findWalletId` reads `allKeys` as well, because core builds
 * `currencyWallets` only from `activeWalletIds` and only for wallets whose
 * api exists: an archived wallet is in `allKeys` and absent from the map,
 * which is the distinction those resolvers are about.
 *
 * `loaded` defaults to `allKeys`, so a caller that does not care about the
 * distinction passes one list.
 */
export function makeFakeWalletAccount(opts: {
  allKeys: string[]
  loaded?: string[]
}): EdgeAccount {
  const loaded = opts.loaded ?? opts.allKeys
  const currencyWallets: Record<string, EdgeCurrencyWallet> = {}
  for (const id of loaded) {
    currencyWallets[id] = { id } as unknown as EdgeCurrencyWallet
  }
  return {
    allKeys: opts.allKeys.map(id => ({ id })),
    currencyWallets
  } as unknown as EdgeAccount
}
