import { toBns } from 'biggystring'
import * as React from 'react'
import { View } from 'react-native'
import { sprintf } from 'sprintf-js'

import { formatFiatString } from '../../hooks/useFiatText'
import { lstrings } from '../../locales/strings'
import {
  getQuoteMarketDelta,
  type QuoteMarketDelta
} from '../../plugins/ramps/utils/getQuoteMarketDelta'
import { SwipeChart } from '../charts/SwipeChart'
import { DividerLineUi4 } from '../common/DividerLineUi4'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from '../themed/EdgeText'
import { EdgeCard } from './EdgeCard'

interface Props {
  /** CoinGecko asset id for the chart. */
  assetId: string
  currencyCode: string
  fiatCurrencyCode: string
  /** Independent market rate (fiat per crypto), 0 when unknown. */
  marketRate: number
  /** Provider's effective quote rate (fiat per crypto), 0 when unknown. */
  quoteRate: number
}

/**
 * Market context for the Buy amount scene: the asset's market price and the
 * existing price chart, kept apart from the provider's quote, plus a row
 * comparing the two.
 */
export const RampMarketContextCard: React.FC<Props> = props => {
  const { assetId, currencyCode, fiatCurrencyCode, marketRate, quoteRate } =
    props
  const theme = useTheme()
  const styles = getStyles(theme)

  const marketPriceText = React.useMemo(() => {
    if (!isFinite(marketRate) || marketRate <= 0) return undefined
    const localeRate = formatFiatString({ fiatAmount: toBns(marketRate) })
    return `1 ${currencyCode} = ${localeRate} ${fiatCurrencyCode}`
  }, [currencyCode, fiatCurrencyCode, marketRate])

  const delta = React.useMemo(
    () => getQuoteMarketDelta(quoteRate, marketRate),
    [marketRate, quoteRate]
  )

  return (
    <EdgeCard>
      <View style={styles.row}>
        <EdgeText style={styles.label}>
          {sprintf(lstrings.trade_create_market_price_1s, currencyCode)}
        </EdgeText>
        {marketPriceText == null ? null : (
          <EdgeText style={styles.value}>{marketPriceText}</EdgeText>
        )}
      </View>
      <SwipeChart assetId={assetId} />
      {delta == null ? null : (
        <>
          <DividerLineUi4 />
          <View style={styles.row}>
            <EdgeText style={styles.label}>
              {lstrings.trade_create_your_quote}
            </EdgeText>
            <EdgeText style={styles.value}>{getDeltaText(delta)}</EdgeText>
          </View>
        </>
      )}
    </EdgeCard>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    margin: theme.rem(0.5)
  },
  label: {
    flexShrink: 1,
    color: theme.secondaryText,
    fontSize: theme.rem(0.875),
    marginRight: theme.rem(0.5)
  },
  value: {
    flexShrink: 1,
    fontSize: theme.rem(0.875),
    textAlign: 'right'
  }
}))

const getDeltaText = (delta: QuoteMarketDelta): string => {
  switch (delta.direction) {
    case 'above':
      return sprintf(
        lstrings.trade_create_quote_above_market_1s,
        delta.percentText
      )
    case 'below':
      return sprintf(
        lstrings.trade_create_quote_below_market_1s,
        delta.percentText
      )
    case 'at':
      return lstrings.trade_create_quote_at_market
  }
}
