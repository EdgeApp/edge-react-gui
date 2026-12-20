import type { NavigationState, PartialState } from '@react-navigation/native'
import { floor, mul } from 'biggystring'
import { asMaybe } from 'cleaners'
import type {
  EdgeAccount,
  EdgeAssetAction,
  EdgeCurrencyWallet,
  EdgeParsedUri,
  EdgeSpendInfo,
  EdgeTokenId
} from 'edge-core-js'
import * as React from 'react'
import { Linking } from 'react-native'
import { sprintf } from 'sprintf-js'

import { ButtonsModal } from '../components/modals/ButtonsModal'
import { ConfirmContinueModal } from '../components/modals/ConfirmContinueModal'
import { FundAccountModal } from '../components/modals/FundAccountModal'
import {
  ErrorNoMatchingWallets,
  pickWallet,
  WalletListModal,
  type WalletListResult,
  type WalletListWalletResult
} from '../components/modals/WalletListModal'
import {
  Airship,
  showError,
  showToast,
  showToastSpinner
} from '../components/services/AirshipInstance'
import { guiPlugins } from '../constants/plugins/GuiPlugins'
import { SPECIAL_CURRENCY_INFO } from '../constants/WalletAndCurrencyConstants'
import { lstrings } from '../locales/strings'
import { pluginMaps } from '../pluginMaps'
import {
  executePlugin,
  fiatProviderDeeplinkHandler
} from '../plugins/gui/fiatPlugin'
import { asInitOptions } from '../plugins/ramps/moonpay/moonpayRampTypes'
import {
  createMoonpayMemo,
  fetchMoonpaySellOrder,
  makeMoonpaySellAction,
  MOONPAY_PROVIDER_ID,
  type MoonpaySellOrderResult
} from '../plugins/ramps/moonpay/moonpaySellOrder'
import { rampDeeplinkManager } from '../plugins/ramps/rampDeeplinkHandler'
import { getExchangeDenom } from '../selectors/DenominationSelectors'
import { config } from '../theme/appConfig'
import type { DeepLink } from '../types/DeepLinkTypes'
import type { Dispatch, RootState, ThunkAction } from '../types/reduxTypes'
import type { NavigationBase } from '../types/routerTypes'
import type { EdgeAsset, LinkPromoTab } from '../types/types'
import { CryptoAmount } from '../util/CryptoAmount'
import { saveE2eStackFromLink } from '../util/e2eStack'
import { getSurveyFields, withSurveyFields } from '../util/surveyLink'
import { logEvent } from '../util/tracking'
import { base58ToUuid, isEmail } from '../util/utils'
import { activatePromotion } from './AccountReferralActions'
import { checkAndShowLightBackupModal } from './BackupModalActions'
import { getRootNavigation, logoutRequest } from './LoginActions'
import { launchPaymentProto } from './PaymentProtoActions'
import { updateFiatPurchaseCount } from './RequestReviewActions'
import { doRequestAddress, handleWalletUris } from './ScanActions'

// These are the asset types that we'll manually check for when deep linking with a
// URI for the format edge://pay/bitcoin/[privateKey]
// Such assets will allow the user to auto create a wallet if they don't have one
const CREATE_WALLET_ASSETS: Record<string, EdgeAsset> = {
  bitcoin: { pluginId: 'bitcoin', tokenId: null },
  bitcoincash: { pluginId: 'bitcoincash', tokenId: null },
  litecoin: { pluginId: 'litecoin', tokenId: null },
  dogecoin: { pluginId: 'dogecoin', tokenId: null },
  dash: { pluginId: 'dash', tokenId: null }
}

/**
 * How much of the app must be loaded before a link can be handled,
 * from least to most demanding:
 *
 * - `loggedOut`: Nothing at all.
 * - `account`: A logged-in account with its settings.
 * - `referral`: Also the account referral state.
 * - `wallets`: Also every wallet in `activeWalletIds`.
 *
 * Wallets take by far the longest to load, so a link that merely navigates
 * should never wait for them.
 */
export type DeepLinkReadiness = 'loggedOut' | 'account' | 'referral' | 'wallets'

/** Compares two `DeepLinkReadiness` levels. Higher means more demanding. */
export const deepLinkReadinessRank: Record<DeepLinkReadiness, number> = {
  loggedOut: 0,
  account: 1,
  referral: 2,
  wallets: 3
}

/**
 * Returns the app state a link needs before `launchDeepLink` can follow it.
 * Keep this in sync with `handleLink` below - a link that reads
 * `account.currencyWallets` or opens a wallet picker needs `wallets`.
 */
export function getDeepLinkReadiness(link: DeepLink): DeepLinkReadiness {
  switch (link.type) {
    // We can always handle recovery links, and there is nothing to wait for
    // when there is nothing to do. A test stack needs nothing loaded either:
    // `saveE2eStackFromLink` refuses its link while an account is logged in
    // or a login is saved, so it only switches a device with no logged-in
    // account and no saved login (one never signed in, or cleared). Such a
    // device can still hold caches from its last stack, so whatever the app
    // caches from a stack service must carry its stack (`cacheStackTag`):
    case 'passwordRecovery':
    case 'noop':
    case 'e2eStack':
      return 'loggedOut'

    // These write the account referral state, which would clobber the real
    // `CreationReason.json` with default values if it hasn't loaded yet:
    case 'promotion':
      return 'referral'
    case 'affiliate': {
      const inner = getDeepLinkReadiness(link.link)
      return deepLinkReadinessRank[inner] > deepLinkReadinessRank.referral
        ? inner
        : 'referral'
    }

    // Tracking the open needs the account; navigation then waits for whatever
    // the campaign's own link needs, if it carries one:
    case 'marketing': {
      const inner =
        link.link == null ? 'account' : getDeepLinkReadiness(link.link)
      return deepLinkReadinessRank[inner] > deepLinkReadinessRank.account
        ? inner
        : 'account'
    }

    // These search `account.currencyWallets` or open a wallet picker, so a
    // half-loaded account would show an incomplete list or no match at all.
    // `walletConnect` belongs here because `WcConnectionsScene` opens the
    // picker as soon as it mounts with a uri:
    case 'azteco':
    case 'modal':
    case 'other':
    case 'paymentProto':
    case 'paymentRedirect':
    case 'requestAddress':
    case 'rewards':
    case 'send':
    case 'walletConnect':
      return 'wallets'

    // These check `state.ui.exchangeInfo` for a disabled plugin. That comes
    // from the info server, which has no readiness flag of its own, so they
    // keep waiting for wallets to give the fetch time to land:
    case 'fiatPlugin':
    case 'plugin':
      return 'wallets'

    // An `exchange` link that names an asset opens the wallet picker, so it
    // belongs with the group above; without one it only navigates:
    case 'rampCreate':
      return link.asset == null ? 'account' : 'wallets'
    case 'swap':
      return link.buyAsset == null && link.sellAsset == null
        ? 'account'
        : 'wallets'

    // Everything else just navigates, or hands off to an already-open scene:
    case 'edgeLogin':
    case 'fiatProvider':
    case 'price-change':
    case 'ramp':
    case 'scene':
      return 'account'
  }
}

/**
 * Digs the navigating link out of the wrappers that carry one. An `affiliate`
 * or `marketing` link activates a promotion or logs an open and then hands its
 * inner link to the same `handleLink`, so the checks that key off a link's
 * type have to read the inner one, exactly as `getDeepLinkReadiness` does.
 */
export function unwrapDeepLink(link: DeepLink): DeepLink {
  switch (link.type) {
    case 'affiliate':
      return unwrapDeepLink(link.link)
    case 'marketing':
      return link.link == null ? link : unwrapDeepLink(link.link)
    default:
      return link
  }
}

/**
 * The app has just received some of link,
 * so try to follow it if possible, or save it for later if not.
 */
// TODO: Remove NavigationBase dependency. Requires inversion of navigation
// control for v7 migration.
export function launchDeepLink(
  navigation: NavigationBase,
  link: DeepLink
): ThunkAction<Promise<boolean>> {
  return async (dispatch, getState) => {
    // Only the exchange links and the send link raise the pickers the drops
    // below protect, and they raise them from inside an `affiliate` or
    // `marketing` wrapper too, since that hands its inner link to the same
    // `handleLink`.
    // Dropping every link would lose a WalletConnect or payment link that
    // arrives from another app while one is up, since `DeepLinkingManager`
    // clears its pending slot before launching and ignores the result, and
    // those were handled before this guard existed.
    const innerType = unwrapDeepLink(link).type
    const isExchangeLink =
      innerType === 'rampCreate' || innerType === 'send' || innerType === 'swap'

    // DeepLinkingManager only launches a link once the app has the state it
    // needs, but promo card taps call in directly. A link that opens a wallet
    // picker must see the full wallet list, so wait for it here too; for the
    // manager's own calls this returns at once.
    if (getDeepLinkReadiness(link) === 'wallets') {
      const { account } = getState().core

      // Once an exchange link is being followed its picker may already be on
      // screen, so a newer one is dropped rather than stacking a second picker
      // and then overwriting the first link's promo and navigation.
      if (isExchangeLink && walletLinkAccount === account) return false

      // While wallets load nothing is on screen yet, so the latest link to
      // start waiting is the one followed, like the manager's single pending
      // slot. Repeated taps during the wait would otherwise stack pickers.
      const thisLink = ++latestWalletLink
      const loggedIn = await waitForWallets(account)
      if (!loggedIn || thisLink !== latestWalletLink) return false
      if (isExchangeLink && walletLinkAccount === account) return false

      if (isExchangeLink) walletLinkAccount = account
      try {
        return await handleLink(navigation, dispatch, getState(), link)
      } finally {
        if (isExchangeLink && walletLinkAccount === account) {
          walletLinkAccount = undefined
        }
      }
    }
    const state = getState()

    // An exchange link that names no asset opens no picker of its own, so it
    // never claims the slot above, but it does set the promo and the ramp
    // params that a picker already on screen is about to write. Drop it while
    // one is up, for the same reason the waiting path drops its own.
    if (isExchangeLink && walletLinkAccount === state.core.account) return false

    // It also supersedes an exchange link still waiting for wallets. This one
    // navigates now, and the waiting one would otherwise open its picker once
    // the wallets load and overwrite this link's promo and params.
    if (isExchangeLink) ++latestWalletLink

    return await handleLink(navigation, dispatch, state, link)
  }
}

/**
 * Counts links that waited for wallets, plus the exchange links that did not
 * need to. A waiting link is followed only if it is still the latest.
 */
let latestWalletLink = 0

/**
 * The account a link that opens a wallet picker is being followed for. Keyed
 * by account so a picker left unsettled by a logout cannot block the links of
 * whichever account logs in next.
 */
let walletLinkAccount: EdgeAccount | undefined

/** The wallet wait in progress, shared by every link that arrives during it. */
let walletWait: { account: EdgeAccount; loaded: Promise<boolean> } | undefined

/**
 * Resolve once every active wallet has loaded or failed to load: true while
 * still logged in, false if the account logged out first. Picking a wallet
 * against a partial list offers to create one the account already has.
 *
 * Links arriving during one wait share it, so repeated taps hold a single set
 * of watchers, and a logout releases them. A wallet that never settles holds
 * that one wait until logout, as it holds DeepLinkingManager's own queue.
 */
export async function waitForWallets(account: EdgeAccount): Promise<boolean> {
  if (walletWait?.account !== account) {
    const loaded = watchWallets(account)
    walletWait = { account, loaded }
    loaded
      .finally(() => {
        if (walletWait?.loaded === loaded) walletWait = undefined
      })
      .catch(() => {})
  }
  return await walletWait.loaded
}

async function watchWallets(account: EdgeAccount): Promise<boolean> {
  return await new Promise<boolean>(resolve => {
    let settled = false
    const cleanups: Array<() => void> = []
    const check = (): void => {
      if (settled) return
      const done =
        !account.loggedIn ||
        account.activeWalletIds.every(
          walletId =>
            account.currencyWallets[walletId] != null ||
            account.currencyWalletErrors[walletId] != null
        )
      if (!done) return
      settled = true
      for (const cleanup of cleanups) cleanup()
      resolve(account.loggedIn)
    }
    cleanups.push(
      account.watch('loggedIn', check),
      account.watch('activeWalletIds', check),
      account.watch('currencyWallets', check),
      account.watch('currencyWalletErrors', check)
    )
    // A wallet may have finished before the watchers were in place:
    check()
  })
}

/**
 * False if neither this navigator nor one mounted inside it has the scene.
 * `DeepLinkingManager` borrows the login scene's navigation prop, which does
 * not report what is mounted inside `edgeApp`. Any scene might be there.
 */
function mightHaveScene(
  state: NavigationState | PartialState<NavigationState>,
  sceneName: string
): boolean {
  return (
    // A navigator that has not mounted yet has no route names:
    state.routeNames?.includes(sceneName) === true ||
    state.routes.some(route =>
      route.state != null
        ? mightHaveScene(route.state, sceneName)
        : route.name === 'edgeApp'
    )
  )
}

/**
 * Follow a link.
 * @returns false when the user backed out of a prompt the link raised (a
 * wallet picker they dismissed), or when the link was refused with an error
 * message. Callers can then leave whatever surface sent them here untouched.
 * True otherwise.
 */
async function handleLink(
  navigation: NavigationBase,
  dispatch: Dispatch,
  state: RootState,
  link: DeepLink
): Promise<boolean> {
  const { account, context, disklet } = state.core
  const { defaultIsoFiat } = state.ui.settings
  const { currencyWallets } = account
  const deviceId = base58ToUuid(context.clientId)

  switch (link.type) {
    case 'edgeLogin':
      navigation.push('edgeLogin', {
        lobbyId: link.lobbyId
      })
      break

    case 'passwordRecovery':
      await dispatch(
        logoutRequest(navigation, {
          passwordRecoveryKey: link.passwordRecoveryKey
        })
      )
      break

    case 'e2eStack': {
      const { title, message } = await saveE2eStackFromLink(
        link.name,
        disklet,
        {
          // The placeholder account before a login has no `loggedIn`:
          loggedIn: Boolean(account.loggedIn),
          localUserCount: context.localUsers.length
        }
      )
      await Airship.show<'ok' | undefined>(bridge => (
        <ButtonsModal
          bridge={bridge}
          title={title}
          message={message}
          buttons={{ ok: { label: lstrings.string_ok } }}
        />
      ))
      break
    }

    case 'plugin': {
      const { pluginId, path, query } = link
      const plugin = guiPlugins[pluginId]
      if (plugin?.pluginId == null || plugin?.pluginId === 'custom') {
        showError(`No plugin named "${pluginId}" exists`)
        return false
      }

      // Check the disabled status:
      if (
        state.ui.exchangeInfo.buy.disablePlugins[pluginId] === true ||
        state.ui.exchangeInfo.sell.disablePlugins[pluginId] === true
      ) {
        showError(`Plugin "${pluginId}" is disabled`)
        return false
      }

      navigation.push('pluginView', {
        plugin,
        deepPath: path,
        deepQuery: query
      })
      break
    }

    case 'fiatPlugin': {
      const {
        direction = 'buy',
        paymentType = 'credit',
        pluginId,
        providerId
      } = link
      const plugin = guiPlugins[pluginId]
      if (plugin?.nativePlugin == null) {
        showError(new Error(`No fiat plugin named "${pluginId}" exists`))
        return false
      }

      // Check the disabled status:
      const disableProviders =
        state.ui.exchangeInfo[direction].disablePlugins[pluginId] ?? {}
      if (disableProviders === true) {
        showError(`Plugin "${pluginId}" is disabled`)
        return false
      }

      await executePlugin({
        account,
        defaultIsoFiat,
        deviceId,
        disablePlugins: disableProviders,
        disklet,
        guiPlugin: plugin,
        direction,
        regionCode: { countryCode: state.ui.settings.countryCode },
        paymentType,
        providerId,
        navigation,
        onLogEvent: (event, values) => {
          dispatch(logEvent(event, values))
        },
        dispatch
      })
      break
    }

    // NOTE: We MUST keep 'fiatProvider' case around indefinitely for backwards compatibility
    // because some buy/sell providers manage the callback URL state (e.g. Simplex).
    // This means we can never really change the callback URL for those providers without
    // breaking the older versions of the app which do not have the ramp plugins.
    // Only until those providers become deprecated or accept parameterized callback URLs,
    // can we remove this deeplink handling.
    case 'fiatProvider': {
      // Handle with ramp deeplink manager first for backward compatibility
      // of some fiat providers (e.g. Simplex) because we cannot upgrade those
      // providers to use the new `/ramp/` deeplink format..
      const result = rampDeeplinkManager.handleDeeplink({
        ...link,
        type: 'ramp'
      })
      if (result.success) {
        break
      }
      // Handle with legacy fiat plugin handler
      return fiatProviderDeeplinkHandler(link)
    }

    case 'promotion':
      await dispatch(activatePromotion(link.installerId ?? ''))
      break

    case 'affiliate':
      await dispatch(activatePromotion(link.installerId))
      return await handleLink(navigation, dispatch, state, link.link)

    case 'requestAddress':
      await doRequestAddress(navigation, state.core.account, dispatch, link)
      break

    case 'send': {
      const { asset, stealth } = link
      const result = await pickSendWallet(account, navigation, asset)
      if (result == null) return false

      // The same entry as the balance card's Send button, so the scene shows
      // the same first-send scam warning. A link without `stealth=true` leaves
      // the param off rather than false, so the scene starts the toggle the
      // way it does for any other plain entry.
      navigation.push('send2', {
        walletId: result.walletId,
        tokenId: result.tokenId,
        hiddenFeaturesMap: { scamWarning: false },
        stealth: stealth ? true : undefined
      })
      break
    }

    case 'swap': {
      const { buyAsset, sellAsset, promoId } = link

      // Sell side first, and each picker says which side it is asking for: a
      // link that names both assets raises two pickers back to back, and an
      // unlabelled pair is indistinguishable.
      const fromResult = await pickLinkedWallet(
        account,
        navigation,
        sellAsset,
        lstrings.select_src_wallet
      )
      if (fromResult === null) return false
      const toResult = await pickLinkedWallet(
        account,
        navigation,
        buyAsset,
        lstrings.select_recv_wallet
      )
      if (toResult === null) return false
      dispatch({
        type: 'LINK_PROMO/SET',
        data: {
          linkPromo: promoId == null ? null : { promoId, tab: 'swapTab' }
        }
      })

      // A link that named no asset leaves every id undefined, which clears the
      // scene's selection the same way a bare `edge://swap` does on develop: a
      // nested navigate rebuilds the child action from its params alone, and
      // `swapCreate` declares no `initialParams` for the router to merge.
      navigation.navigate('swapTab', {
        screen: 'swapCreate',
        params: {
          fromWalletId: fromResult?.walletId,
          fromTokenId: fromResult?.tokenId,
          toWalletId: toResult?.walletId,
          toTokenId: toResult?.tokenId
        }
      })
      break
    }

    case 'azteco': {
      const result = await pickWallet({
        account,
        assets: [{ pluginId: 'bitcoin', tokenId: null }],
        navigation,
        showCreateWallet: true
      })
      if (result?.type !== 'wallet') return false
      const wallet = account.currencyWallets[result.walletId]
      if (wallet == null) break

      if (checkAndShowLightBackupModal(account, navigation)) break

      const [address] = await wallet.getAddresses({ tokenId: null })
      if (address == null) {
        showError(lstrings.alert_deep_link_no_wallet_for_uri)
        return false
      }
      const response = await fetch(`${link.uri}${address.publicAddress}`)
      if (response.ok) {
        showToast(lstrings.azteco_success)
      } else if (response.status === 400) {
        showError(lstrings.azteco_invalid_code)
      } else {
        showError(lstrings.azteco_service_unavailable)
      }
      navigation.navigate('home')
      if (!response.ok) {
        const text = await response.text()
        console.warn(`Azteco redeem failed ${response.status}: ${text}`)
      }
      return response.ok
    }

    case 'walletConnect':
      navigation.push('wcConnections', {
        uri: link.uri
      })
      break

    case 'paymentProto':
      await launchPaymentProto(navigation, account, link.uri, {
        hideScamWarning: false
      })
      break

    case 'paymentRedirect': {
      // A provider sell-completion redirect (MoonPay's "Send with Edge"
      // button), which asks the user to deposit crypto for a pending sell
      // order. The link is a URL anybody can write, and it names the currency
      // by a ticker several networks share. So the link only identifies the
      // order: the asset, deposit address, tag and amount all come from the
      // provider's own record of it, and the Send scene opens only while the
      // provider is still waiting for that deposit. Anything that cannot be
      // confirmed sends nothing.
      const { transactionId } = link
      // Links from orders created before the provider was in the path are MoonPay:
      const fiatProviderId = link.providerId ?? MOONPAY_PROVIDER_ID

      // MoonPay is the only provider whose orders can be looked up. A link that
      // names another provider, or no order at all, cannot be confirmed:
      const initOptions = asMaybe(asInitOptions)(pluginMaps.rampPlugins.moonpay)
      const order: MoonpaySellOrderResult =
        transactionId == null ||
        fiatProviderId !== MOONPAY_PROVIDER_ID ||
        initOptions?.apiKey == null
          ? { type: 'error', reason: 'lookupFailed' }
          : await showToastSpinner(
              lstrings.payment_redirect_checking_order,
              fetchMoonpaySellOrder(account, transactionId, {
                apiKey: initOptions.apiKey,
                apiUrl: initOptions.apiUrl
              })
            )

      dispatch(
        logEvent('Sell_Payment_Redirect', {
          fiatProviderId,
          orderId: transactionId,
          orderStatus: order.type === 'error' ? order.reason : order.status
        })
      )

      if (order.type !== 'open') {
        await showPaymentRedirectNotice(
          order.type === 'paid'
            ? 'paid'
            : order.type === 'notOpen'
            ? 'closed'
            : order.reason === 'notOwned'
            ? 'notOwned'
            : 'unverified'
        )
        break
      }

      const { asset, depositAddress, addressTag, exchangeAmount } = order
      const { pluginId, tokenId } = asset
      if (
        link.asset != null &&
        (link.asset.pluginId !== pluginId || link.asset.tokenId !== tokenId)
      ) {
        console.warn(
          `Payment redirect names ${link.asset.pluginId} but the order is on ${pluginId}. Using the order.`
        )
      }

      // Exactly one asset, so the picker lists wallets on the order's network and
      // no other wallet that happens to share the ticker:
      const result = await pickWallet({
        account,
        assets: [asset],
        navigation,
        showCreateWallet: true
      })
      if (result?.type !== 'wallet') return false
      const wallet = account.currencyWallets[result.walletId]
      if (wallet == null) break

      // MoonPay can still report the order as waiting for a while after the
      // deposit goes out, and the emailed link must not offer a second send:
      if (
        transactionId != null &&
        (await hasSellDeposit(wallet, tokenId, transactionId))
      ) {
        await showPaymentRedirectNotice('paid')
        break
      }

      const { multiplier } = getExchangeDenom(wallet.currencyConfig, tokenId)
      const nativeAmount = floor(mul(exchangeAmount, multiplier), 0)

      // Record the deposit as a sell, as the in-app sell flow does. An order
      // with no quote has nothing to record, and is sent as a plain spend:
      const assetAction: EdgeAssetAction = { assetActionType: 'sell' }
      const savedAction =
        initOptions == null || transactionId == null
          ? undefined
          : makeMoonpaySellAction(order, {
              orderId: transactionId,
              nativeAmount,
              sellWidgetUrl: initOptions.sellWidgetUrl
            })

      const spendInfo: EdgeSpendInfo = {
        tokenId,
        ...(savedAction == null ? {} : { assetAction, savedAction }),
        spendTargets: [{ publicAddress: depositAddress, nativeAmount }],
        memos:
          addressTag == null
            ? undefined
            : [createMoonpayMemo(pluginId, addressTag)]
      }

      navigation.push('send2', {
        walletId: wallet.id,
        tokenId,
        spendInfo,
        // The order fixes all three, so none of them is the user's to change:
        lockTilesMap: { address: true, amount: true, wallet: true },
        hiddenFeaturesMap: { scamWarning: false },
        // The Send scene pops itself before calling this:
        onDone: async (error, edgeTransaction) => {
          if (error != null || edgeTransaction == null) return

          dispatch(
            logEvent('Sell_Success', {
              conversionValues: {
                conversionType: 'sell',
                destFiatAmount: order.fiatAmount ?? '0',
                destFiatCurrencyCode: `iso:${order.fiatCurrencyCode ?? ''}`,
                sourceAmount: new CryptoAmount({
                  currencyConfig: wallet.currencyConfig,
                  tokenId,
                  exchangeAmount
                }),
                fiatProviderId,
                orderId: transactionId
              }
            })
          )
          dispatch(updateFiatPurchaseCount()).catch(() => {})

          // Tokens get the action saved again once the transaction exists,
          // as the in-app sell flow does. The deposit is already sent, so a
          // failure here must not read as a failed send:
          if (tokenId != null && savedAction != null) {
            await wallet
              .saveTxAction({
                txid: edgeTransaction.txid,
                tokenId,
                assetAction,
                savedAction
              })
              .catch((error: unknown) => {
                console.warn(`Saving the sell action failed: ${String(error)}`)
              })
          }

          navigation.push('transactionDetails', {
            edgeTransaction,
            walletId: wallet.id
          })
        }
      })
      break
    }

    case 'price-change': {
      const { pluginId, body } = link
      const currencyCode =
        account.currencyConfig[pluginId].currencyInfo.currencyCode
      let result
      if (config.disableSwaps === true) {
        result = await Airship.show<'buy' | 'sell' | undefined>(bridge => (
          <ButtonsModal
            bridge={bridge}
            title={lstrings.price_change_notification}
            message={`${body} ${sprintf(
              lstrings.price_change_buy_sell_trade,
              currencyCode
            )}`}
            buttons={{
              buy: { label: lstrings.title_buy, type: 'secondary' },
              sell: { label: lstrings.title_sell }
            }}
          />
        ))
      } else {
        result = await Airship.show<'buy' | 'sell' | 'exchange' | undefined>(
          bridge => (
            <ButtonsModal
              bridge={bridge}
              title={lstrings.price_change_notification}
              message={`${body} ${sprintf(
                lstrings.price_change_buy_sell_trade,
                currencyCode
              )}`}
              buttons={{
                buy: { label: lstrings.title_buy, type: 'secondary' },
                sell: { label: lstrings.title_sell },
                exchange: { label: lstrings.buy_crypto_modal_exchange }
              }}
            />
          )
        )
      }

      if (result === 'buy') {
        navigation.navigate('buyTab', { screen: 'pluginListBuy', params: {} })
      } else if (result === 'sell') {
        navigation.navigate('sellTab', { screen: 'pluginListSell', params: {} })
      } else if (result === 'exchange') {
        navigation.navigate('swapTab', { screen: 'swapCreate' })
      }

      break
    }

    case 'marketing': {
      // The user opened the app from a marketing push. Report it so the
      // campaign's open rate can be tracked. The send UI lives in the internal
      // tools project; the campaignId rides in the push notification payload.
      dispatch(
        logEvent('Push_Notification_Opened', {
          campaignId: link.campaignId
        })
      )
      // Optional navigation: delegate to the shared handler, mirroring the
      // affiliate link. Unsupported targets fall through its existing guards.
      if (link.link != null) {
        const innerLink = withSurveyFields(link.link, () =>
          getSurveyFields(state, 'push')
        )
        return await handleLink(navigation, dispatch, state, innerLink)
      }
      break
    }

    case 'other': {
      const matchingWalletIdsAndUris: Array<{
        walletId: string
        parsedUri: EdgeParsedUri
        tokenId: EdgeTokenId
      }> = []
      const assets: EdgeAsset[] = []

      const parseWallets = async (): Promise<void> => {
        // Try to parse with all wallets
        for (const wallet of Object.values(currencyWallets)) {
          const { pluginId } = wallet.currencyInfo
          // Ignore disabled wallets:
          const { keysOnlyMode = false } = SPECIAL_CURRENCY_INFO[pluginId] ?? {}
          if (keysOnlyMode) continue
          const parsedUri = await wallet
            .parseUri(link.uri)
            .catch((_: unknown) => undefined)
          if (parsedUri != null) {
            const { tokenId = null } = parsedUri
            matchingWalletIdsAndUris.push({
              walletId: wallet.id,
              parsedUri,
              tokenId
            })
            assets.push({ pluginId, tokenId })
          }
        }
      }

      const promise = parseWallets()
      await showToastSpinner(lstrings.scan_parsing_link, promise)

      // Check if this is an email for Tron USDT and show warning for potential
      // PIX send
      if (
        isEmail(link.uri) &&
        assets.find(
          asset =>
            asset.pluginId === 'tron' &&
            asset.tokenId === 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
        ) != null
      ) {
        const approved = await Airship.show<boolean>(bridge => (
          <ConfirmContinueModal
            bridge={bridge}
            title={lstrings.warning_sending_pix_to_email_title}
            body={lstrings.warning_sending_pix_to_email_body}
            warning
            isSkippable
          />
        ))
        if (!approved) {
          return false
        }
      }

      // Check if the uri matches one of the wallet types that we could create. In such a case, link.uri
      // would be of the format 'dogecoin:QUE1U9n3kMYR...'
      const [linkCurrency] = link.uri.split(':')
      const createWalletAsset = CREATE_WALLET_ASSETS[linkCurrency]

      if (matchingWalletIdsAndUris.length === 0 && createWalletAsset == null) {
        showToast(lstrings.alert_deep_link_no_wallet_for_uri)
        return false
      }

      if (matchingWalletIdsAndUris.length === 1) {
        const { walletId, parsedUri } = matchingWalletIdsAndUris[0]
        await dispatch(
          handleWalletUris(navigation, currencyWallets[walletId], parsedUri)
        )
        break
      }

      if (createWalletAsset != null) {
        assets.push(createWalletAsset)
      }

      const result = await pickWallet({
        account,
        assets,
        navigation,
        showCreateWallet: true
      })
      if (result?.type !== 'wallet') return false
      const wallet = account.currencyWallets[result.walletId]
      if (wallet == null) break

      // Re-parse the uri with the final chosen wallet
      // just in case this was a URI for a wallet we didn't have:
      const finalParsedUri = await wallet.parseUri(link.uri)
      await dispatch(handleWalletUris(navigation, wallet, finalParsedUri))
      break
    }

    case 'scene': {
      // Navigating to an unknown scene does nothing in a release build:
      const rootState = getRootNavigation(navigation).getState()
      if (!mightHaveScene(rootState, link.sceneName)) {
        showError(
          `Deep link failed. Unable to navigate to: '${link.sceneName}'`
        )
        return false
      }
      navigation.navigate(link.sceneName as any, link.query as any)
      break
    }

    case 'modal': {
      switch (link.modalName) {
        case 'fundAccount':
          await Airship.show(bridge => (
            <FundAccountModal bridge={bridge} navigation={navigation} />
          ))
          break
        default:
          showError(`Unknown modal: '${link.modalName}'`)
          return false
      }
      break
    }

    case 'rampCreate': {
      // Open the ramps buy/sell flow, optionally pinning a provider and payment
      // type to the top of the quote results. The pin lives in the navigation
      // params only: nothing is written to the account referral state, and a
      // pin that matches no quote degrades to the normal ordering.
      const { direction, providerId, paymentType, asset, promoId } = link

      // A null result means the user backed out of the wallet picker, so do
      // not push them into the flow anyway. Resolve before stashing the promo
      // id, so a dismissed picker leaves no id behind to mis-attribute a later
      // conversion.
      const forcedWalletResult = await pickLinkedWallet(
        account,
        navigation,
        asset
      )
      if (forcedWalletResult === null) return false
      const rampTab = direction === 'buy' ? 'buyTab' : 'sellTab'
      dispatch({
        type: 'LINK_PROMO/SET',
        data: { linkPromo: promoId == null ? null : { promoId, tab: rampTab } }
      })

      if (direction === 'buy') {
        navigation.navigate('buyTab', {
          screen: 'pluginListBuy',
          params: { providerId, paymentType, forcedWalletResult }
        })
      } else {
        navigation.navigate('sellTab', {
          screen: 'pluginListSell',
          params: { providerId, paymentType, forcedWalletResult }
        })
      }
      break
    }

    case 'ramp': {
      const result = rampDeeplinkManager.handleDeeplink(link)
      if (!result.success) {
        showError(result.error)
      }
      return result.success
    }

    case 'rewards': {
      const { pluginId, tokenId } = link

      // Choose wallet:
      const walletListResult = await pickWallet({
        account,
        assets: [{ pluginId, tokenId }],
        navigation,
        showCreateWallet: true
      })
      if (walletListResult?.type !== 'wallet') return false
      const { walletId } = walletListResult
      const wallet = account.currencyWallets[walletId]
      const { publicAddress } = (await wallet.getAddresses({ tokenId }))[0]
      const { currencyCode } =
        tokenId == null
          ? account.currencyConfig[pluginId].currencyInfo
          : account.currencyConfig[pluginId].allTokens[tokenId]

      // Encode data:
      const data = btoa(`edgerewards|${publicAddress}|${currencyCode}`)

      // Open URL:
      await Linking.openURL(`https://edge.app/rewards/?data=${data}`)
      break
    }

    default:
      break
  }
  return true
}

const PAYMENT_REDIRECT_NOTICES = {
  paid: {
    title: lstrings.payment_redirect_order_paid_title,
    message: lstrings.payment_redirect_order_paid_message
  },
  closed: {
    title: lstrings.payment_redirect_order_closed_title,
    message: lstrings.payment_redirect_order_closed_message
  },
  notOwned: {
    title: lstrings.payment_redirect_not_owned_title,
    message: lstrings.payment_redirect_not_owned_message
  },
  unverified: {
    title: lstrings.payment_redirect_unverified_title,
    message: lstrings.payment_redirect_unverified_message
  }
}

/** Tell the user why a sell link opened no Send scene. */
async function showPaymentRedirectNotice(
  notice: keyof typeof PAYMENT_REDIRECT_NOTICES
): Promise<void> {
  const { title, message } = PAYMENT_REDIRECT_NOTICES[notice]
  await Airship.show<'ok' | undefined>(bridge => (
    <ButtonsModal
      bridge={bridge}
      title={title}
      message={message}
      buttons={{ ok: { label: lstrings.string_ok } }}
    />
  ))
}

/**
 * True when the wallet's recent transactions include a deposit already
 * recorded for this sell order. A failed read counts as no deposit, since the
 * provider's order status already gates the send.
 */
async function hasSellDeposit(
  wallet: EdgeCurrencyWallet,
  tokenId: EdgeTokenId,
  orderId: string
): Promise<boolean> {
  const stream = wallet.streamTransactions({ batchSize: 50, tokenId })
  try {
    const result = await stream.next()
    if (result.done === true) return false
    return result.value.some(
      tx =>
        tx.savedAction?.actionType === 'fiat' &&
        tx.savedAction.orderId === orderId
    )
  } catch (error: unknown) {
    console.warn(`Reading recent transactions failed: ${String(error)}`)
    return false
  } finally {
    if (stream.return != null) {
      await stream.return().catch((error: unknown) => {
        console.warn(`Closing the transaction stream failed: ${String(error)}`)
      })
    }
  }
}

/**
 * Resolve a deep link's asset to one of the account's wallets, offering to
 * create one when the account holds none for that asset. Returns undefined
 * when there is nothing to pre-select, and null when the user dismissed the
 * picker, which callers treat as "do not navigate".
 */
async function pickLinkedWallet(
  account: EdgeAccount,
  // Taken from `pickWallet` rather than named directly, so this follows the
  // v7 navigation migration instead of pinning the deprecated flat type.
  navigation: Parameters<typeof pickWallet>[0]['navigation'],
  asset: EdgeAsset | undefined,
  headerTitle?: string
): Promise<WalletListWalletResult | undefined | null> {
  if (asset == null) return undefined

  // An asset this build cannot resolve at all gets no pre-selection, and the
  // flow still opens. `pickWallet` would otherwise raise a picker with nothing
  // in it, and dismissing that picker aborts the navigation, so a partner link
  // naming a typo'd plugin id, a contract missing from `allTokens`, or a chain
  // this build does not ship would dead-end instead of degrading.
  const currencyConfig = account.currencyConfig[asset.pluginId]
  if (currencyConfig == null) return undefined
  if (
    asset.tokenId != null &&
    currencyConfig.allTokens[asset.tokenId] == null
  ) {
    return undefined
  }

  const result = await pickWallet({
    account,
    assets: [asset],
    headerTitle,
    navigation,
    showCreateWallet: true
  })
  return result?.type === 'wallet' ? result : null
}

/**
 * Pick the wallet a send link sends from. A named asset narrows the picker to
 * that asset, auto-picking a lone match. With no asset, or none of the user's
 * wallets holding it, the user picks from every wallet, the same picker the
 * balance card's Send button opens. There are no create-wallet rows: a new
 * wallet is empty, so there is nothing to send from it. Returns undefined when
 * the user dismissed the picker.
 */
async function pickSendWallet(
  account: EdgeAccount,
  navigation: Parameters<typeof pickWallet>[0]['navigation'],
  asset: EdgeAsset | undefined
): Promise<WalletListWalletResult | undefined> {
  if (asset != null) {
    try {
      const result = await pickWallet({
        account,
        assets: [asset],
        headerTitle: lstrings.select_wallet_to_send_from,
        navigation
      })
      return result?.type === 'wallet' ? result : undefined
    } catch (error: unknown) {
      if (!(error instanceof Error) || error.message !== ErrorNoMatchingWallets)
        throw error
    }
  }

  const result = await Airship.show<WalletListResult>(bridge => (
    <WalletListModal
      bridge={bridge}
      headerTitle={lstrings.select_wallet_to_send_from}
      navigation={navigation}
    />
  ))
  return result?.type === 'wallet' ? result : undefined
}

/**
 * Release the promo attribution a deep link or promo card set, because the
 * user left the tab that entry opened without converting.
 *
 * The live slice is re-read here rather than captured by the caller: by the
 * time a tab blurs, a newer link may already have claimed the attribution for
 * a different tab, and the tab being left must not take it. Comparing `tab` is
 * what distinguishes "this entry was abandoned" from "a newer entry replaced
 * it", which is why `LinkPromo` carries the tab at all.
 */
export function releaseLinkPromo(tab: LinkPromoTab): ThunkAction<void> {
  return (dispatch, getState) => {
    if (getState().linkPromo?.tab !== tab) return
    dispatch({ type: 'LINK_PROMO/SET', data: { linkPromo: null } })
  }
}
