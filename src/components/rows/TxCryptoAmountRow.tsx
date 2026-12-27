import { abs, gt, sub } from 'biggystring'
import type {
  EdgeCurrencyWallet,
  EdgeDenomination,
  EdgeTransaction
} from 'edge-core-js'
import * as React from 'react'
import { sprintf } from 'sprintf-js'

import { getFiatSymbol } from '../../constants/WalletAndCurrencyConstants'
import { useAsyncValue } from '../../hooks/useAsyncValue'
import { useDisplayDenom } from '../../hooks/useDisplayDenom'
import { displayFiatAmount } from '../../hooks/useFiatText'
import { lstrings } from '../../locales/strings'
import {
  getExchangeDenom,
  selectDisplayDenom
} from '../../selectors/DenominationSelectors'
import { useSelector } from '../../types/reactRedux'
import { getHistoricalCryptoRate } from '../../util/exchangeRates'
import {
  convertNativeToDisplay,
  convertNativeToExchange,
  getTxFeesByAsset,
  getTxNetworkFee,
  truncateDecimals
} from '../../util/utils'
import { EdgeRow } from './EdgeRow'

interface Props {
  transaction: EdgeTransaction
  wallet: EdgeCurrencyWallet
}

/**
 * Renders the crypto amount for a transaction object.
 * Used on the transaction details scene.
 */
export const TxCryptoAmountRow: React.FC<Props> = props => {
  const { transaction, wallet } = props
  const { allTokens, currencyInfo } = wallet.currencyConfig
  const { nativeAmount, swapData, tokenId } = transaction

  // The user may have deleted the custom token since this transaction:
  const token = tokenId == null ? currencyInfo : allTokens[tokenId]
  const currencyCode =
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    token == null ? transaction.currencyCode : token.currencyCode
  const displayName = token == null ? currencyCode : token.displayName

  // Find the denomination to use:
  const walletDefaultDenom: EdgeDenomination = useSelector(state =>
    tokenId == null
      ? getExchangeDenom(wallet.currencyConfig, tokenId)
      : selectDisplayDenom(state, wallet.currencyConfig, tokenId)
  )

  // Some chains charge the fee in another asset:
  const fee = React.useMemo(() => getTxNetworkFee(transaction), [transaction])
  const isOwnFee = fee.tokenId === tokenId || !gt(fee.nativeAmount, '0')
  const feeDisplayDenom = useDisplayDenom(wallet.currencyConfig, fee.tokenId)
  const defaultIsoFiat = useSelector(state => state.ui.settings.defaultIsoFiat)

  // Only a fee in another asset shows its fiat value:
  const isoDate = new Date(transaction.date * 1000).toISOString()
  const [feeRate = 0] = useAsyncValue(
    async () =>
      isOwnFee
        ? 0
        : await getHistoricalCryptoRate(
            currencyInfo.pluginId,
            fee.tokenId,
            defaultIsoFiat,
            isoDate
          ),
    [currencyInfo.pluginId, defaultIsoFiat, fee.tokenId, isOwnFee, isoDate]
  )

  const text = React.useMemo<string>(() => {
    const absoluteAmount = abs(nativeAmount)
    const direction = parseInt(nativeAmount) >= 0 ? 'receive' : 'send'
    // Many chains have an empty symbol:
    const mainnetSymbol =
      tokenId == null && walletDefaultDenom.symbol !== ''
        ? walletDefaultDenom.symbol
        : null
    // Nothing says how many decimals a deleted token has:
    const convertAmount = (amount: string): string =>
      token == null && gt(amount, '0')
        ? lstrings.transaction_details_unknown_amount
        : convertNativeToDisplay(walletDefaultDenom.multiplier)(amount)

    if (direction === 'receive') {
      const symbolString = mainnetSymbol ?? swapData?.payoutCurrencyCode ?? ''
      return `${symbolString} ${convertAmount(absoluteAmount)}`
    }

    // It's a send, so the symbol is weirdly different for some reason:
    const symbolString = mainnetSymbol ?? currencyCode
    const amountMinusFee = sub(
      absoluteAmount,
      getTxFeesByAsset(transaction).get(tokenId) ?? '0'
    )

    let feeString: string
    if (isOwnFee) {
      feeString = sprintf(
        lstrings.fragment_tx_detail_mining_fee_with_symbol,
        token == null
          ? convertAmount(fee.nativeAmount)
          : abs(truncateDecimals(convertAmount(fee.nativeAmount)))
      )
    } else {
      const { multiplier } = getExchangeDenom(
        wallet.currencyConfig,
        fee.tokenId
      )
      const feeFiat =
        feeRate * Number(convertNativeToExchange(multiplier)(fee.nativeAmount))
      const fiatText =
        feeFiat > 0
          ? ` (${getFiatSymbol(defaultIsoFiat)} ${displayFiatAmount(feeFiat)})`
          : ''
      feeString = sprintf(
        lstrings.fragment_tx_detail_mining_fee_with_denom,
        truncateDecimals(
          convertNativeToDisplay(feeDisplayDenom.multiplier)(fee.nativeAmount)
        ),
        `${feeDisplayDenom.name}${fiatText}`
      )
    }
    return `${symbolString} ${convertAmount(amountMinusFee)} (${feeString})`
  }, [
    currencyCode,
    defaultIsoFiat,
    fee,
    feeDisplayDenom,
    feeRate,
    isOwnFee,
    nativeAmount,
    swapData,
    token,
    tokenId,
    transaction,
    wallet.currencyConfig,
    walletDefaultDenom
  ])

  return (
    <EdgeRow
      rightButtonType="none"
      title={sprintf(lstrings.transaction_details_crypto_amount, displayName)}
      body={text}
    />
  )
}
