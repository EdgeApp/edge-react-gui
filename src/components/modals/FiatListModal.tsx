import * as React from 'react'
import { View, type ViewToken } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import FastImage from 'react-native-fast-image'

import { FIAT_COUNTRY } from '../../constants/CountryConstants'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { getDefaultFiat } from '../../selectors/SettingsSelectors'
import { useSelector } from '../../types/reactRedux'
import type { GuiFiatType } from '../../types/types'
import { getSupportedFiats } from '../../util/utils'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { SelectableRow } from '../themed/SelectableRow'
import { ListModal } from './ListModal'

interface Props {
  bridge: AirshipBridge<GuiFiatType>
}

interface FiatListViewToken extends ViewToken {
  item: GuiFiatType
}

export const FiatListModal: React.FC<Props> = props => {
  const { bridge } = props

  const theme = useTheme()
  const styles = getStyles(theme)

  const defaultFiat = useSelector(state => getDefaultFiat(state))
  const supportedFiats = React.useMemo(
    () =>
      getSupportedFiats(defaultFiat).filter(
        item => FIAT_COUNTRY[item.value] != null
      ),
    [defaultFiat]
  )
  // Not state, since nothing on screen depends on it, and the list reports it
  // again and again while the keyboard moves:
  const visibleRows = React.useRef<FiatListViewToken[]>([])

  const fiatModalRowFilter = (
    searchText: string,
    item: GuiFiatType
  ): boolean => {
    const lowerCaseText = searchText.toLowerCase()
    return (
      FIAT_COUNTRY[item.value]?.countryName
        .toLowerCase()
        .includes(lowerCaseText) ||
      item.label.toLowerCase().includes(lowerCaseText) ||
      item.value.toLowerCase().includes(lowerCaseText)
    )
  }

  const renderFiatChoiceModalRow = (item: GuiFiatType): React.ReactElement => {
    const fiatCountry = FIAT_COUNTRY[item.value]

    const key = `currency_label_${item.value}`
    const subTitle =
      lstrings[key as keyof typeof lstrings] ?? lstrings.currency_label_

    return (
      <SelectableRow
        icon={
          fiatCountry?.logoUrl != null ? (
            <FastImage
              source={{ uri: fiatCountry.logoUrl }}
              style={styles.image}
              accessibilityHint={item.value}
            />
          ) : (
            <View style={styles.image} />
          )
        }
        subTitle={subTitle}
        title={item.value}
        onPress={() => {
          bridge.resolve(item)
        }}
      />
    )
  }

  const onViewableItemsChanged = useHandler(
    (info: { viewableItems: ViewToken[] }) => {
      visibleRows.current = info.viewableItems
    }
  )

  const onSubmitEditing = useHandler(() => {
    if (visibleRows.current.length === 1) {
      bridge.resolve(visibleRows.current[0].item)
    }
  })

  return (
    <ListModal
      textInput
      bridge={bridge}
      title={lstrings.title_create_wallet_select_fiat}
      label={lstrings.fragment_wallets_addwallet_fiat_hint}
      autoFocus
      rowsData={supportedFiats}
      onSubmitEditing={onSubmitEditing}
      rowComponent={item => renderFiatChoiceModalRow(item)}
      rowDataFilter={fiatModalRowFilter}
      onViewableItemsChanged={onViewableItemsChanged}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  image: {
    height: theme.rem(2),
    width: theme.rem(2)
  }
}))
