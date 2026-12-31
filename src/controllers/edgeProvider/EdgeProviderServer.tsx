import { abs, div, mul } from 'biggystring'
import { asArray, asOptional } from 'cleaners'
import type {
  EdgeAccount,
  EdgeCurrencyWallet,
  EdgeParsedUri,
  EdgeReceiveAddress,
  EdgeSpendInfo,
  EdgeSpendTarget,
  EdgeTokenId,
  EdgeTransaction,
  JsonObject
} from 'edge-core-js'
import * as React from 'react'
import { Linking, Platform } from 'react-native'
import { CustomTabs } from 'react-native-custom-tabs'
import Mailer from 'react-native-mail'
import SafariView from 'react-native-safari-view'
import { sprintf } from 'sprintf-js'

import { launchPaymentProto } from '../../actions/PaymentProtoActions'
import { ButtonsModal } from '../../components/modals/ButtonsModal'
import {
  WalletListModal,
  type WalletListResult
} from '../../components/modals/WalletListModal'
import {
  Airship,
  showError,
  showToast
} from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { getExchangeDenom } from '../../selectors/DenominationSelectors'
import type { GuiPlugin } from '../../types/GuiPluginTypes'
import type { Dispatch } from '../../types/reduxTypes'
import type { NavigationBase } from '../../types/routerTypes'
import type { EdgeAsset, MapObject } from '../../types/types'
import {
  caip19ToEdgeAsset,
  edgeAssetToCaip19,
  isCaip19
} from '../../util/caip19Utils'
import { getCurrencyIconUris } from '../../util/CdnUris'
import { CryptoAmount } from '../../util/CryptoAmount'
import { getCurrencyCode } from '../../util/CurrencyInfoHelpers'
import { getWalletName } from '../../util/CurrencyWalletHelpers'
import {
  CHAIN_CODE_PLUGIN_IDS,
  lookupScopedCode,
  makeCurrencyCodeTable
} from '../../util/tokenIdTools'
import { logEvent } from '../../util/tracking'
import { type CurrencyConfigMap, removeIsoPrefix } from '../../util/utils'
import { asExtendedCurrencyCode } from './types/edgeProviderCleaners'
import type {
  Caip19AssetResult,
  EdgeGetReceiveAddressOptions,
  EdgeGetWalletHistoryResult,
  EdgeProviderDeepLink,
  EdgeProviderMethods,
  EdgeProviderSpendTarget,
  EdgeRequestSpendOptions,
  ExtendedCurrencyCode,
  WalletDetails
} from './types/edgeProviderTypes'

const asCurrencyCodesArray = asOptional(asArray(asExtendedCurrencyCode))

export class EdgeProviderServer implements EdgeProviderMethods {
  // Private properties:
  _account: EdgeAccount
  _defaultIsoFiat: string
  _dispatch: Dispatch
  _navigation: NavigationBase
  _plugin: GuiPlugin
  _reloadWebView: () => void
  _selectedTokenId: EdgeTokenId | undefined
  _selectedWallet: EdgeCurrencyWallet | undefined

  // Public properties:
  deepLink: EdgeProviderDeepLink

  constructor(opts: {
    account: EdgeAccount
    deepLink: EdgeProviderDeepLink
    defaultIsoFiat: string
    dispatch: Dispatch
    navigation: NavigationBase
    plugin: GuiPlugin
    reloadWebView: () => void
    selectedWallet?: EdgeCurrencyWallet
  }) {
    const {
      account,
      deepLink,
      defaultIsoFiat,
      dispatch,
      navigation,
      plugin,
      reloadWebView,
      selectedWallet
    } = opts

    this._account = account
    this._defaultIsoFiat = defaultIsoFiat
    this._dispatch = dispatch
    this._navigation = navigation
    this._plugin = plugin
    this._reloadWebView = reloadWebView
    this._selectedWallet = selectedWallet
    this.deepLink = deepLink
  }

  async getDeepLink(): Promise<EdgeProviderDeepLink> {
    return this.deepLink
  }

  /**
   * Select a wallet by CAIP-19 asset identifier.
   * This is a more precise alternative to `chooseCurrencyWallet` that uses
   * the CAIP-19 standard for unambiguous asset identification.
   *
   * @param caip19 - A CAIP-19 asset identifier string
   *   Examples:
   *   - "bip122:000000000019d6689c085ae165831e93/slip44:0" (Bitcoin)
   *   - "eip155:1/slip44:60" (Ethereum)
   *   - "eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" (USDC on Ethereum)
   * @returns Object containing pluginId, tokenId, and caip19 of the selected asset
   */
  async chooseCaip19Asset(caip19: string): Promise<Caip19AssetResult> {
    const account = this._account

    if (!isCaip19(caip19)) {
      throw new Error(`Invalid CAIP-19 identifier: ${caip19}`)
    }

    const asset = caip19ToEdgeAsset(account, caip19)
    if (asset == null) {
      throw new Error(`Unsupported CAIP-19 identifier: ${caip19}`)
    }

    const result = await Airship.show<WalletListResult>(bridge => (
      <WalletListModal
        bridge={bridge}
        navigation={this._navigation}
        showCreateWallet
        allowedAssets={[asset]}
        headerTitle={lstrings.choose_your_wallet}
      />
    ))

    if (result?.type === 'wallet') {
      const { walletId, tokenId } = result

      this._selectedWallet = account.currencyWallets[walletId]
      if (this._selectedWallet == null) {
        throw new Error('Missing wallet for walletId')
      }
      this._selectedTokenId = tokenId

      const pluginId = this._selectedWallet.currencyInfo.pluginId
      const resultCaip19 = edgeAssetToCaip19(account, { pluginId, tokenId })
      if (resultCaip19 == null) {
        throw new Error('Unable to convert selected asset to CAIP-19')
      }

      return {
        pluginId,
        tokenId,
        caip19: resultCaip19
      }
    }

    throw new Error(lstrings.user_closed_modal_no_wallet)
  }

  // Set the currency wallet to interact with. This will show a wallet selector modal
  // for the user to pick a wallet within their list of wallets that match `currencyCodes`
  // Returns the currencyCode chosen by the user (store: Store)
  async chooseCurrencyWallet(
    allowedCurrencyCodes?: ExtendedCurrencyCode[]
  ): Promise<ExtendedCurrencyCode> {
    const account = this._account

    // Sanity-check our untrusted input:
    asCurrencyCodesArray(allowedCurrencyCodes)

    const allObjects = (allowedCurrencyCodes ?? ['']).every(
      code => typeof code === 'object'
    )
    const allStrings = (allowedCurrencyCodes ?? ['']).every(
      code => typeof code === 'string'
    )

    if (!allObjects && !allStrings) {
      throw new Error('Cannot mix string and object currency specifiers')
    }

    const allowedAssets = upgradeExtendedCurrencyCodes(
      account.currencyConfig,
      this._plugin.fixCurrencyCodes,
      allowedCurrencyCodes
    )
    if (allowedAssets == null) throw new Error('No allowed assets specified')

    // Refuse a request that no choice can answer. The picker hides every
    // existing wallet for an empty list, but offers to create one of any asset:
    if (
      allowedAssets.length === 0 &&
      !hasAnswerablePlainCode(account.currencyConfig, allowedCurrencyCodes)
    ) {
      throw new Error(
        `Unsupported currency codes: ${JSON.stringify(allowedCurrencyCodes)}`
      )
    }

    const result = await Airship.show<WalletListResult>(bridge => (
      <WalletListModal
        bridge={bridge}
        navigation={this._navigation}
        showCreateWallet
        allowedAssets={allowedAssets}
        headerTitle={lstrings.choose_your_wallet}
      />
    ))
    if (result?.type === 'wallet') {
      const { walletId, tokenId } = result

      this._selectedWallet = account.currencyWallets[walletId]
      if (this._selectedWallet == null)
        throw new Error(`Missing wallet for walletId`)
      this._selectedTokenId = tokenId

      const currencyCode = getCurrencyCode(this._selectedWallet, tokenId)
      const chainCode = this._selectedWallet.currencyInfo.currencyCode
      const tokenCode = currencyCode
      const { pluginId } = this._selectedWallet.currencyInfo

      const unfixCode = unfixCurrencyCode(
        this._plugin.fixCurrencyCodes,
        pluginId,
        tokenId
      )
      if (unfixCode != null) {
        return unfixCode
      }

      if (allObjects) {
        // If allowedCurrencyCodes is an array of EdgeTokenIdExtended objects
        return {
          pluginId,
          tokenId,
          currencyCode
        }
      }

      const flowHack: any = allowedCurrencyCodes
      const stringCodes: string[] = flowHack
      const returnCurrencyCode = getReturnCurrencyCode(
        stringCodes,
        chainCode,
        tokenCode
      )

      if (returnCurrencyCode == null) {
        throw new Error(
          `Internal error. Tokencode ${tokenCode} selected but not in allowedCurrencyCodes`
        )
      }
      return returnCurrencyCode
    }
    throw new Error(lstrings.user_closed_modal_no_wallet)
  }

  // Get an address from the user's wallet
  async getReceiveAddress(
    options: EdgeGetReceiveAddressOptions = {}
  ): Promise<EdgeReceiveAddress> {
    const wallet = this._selectedWallet
    if (wallet == null) throw new Error('No selected wallet')

    const receiveAddress = await wallet.getReceiveAddress({ tokenId: null })
    if (options.metadata != null) {
      receiveAddress.metadata = options.metadata
    }
    return receiveAddress
  }

  async getCurrentWalletInfo(): Promise<WalletDetails> {
    const tokenId = this._selectedTokenId
    const wallet = this._selectedWallet
    if (wallet == null || tokenId === undefined)
      throw new Error('No selected wallet')

    const { currencyConfig, currencyInfo } = wallet
    const { currencyCode } =
      tokenId == null ? currencyInfo : currencyConfig.allTokens[tokenId]
    const walletName = getWalletName(wallet)
    const receiveAddress = await wallet.getReceiveAddress({ tokenId: null })
    const icons = getCurrencyIconUris(wallet.currencyInfo.pluginId, tokenId)

    const returnObject: WalletDetails = {
      name: walletName,
      pluginId: currencyInfo.pluginId,
      receiveAddress,
      chainCode: currencyInfo.currencyCode,
      currencyCode,
      fiatCurrencyCode: removeIsoPrefix(this._defaultIsoFiat),
      currencyIcon: icons.symbolImage,
      currencyIconDark: icons.symbolImageDarkMono
    }
    return await Promise.resolve(returnObject)
  }

  async openURL(url: string): Promise<void> {
    await Linking.openURL(url)
  }

  async openEmailApp(emailAddress: string): Promise<void> {
    Mailer.mail(
      {
        subject: '',
        recipients: [emailAddress],
        body: '',
        isHTML: true
      },
      (error, event) => {
        if (String(error) === 'not_available') {
          showError(lstrings.error_no_email_account)
          return
        }

        if (error != null) showError(error)
      }
    )
  }

  async consoleLog(arg: any): Promise<void> {
    console.log('EP: BridgeLog', arg)
  }

  // Write data to user's account. This data is encrypted and persisted in their Edge
  // account and transferred between devices
  async writeData(data: Record<string, string | undefined>): Promise<void> {
    const account = this._account
    const store = account.dataStore
    console.log('edgeProvider writeData: ', JSON.stringify(data))
    await Promise.all(
      Object.keys(data).map(async key => {
        const val = data[key]
        if (val != null) {
          await store.setItem(this._plugin.storeId, key, val)
        } else {
          await store.deleteItem(this._plugin.storeId, key)
        }
      })
    )
    console.log('edgeProvider writeData Success')
  }

  // Read data back from the user's account. This can only access data written by this same plugin
  // 'keys' is an array of strings with keys to lookup.
  // Returns an object with a map of key value pairs from the keys passed in
  async readData(keys: string[]): Promise<MapObject<string | undefined>> {
    const account = this._account
    const store = account.dataStore
    const returnObj: MapObject<string | undefined> = {}
    for (const key of keys) {
      returnObj[key] = await store
        .getItem(this._plugin.storeId, key)
        .catch(() => undefined)
    }
    console.log('edgeProvider readData: ', JSON.stringify(returnObj))
    return returnObj
  }

  async exitPlugin(): Promise<void> {
    this._navigation.pop()
  }

  async getWalletHistory(): Promise<EdgeGetWalletHistoryResult> {
    const tokenId = this._selectedTokenId
    const wallet = this._selectedWallet
    if (wallet == null || tokenId === undefined)
      throw new Error('No selected wallet')

    // Prompt user with yes/no modal for permission
    const confirmTxShare = await Airship.show<'ok' | 'cancel' | undefined>(
      bridge => (
        <ButtonsModal
          bridge={bridge}
          title={lstrings.fragment_wallets_export_transactions}
          message={sprintf(
            lstrings.transaction_history_permission,
            getWalletName(wallet)
          )}
          buttons={{
            ok: { label: lstrings.yes },
            cancel: { label: lstrings.no }
          }}
        />
      )
    )
    if (confirmTxShare !== 'ok') {
      throw new Error('User denied permission')
    }

    // Grab transactions from current wallet
    const balance = wallet.balanceMap.get(tokenId) ?? '0'

    const txs = await wallet.getTransactions({ tokenId })
    const result: EdgeGetWalletHistoryResult = {
      fiatCurrencyCode: this._defaultIsoFiat,
      balance,
      transactions: txs.map(cleanTx)
    }
    console.log('EdgeGetWalletHistoryResult', JSON.stringify(result))
    return result
  }

  // Request that the user spend to an address or multiple addresses
  async requestSpend(
    providerSpendTargets: EdgeProviderSpendTarget[],
    options: EdgeRequestSpendOptions = {}
  ): Promise<EdgeTransaction | undefined> {
    const {
      customNetworkFee,
      metadata,
      lockInputs = true,
      uniqueIdentifier,
      orderId
    } = options

    const tokenId = this._selectedTokenId
    const wallet = this._selectedWallet
    if (wallet == null || tokenId === undefined)
      throw new Error('No selected wallet')

    // PUBLIC ADDRESS URI
    const spendTargets: EdgeSpendTarget[] = []
    for (const target of providerSpendTargets) {
      let { exchangeAmount, nativeAmount, publicAddress, otherParams } = target

      if (exchangeAmount != null) {
        const { multiplier } = getExchangeDenom(wallet.currencyConfig, tokenId)
        nativeAmount = mul(exchangeAmount, multiplier)
      }
      spendTargets.push({
        publicAddress,
        nativeAmount,
        otherParams: otherParams as JsonObject,
        memo: uniqueIdentifier,
        uniqueIdentifier
      })
    }

    const spendInfo: EdgeSpendInfo = {
      customNetworkFee,
      metadata,
      spendTargets,
      tokenId
    }
    return await this._requestSpendCommon({ lockInputs, orderId, spendInfo })
  }

  // Request that the user spend to a URI
  async requestSpendUri(
    uri: string,
    options: EdgeRequestSpendOptions = {}
  ): Promise<EdgeTransaction | undefined> {
    console.log(`requestSpendUri ${uri}`)
    const account = this._account
    const {
      customNetworkFee,
      metadata,
      lockInputs = true,
      uniqueIdentifier,
      orderId
    } = options

    const tokenId = this._selectedTokenId
    const wallet = this._selectedWallet
    if (wallet == null || tokenId === undefined)
      throw new Error('No selected wallet')

    const { currencyConfig, currencyInfo } = wallet
    const { currencyCode: selectedCurrencyCode } =
      tokenId == null ? currencyInfo : currencyConfig.allTokens[tokenId]

    const result: EdgeParsedUri & { paymentProtocolURL?: string } =
      await wallet.parseUri(uri)
    const { legacyAddress, publicAddress, nativeAmount } = result
    const { currencyCode = result.currencyCode } = options

    // Check is PaymentProtocolUri
    if (result.paymentProtocolURL != null) {
      await launchPaymentProto(
        this._navigation,
        account,
        result.paymentProtocolURL,
        {
          tokenId,
          wallet: this._selectedWallet,
          metadata
        }
      ).catch((error: unknown) => {
        showError(error)
      })
      return
    }

    if (currencyCode !== selectedCurrencyCode) {
      throw new Error(
        'URI currency code mismatch from chooseCurrencyWallet selected code'
      )
    }

    // PUBLIC ADDRESS URI
    const spendInfo: EdgeSpendInfo = {
      customNetworkFee,
      metadata,
      spendTargets: [
        {
          // Prioritize legacyAddress first since the existence of a legacy address means that a legacy address
          // was scanned. Plugins may translate a legacy address into a publicAddress and provide that as well
          publicAddress: legacyAddress ?? publicAddress,
          memo: uniqueIdentifier,
          nativeAmount
        }
      ],
      tokenId
    }
    return await this._requestSpendCommon({ lockInputs, orderId, spendInfo })
  }

  /**
   * Internal helper to launch the send confirmation scene.
   */
  async _requestSpendCommon({
    lockInputs,
    orderId,
    spendInfo
  }: {
    lockInputs: boolean
    orderId?: string
    spendInfo: EdgeSpendInfo
  }): Promise<EdgeTransaction | undefined> {
    const wallet = this._selectedWallet
    if (wallet == null) throw new Error('No selected wallet')
    const { tokenId } = spendInfo

    return await new Promise((resolve, reject) => {
      const lockTilesMap = lockInputs
        ? { address: true, amount: true, wallet: true }
        : undefined

      this._navigation.navigate('send2', {
        walletId: wallet.id,
        tokenId,
        spendInfo,
        lockTilesMap,
        onBack: () => {
          resolve(undefined)
        },
        onDone: (error, transaction) => {
          if (error != null) {
            reject(error)
            return
          }
          if (transaction == null) {
            reject(new Error('Missing transaction'))
            return
          }
          // Do not expose the entire wallet to the plugin:
          resolve(cleanTx(transaction))
          const { multiplier } = getExchangeDenom(
            wallet.currencyConfig,
            transaction.tokenId
          )
          const exchangeAmount = div(
            transaction.nativeAmount,
            multiplier,
            multiplier.length
          )
          this._dispatch(
            logEvent('EdgeProvider_Conversion_Success', {
              conversionValues: {
                conversionType: 'crypto',
                cryptoAmount: new CryptoAmount({
                  currencyConfig: wallet.currencyConfig,
                  tokenId: transaction.tokenId,
                  exchangeAmount: abs(exchangeAmount)
                }),
                swapProviderId: this._plugin.storeId,
                orderId
              }
            })
          )
        }
      })
    })
  }

  // log body and signature and pubic address and final message (returned from signMessage)
  // log response afterwards line 451
  async signMessage(message: string): Promise<string> {
    console.log(`signMessage message:***${message}***`)

    const wallet = this._selectedWallet
    if (wallet == null) throw new Error('No selected wallet')

    const { publicAddress } = await wallet.getReceiveAddress({ tokenId: null })
    const signedMessage = await wallet.signMessage(message, {
      otherParams: { publicAddress }
    })
    console.log(`signMessage public address:***${publicAddress}***`)
    console.log(`signMessage signedMessage:***${signedMessage}***`)
    return signedMessage
  }

  async hasSafariView(): Promise<boolean> {
    return true
  }

  async openSafariView(url: string): Promise<void> {
    if (Platform.OS === 'ios') await SafariView.show({ url })
    else await CustomTabs.openURL(url)
  }

  async displayError(error: Error | string): Promise<void> {
    showError(error)
  }

  async displayToast(arg: string): Promise<void> {
    showToast(arg)
  }

  async restartPlugin(): Promise<void> {
    this._reloadWebView()
  }
}

/**
 * Precisely identifies the assets named by a currency-code array.
 * Accepts plain currency codes, such as "ETH" or "REP",
 * scoped currency codes like "ETH-REP",
 * objects like `{ pluginId: 'ethereum', currencyCode: 'REP' }`,
 * and regular EdgeAsset objects.
 *
 * There is a similar routine for the `WalletListModal`,
 * but we can delete that one once the app updates internally.
 * This one serves a public-facing API,
 * so it will potentially need to stick around forever.
 *
 * Note: For CAIP-19 support, use `chooseCaip19Asset` instead.
 */
export function upgradeExtendedCurrencyCodes(
  currencyConfigMap: CurrencyConfigMap,
  fixCurrencyCodes: Record<string, EdgeAsset> = {},
  currencyCodes?: ExtendedCurrencyCode[]
): EdgeAsset[] | undefined {
  if (currencyCodes == null || currencyCodes.length === 0) return

  // Grab all relevant tokens from the account:
  const codeLookup = makeCurrencyCodeTable(currencyConfigMap)

  const out: EdgeAsset[] = []
  const chainCoins: EdgeAsset[] = []
  for (const code of currencyCodes) {
    if (typeof code === 'string') {
      // Check fixCurrencyCodes mapping
      const fixed = fixCurrencyCodes[code]
      if (fixed != null) {
        //  We have a tokenId for this code
        out.push(fixed)
        continue
      }

      const [parentCode, tokenCode] = code.split('-')

      if (tokenCode == null) {
        // It's a plain code, like "BTC" or "USDC". If the code matches a chain (ie. "BTC, "ETH", or "DOGE"), add that to the list.
        // Otherwise, code is a token. Only add it to the list if there's a matching chainCode of "ETH" and it doesn't match any
        // mainnet coin.
        //
        // For all other chains, tokenCodes need to be specified with their parent chain. ie "MATIC-USDC"

        // Find all the matching coins that are parent chains
        const mainnets = codeLookup(parentCode).filter(
          match => match.tokenId == null
        )

        // Find all the matching coins that are tokens of ETH
        const ethParent = codeLookup(parentCode).filter(
          match => match.pluginId === 'ethereum' && match.tokenId != null
        )

        // "BNB" and "POL" are also ETH tokens, but they mean their own chain.
        // Keep that chain's coin, in case nothing else has an answer:
        if (
          ethParent.length > 0 &&
          CHAIN_CODE_PLUGIN_IDS[parentCode.toUpperCase()] != null
        ) {
          chainCoins.push(
            ...lookupScopedCode(codeLookup, parentCode, parentCode).filter(
              match => match.tokenId == null
            )
          )
          continue
        }

        // If there is a match for both mainnet coins and ETH tokens, then don't add this currencyCode
        if (mainnets.length > 0 && ethParent.length > 0) continue

        out.push(...mainnets, ...ethParent)
      } else {
        // It's a scoped code, like "ETH-REP", so filter using the parent:
        out.push(...lookupScopedCode(codeLookup, parentCode, tokenCode))
      }
    } else {
      const { pluginId } = code

      if ('tokenId' in code) {
        const { tokenId } = code
        // The object is already in the modern format:
        out.push({ pluginId, tokenId })
      } else {
        const { currencyCode } = code
        // The object contains a scoped currency code:
        out.push(
          ...codeLookup(currencyCode).filter(
            match => match.pluginId === pluginId
          )
        )
      }
    }
  }

  // The picker has nothing to show for an asset that is not loaded:
  const loaded = out.filter(({ pluginId, tokenId }) => {
    const currencyConfig = currencyConfigMap[pluginId]
    return (
      currencyConfig != null &&
      (tokenId == null || currencyConfig.allTokens[tokenId] != null)
    )
  })

  // Offer "BNB" or "POL" when no other code has an answer. An empty list lets
  // the user create any asset, so one like "OP" beside them is not lost:
  return loaded.length > 0 ||
    hasAnswerablePlainCode(currencyConfigMap, currencyCodes)
    ? loaded
    : chainCoins
}

/**
 * True if at least one plain code names a loaded asset that
 * `getReturnCurrencyCode` can answer, such as "OP" on Optimism.
 * `upgradeExtendedCurrencyCodes` leaves out a token that Ethereum does not
 * have, so its empty list can still be a valid request.
 * Codes with a chain of their own, such as "BNB", do not count: they are in
 * the list whenever that chain is loaded and no other code has an answer.
 */
function hasAnswerablePlainCode(
  currencyConfigMap: CurrencyConfigMap,
  currencyCodes: ExtendedCurrencyCode[] = []
): boolean {
  const codeLookup = makeCurrencyCodeTable(currencyConfigMap)
  return currencyCodes.some(
    code =>
      typeof code === 'string' &&
      CHAIN_CODE_PLUGIN_IDS[code.toUpperCase()] == null &&
      codeLookup(code).some(({ pluginId, tokenId }) => {
        const { allTokens, currencyInfo } = currencyConfigMap[pluginId]
        const chainCode = currencyInfo.currencyCode
        const tokenCode =
          tokenId == null ? chainCode : allTokens[tokenId].currencyCode
        return getReturnCurrencyCode([code], chainCode, tokenCode) != null
      })
  )
}

function unfixCurrencyCode(
  fixCurrencyCodes: Record<string, EdgeAsset> = {},
  pluginId: string,
  tokenId: EdgeTokenId
): string | undefined {
  return Object.keys(fixCurrencyCodes).find(
    uid =>
      fixCurrencyCodes[uid].pluginId === pluginId &&
      fixCurrencyCodes[uid].tokenId === tokenId
  )
}

/**
 * Finds the requested code that names the chosen asset, in any letter case,
 * and returns it as the page wrote it.
 */
export function getReturnCurrencyCode(
  allowedCurrencyCodes: string[] = [],
  chainCode: string,
  tokenCode: string
): string | undefined {
  const findCode = (code: string): string | undefined =>
    allowedCurrencyCodes.find(
      allowed => allowed.toLowerCase() === code.toLowerCase()
    )

  // See if there's a match with a double code
  const doubleCode = findCode(`${chainCode}-${tokenCode}`)
  if (doubleCode != null) return doubleCode

  // A single code can name a mainnet coin, or a token on an ETH chain
  return chainCode === tokenCode || chainCode === 'ETH'
    ? findCode(tokenCode)
    : undefined
}

function cleanTx(tx: EdgeTransaction): EdgeTransaction {
  const newTx: EdgeTransaction = {
    blockHeight: tx.blockHeight,
    confirmations: tx.confirmations,
    currencyCode: tx.currencyCode,
    date: tx.date,
    // feeRateUsed: tx.feeRateUsed,
    isSend: tx.isSend,
    memos: [],
    metadata: tx.metadata,
    nativeAmount: tx.nativeAmount,
    networkFee: tx.networkFee,
    networkFees: [],
    // networkFeeOption: tx.networkFeeOption,
    ourReceiveAddresses: tx.ourReceiveAddresses,
    parentNetworkFee: tx.parentNetworkFee,
    signedTx: '',
    // requestedCustomFee: tx.requestedCustomFee,
    txid: tx.txid,
    tokenId: tx.tokenId,
    walletId: tx.walletId
  }
  return newTx
}
