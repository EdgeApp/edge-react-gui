import {
  asArray,
  asEither,
  asMaybe,
  asNull,
  asObject,
  asOptional,
  asString,
  asValue
} from 'cleaners'
import type { EdgeCurrencyWallet } from 'edge-core-js'
import { ethers } from 'ethers'

import {
  fioChainCodeToPluginId,
  tokenIdToFioCode
} from '../../../util/fioCodes'
import { getFioAddressCache, looksLikeAddress } from '../../../util/fioNames'
import { hasOwn } from '../../../util/predicates'
import { currencyCodeForToken } from '../../../util/txDisplay/currencyCodes'
import { withDeadline } from '../../../util/withDeadline'
import { doc } from '../doc'
import { WALLET_ERRORS } from '../errorGroups'
import { engineError, errorMessage, isNetworkFailure } from '../errors'
import { assertTokenId, findWallet } from '../resolve'
import { route } from '../route'
import { asRequestTokenId, asWalletId } from '../schemas'
import { getAccount } from './helpers'

const asNameService = asValue('fio', 'ens')
export type NameService = ReturnType<typeof asNameService>

/**
 * Which service a name belongs to, decided from its shape alone.
 *
 * One `@` is a FIO name. A last label of `eth` is ENS, which includes
 * subnames such as `alice.base.eth`. ENS also covers DNS names imported with
 * DNSSEC, but those cannot be told apart from ordinary domains by shape, so
 * they are not accepted.
 */
export function nameServiceOf(name: string): NameService | undefined {
  if (/^[^@\s]+@[^@\s]+$/.test(name)) return 'fio'
  const labels = name.split('.')
  if (
    labels.length >= 2 &&
    labels[labels.length - 1] === 'eth' &&
    labels.every(label => /^[^\s.@/:]+$/.test(label))
  ) {
    return 'ens'
  }
  return undefined
}

/** The `labelCode`s the FIO plugin puts on its lookup errors. */
const FIO_BAD_NAME = 'INVALID_FIO_ADDRESS'
const FIO_NOT_REGISTERED = 'FIO_ADDRESS_IS_NOT_EXIST'
const FIO_NOT_LINKED = 'FIO_ADDRESS_IS_NOT_LINKED'

const asMaybeFioError = asMaybe(asObject({ labelCode: asString }))
const asFioLookup = asObject({ public_address: asOptional(asString) })

/** ethers' short text. Its `message` adds the request, node URL included. */
const asMaybeEthersError = asMaybe(asObject({ reason: asString }))

/**
 * How long `resolve-name` waits for the primary name. ethers waits two
 * minutes for a silent node, which is as long as the CLI waits for the reply.
 */
const REVERSE_LOOKUP_TIMEOUT_MS = 5000

let ensProvider: ethers.providers.BaseProvider | undefined

/**
 * The reverse ENS lookup. Replaceable so tests do not reach mainnet.
 *
 * ethers' default provider is what the GUI's reverse lookups use
 * (`src/util/nameServices.ts`), so the CLI agrees with the app about a name.
 * Made once: a new one asks for the block number before its first call.
 */
export let lookupEnsName = async (address: string): Promise<string | null> => {
  ensProvider ??= ethers.getDefaultProvider('mainnet')
  return await ensProvider.lookupAddress(address)
}

export function setLookupEnsName(
  lookup: (address: string) => Promise<string | null>
): void {
  lookupEnsName = lookup
}

/**
 * Whether the wallet's own parser takes the text as a payable address, as
 * `make-spend` will ask of it.
 */
async function isPayable(
  wallet: EdgeCurrencyWallet,
  address: string,
  currencyCode: string
): Promise<boolean> {
  try {
    const { publicAddress } = await wallet.parseUri(address, currencyCode)
    return publicAddress != null && publicAddress !== ''
  } catch (error: unknown) {
    if (isNetworkFailure(error)) throw error
    return false
  }
}

/**
 * The FIO names the Edge app has seen in this account.
 *
 * The app adds a name when the user sends to it, sends it a FIO request, or
 * is paid by it. It also adds both sides of every request in the user's
 * request list, incoming ones included. The list lives in the account's
 * synced storage, so it holds names used on any device.
 *
 * @note A listed name is no proof of an earlier payment. Anyone can put a
 *   name here by sending the user a FIO request.
 * @note Names only. Resolve one to an address for a given wallet with
 *   `resolve-name`.
 * @returns `{ names }`, lowercased and sorted.
 */
export const fioAddressCache = route({
  core: 'account.disklet',
  method: 'GET',
  path: '/account/{sessionId}/fio-address-cache',
  cli: 'fio-address-cache',
  returns: asObject({
    names: doc(asArray(asString), 'Cached FIO names, such as `paul@edge`.')
  }),

  async handler(ctx) {
    const { addresses } = await getFioAddressCache(getAccount(ctx))
    const names = Object.keys(addresses)
      .filter(name => addresses[name])
      .map(name => name.toLowerCase())
    return { names: Array.from(new Set(names)).sort() }
  }
})

/**
 * Resolve a FIO or ENS name to an address for one wallet.
 *
 * FIO names (`name@domain`) resolve through the FIO chain to the address the
 * owner connected for this wallet's chain and token. ENS names ending in
 * `.eth` resolve on Ethereum mainnet, and only for Ethereum wallets, followed
 * by a reverse lookup that tells whether the address uses that name as its
 * primary name.
 *
 * @note The name is checked before any plugin is called, so a bare address or
 *   a name of any other shape fails without touching the network.
 * @note A FIO name whose first part reads like an address, such as
 *   `bc1q…@thorchain`, is refused: it would pay whoever registered the name,
 *   not that address.
 * @note For an Ethereum wallet, a FIO name linked to a `.eth` name resolves
 *   on to that name's address.
 * @note A reverse lookup that fails, or takes longer than 5 seconds, does not
 *   fail the call: `reverseName` is then null, as it is for an address with no
 *   primary name.
 * @coreNote Calls the FIO plugin's `otherMethods.getConnectedPublicAddress`,
 *   the Ethereum plugin's `otherMethods.resolveEnsName`, ethers'
 *   `lookupAddress` for the reverse record, and `wallet.parseUri` to check
 *   the address.
 * @returns `{ name, service, address, reverseName }`.
 */
export const resolveName = route({
  core: null,
  method: 'POST',
  path: '/account/{sessionId}/wallet/resolve-name',
  cli: 'resolve-name',
  body: asObject({
    walletId: asWalletId,
    tokenId: asOptional(
      doc(
        asRequestTokenId,
        'The token to pay in. Omit, or pass `null`, for the chain asset.'
      ),
      null
    ),
    name: doc(asString, 'A FIO name such as `paul@edge`, or `alice.eth`.')
  }).withRest,
  returns: asObject({
    name: doc(asString, 'The name, lowercased.'),
    service: doc(asNameService, 'Which service resolved it.'),
    address: doc(asString, 'The address to pay.'),
    reverseName: doc(
      asEither(asString, asNull),
      "ENS only: the address's primary name, or null when it has none or the lookup failed. Always null for FIO."
    )
  }),
  errors: [
    'BAD_REQUEST',
    'NOT_FOUND',
    'TOKEN_NOT_FOUND',
    'NETWORK_ERROR',
    ...WALLET_ERRORS
  ],

  async handler(ctx) {
    const account = getAccount(ctx)
    const name = ctx.body.name.trim().toLowerCase()
    const service = nameServiceOf(name)
    if (service == null) {
      throw engineError('BAD_REQUEST', 'Not a FIO or .eth name', 400)
    }

    if (service === 'fio' && looksLikeAddress(name.split('@')[0])) {
      throw engineError(
        'BAD_REQUEST',
        `${name} is a FIO name that reads like an address, and paying it would pay the owner of the name. To pay the address, use the part before the @.`,
        400
      )
    }

    const wallet = findWallet(account, ctx.body.walletId)
    const { tokenId } = ctx.body
    assertTokenId(wallet, tokenId)
    const { displayName, pluginId } = wallet.currencyInfo
    const currencyCode = currencyCodeForToken(wallet, tokenId)
    const notFound = (problem: string): Error =>
      engineError('NOT_FOUND', `${name} ${problem}`, 404)
    const noAddress = `has no ${currencyCode} address on ${displayName}`

    const resolveEns = async (ensName: string): Promise<string> => {
      const address = asOptional(asString)(
        await account.currencyConfig.ethereum.otherMethods.resolveEnsName(
          ensName
        )
      )
      if (address == null || address === '') throw notFound(noAddress)
      return address
    }

    if (service === 'ens') {
      if (pluginId !== 'ethereum') {
        throw engineError(
          'BAD_REQUEST',
          'ENS names pay Ethereum wallets only',
          400
        )
      }
      const address = await resolveEns(name)
      if (!(await isPayable(wallet, address, currencyCode))) {
        throw notFound(noAddress)
      }

      let reverse: string | null = null
      try {
        reverse = await withDeadline(
          lookupEnsName(address),
          REVERSE_LOOKUP_TIMEOUT_MS,
          'no answer'
        )
      } catch (error: unknown) {
        ctx.state.logger.warn('Reverse ENS lookup failed', {
          message: asMaybeEthersError(error)?.reason ?? errorMessage(error)
        })
      }
      return {
        name,
        service,
        address,
        reverseName: reverse == null ? null : reverse.toLowerCase()
      }
    }

    if (!hasOwn(account.currencyConfig, 'fio')) {
      throw engineError(
        'BAD_REQUEST',
        'FIO names need the `fio` plugin, which this engine has turned off',
        400
      )
    }
    const { fioChainCode, fioTokenCode } = tokenIdToFioCode(
      wallet.currencyConfig,
      tokenId
    )
    // A chain the FIO table does not list falls back to its currency code,
    // which for a layer two is `ETH`: the address linked for Ethereum.
    const codeOwner = fioChainCodeToPluginId(fioChainCode)
    if (codeOwner != null && codeOwner !== pluginId) {
      throw engineError(
        'BAD_REQUEST',
        `${displayName} is not supported by FIO`,
        400
      )
    }

    let reply: unknown
    try {
      reply =
        await account.currencyConfig.fio.otherMethods.getConnectedPublicAddress(
          name,
          fioChainCode,
          fioTokenCode
        )
    } catch (error: unknown) {
      const labelCode = asMaybeFioError(error)?.labelCode
      if (labelCode === FIO_BAD_NAME) {
        throw engineError('BAD_REQUEST', `${name} is not a valid FIO name`, 400)
      }
      if (labelCode === FIO_NOT_REGISTERED) {
        throw notFound('is not a registered FIO name')
      }
      if (labelCode === FIO_NOT_LINKED) throw notFound(noAddress)
      throw error
    }

    let address = asFioLookup(reply).public_address
    if (address == null || address === '' || address === '0') {
      throw notFound(noAddress)
    }
    const linkedName = address.trim().toLowerCase()
    if (pluginId === 'ethereum' && nameServiceOf(linkedName) === 'ens') {
      address = await resolveEns(linkedName)
    }
    if (!(await isPayable(wallet, address, currencyCode))) {
      throw notFound(
        `is linked to something that is not a ${currencyCode} address on ${displayName}`
      )
    }
    return { name, service, address, reverseName: null }
  }
})
