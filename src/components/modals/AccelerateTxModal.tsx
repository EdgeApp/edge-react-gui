import { abs, lt, sub } from 'biggystring'
import type {
  EdgeCurrencyWallet,
  EdgeDenomination,
  EdgeTransaction
} from 'edge-core-js'
import React, { PureComponent } from 'react'
import { View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'

import type { GuiExchangeRates } from '../../actions/ExchangeRateActions'
import { lstrings } from '../../locales/strings'
import {
  getExchangeDenom,
  selectDisplayDenom
} from '../../selectors/DenominationSelectors'
import { useSelector } from '../../types/reactRedux'
import { saveSentTransaction } from '../../util/sentTransactions'
import {
  convertTransactionFeeToDisplayFee,
  getTxFeesByAsset
} from '../../util/utils'
import { WarningCard } from '../cards/WarningCard'
import { EdgeRow } from '../rows/EdgeRow'
import {
  cacheStyles,
  type Theme,
  type ThemeProps,
  useTheme
} from '../services/ThemeContext'
import { UnscaledText } from '../text/UnscaledText'
import { Paragraph } from '../themed/EdgeText'
import { SafeSlider } from '../themed/SafeSlider'
import { EdgeModal } from './EdgeModal'

interface OwnProps {
  acceleratedTx: EdgeTransaction
  bridge: AirshipBridge<EdgeTransaction | null>
  replacedTx: EdgeTransaction
  wallet: EdgeCurrencyWallet
}
interface StateProps {
  exchangeRates: GuiExchangeRates
  isoFiatCurrencyCode: string
  feeDisplayDenomination: EdgeDenomination
}
type Props = OwnProps & StateProps & ThemeProps

interface State {
  error?: Error
  status: 'confirming' | 'sending' | 'sent'
  mounted: boolean
}

export class AccelerateTxModalComponent extends PureComponent<Props, State> {
  constructor(props: Props) {
    super(props)

    this.state = {
      error: undefined,
      status: 'confirming',
      mounted: true
    }
  }

  signBroadcastAndSave = async (): Promise<void> => {
    const { acceleratedTx, wallet } = this.props

    this.setState({ status: 'sending' })

    try {
      // Sign, broadcast, and save the accelerated transaction
      const signedTx = await wallet.signTx(acceleratedTx)
      await wallet.broadcastTx(signedTx)
      await saveSentTransaction(wallet, signedTx)

      if (this.state.mounted) {
        this.setState({ status: 'sent' })
      }
      this.closeModal(signedTx)
    } catch (error: unknown) {
      if (this.state.mounted) {
        this.closeModal(
          null,
          error instanceof Error ? error : new Error(String(error))
        )
      }
    }
  }

  closeModal = (signedTx: EdgeTransaction | null, err?: Error): void => {
    this.setState({
      mounted: false
    })
    if (err != null) this.props.bridge.reject(err)
    else this.props.bridge.resolve(signedTx)
  }

  handleCancel = (): void => {
    this.closeModal(null)
  }

  handleConfirmation = async (reset: () => void): Promise<void> => {
    try {
      await this.signBroadcastAndSave()
    } finally {
      reset()
    }
  }

  getTxFeeDisplay = (edgeTransaction: EdgeTransaction): string => {
    const {
      exchangeRates,
      feeDisplayDenomination,
      wallet,
      isoFiatCurrencyCode
    } = this.props

    const feeDefaultDenomination = getExchangeDenom(wallet.currencyConfig, null)
    const transactionFee = convertTransactionFeeToDisplayFee(
      wallet.currencyInfo.pluginId,
      {
        tokenId: null,
        nativeAmount: getTxFeesByAsset(edgeTransaction).get(null) ?? '0'
      },
      isoFiatCurrencyCode,
      exchangeRates,
      feeDisplayDenomination,
      feeDefaultDenomination
    )

    const feeSyntax = `${transactionFee.cryptoSymbol ?? ''} ${
      transactionFee.cryptoAmount
    } (${transactionFee.fiatSymbol ?? ''} ${transactionFee.fiatAmount})`

    return feeSyntax
  }

  render(): React.ReactElement {
    const { acceleratedTx, bridge, replacedTx, theme } = this.props
    const { error, status } = this.state

    const styles = getStyles(theme)

    const oldFee = this.getTxFeeDisplay(replacedTx)
    const newFee = this.getTxFeeDisplay(acceleratedTx)

    const isLowerAmount = lt(
      getTxSendAmount(acceleratedTx),
      getTxSendAmount(replacedTx)
    )
    const isSending = status === 'sending'

    return (
      <EdgeModal
        bridge={bridge}
        // Closing would hide how a send that is already underway ends:
        onCancel={isSending ? undefined : this.handleCancel}
        title={lstrings.transaction_details_accelerate_transaction_header}
      >
        <Paragraph>
          {lstrings.transaction_details_accelerate_transaction_instructional}
        </Paragraph>
        <View style={styles.container}>
          <EdgeRow
            title={
              lstrings.transaction_details_accelerate_transaction_old_fee_title
            }
            body={oldFee}
          />
          {newFee == null ? null : (
            <EdgeRow
              title={
                lstrings.transaction_details_accelerate_transaction_new_fee_title
              }
              body={newFee}
            />
          )}
        </View>
        {isLowerAmount ? (
          <WarningCard
            title={
              lstrings.transaction_details_accelerate_transaction_lower_amount_tx_title
            }
            points={[
              lstrings.transaction_details_accelerate_transaction_lower_amount_tx_message
            ]}
            marginRem={[1.5, 1]}
          />
        ) : null}
        {error == null ? null : (
          <View style={styles.error}>
            <UnscaledText style={styles.errorText} numberOfLines={3}>
              {error.message}
            </UnscaledText>
          </View>
        )}
        <View style={styles.container}>
          <SafeSlider
            disabled={isSending || error != null}
            onSlidingComplete={this.handleConfirmation}
            disabledText={
              lstrings.transaction_details_accelerate_transaction_slider_disabled
            }
          />
        </View>
      </EdgeModal>
    )
  }
}

const getStyles = cacheStyles((theme: Theme) => ({
  loadingContianer: {
    height: theme.rem(20)
  },
  error: {
    marginVertical: theme.rem(0.5)
  },
  errorText: {
    textAlign: 'center',
    color: theme.negativeText
  },
  loading: {
    flex: 1,
    alignSelf: 'center'
  },
  container: {
    maxHeight: theme.rem(20),
    marginVertical: theme.rem(0.5)
  }
}))

export const AccelerateTxModal: React.FC<OwnProps> = props => {
  const theme = useTheme()

  const exchangeRates = useSelector(state => state.exchangeRates)
  const feeDisplayDenomination = useSelector(state =>
    selectDisplayDenom(state, props.wallet.currencyConfig, null)
  )
  const isoFiatCurrencyCode = useSelector(
    state => state.ui.settings.defaultIsoFiat
  )

  return (
    <AccelerateTxModalComponent
      {...props}
      exchangeRates={exchangeRates}
      feeDisplayDenomination={feeDisplayDenomination}
      isoFiatCurrencyCode={isoFiatCurrencyCode}
      theme={theme}
    />
  )
}

function getTxSendAmount(edgeTransaction: EdgeTransaction): string {
  // Transaction amounts are negative for send transactions
  const nativeAmount = abs(edgeTransaction.nativeAmount)
  const feeAmount = getTxFeesByAsset(edgeTransaction).get(null) ?? '0'
  return sub(nativeAmount, feeAmount)
}
