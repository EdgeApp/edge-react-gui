import type {
  EdgeCurrencyWallet,
  EdgeSpendInfo,
  EdgeTokenId,
  JsonObject
} from 'edge-core-js'
import * as React from 'react'
import { View } from 'react-native'
import Evilicons from 'react-native-vector-icons/EvilIcons'
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons'

import { FEE_STRINGS } from '../../constants/WalletAndCurrencyConstants'
import { useIconColor } from '../../hooks/useIconColor'
import { lstrings } from '../../locales/strings'
import type { EdgeAppSceneProps } from '../../types/routerTypes'
import type { GradientColors } from '../../types/Theme'
import type { FeeOption } from '../../types/types'
import { darkenHexColor } from '../../util/utils'
import { SceneButtons } from '../buttons/SceneButtons'
import type { AccentColors } from '../common/DotsBackground'
import { SceneWrapper } from '../common/SceneWrapper'
import { withWallet } from '../hoc/withWallet'
import { SceneContainer } from '../layout/SceneContainer'
import {
  cacheStyles,
  type Theme,
  type ThemeProps,
  withTheme
} from '../services/ThemeContext'
import { SettingsRadioRow } from '../settings/SettingsRadioRow'
import { Alert } from '../themed/Alert'
import { FilledTextInput } from '../themed/FilledTextInput'

export interface ChangeMiningFeeParams {
  maxSpendSet: boolean
  spendInfo: EdgeSpendInfo
  tokenId: EdgeTokenId
  walletId: string
  onSubmit: (networkFeeOption: FeeOption, customNetworkFee: JsonObject) => void
}

interface OwnProps extends EdgeAppSceneProps<'changeMiningFee2'> {
  wallet: EdgeCurrencyWallet
}

interface HookProps {
  iconColor?: string
}

type Props = OwnProps & ThemeProps

interface State {
  networkFeeOption: FeeOption
  customNetworkFee: JsonObject
}

const feeOptions = {
  high: {
    text: lstrings.mining_fee_high_label_choice,
    icon: 'speedometer'
  },
  standard: {
    text: lstrings.mining_fee_standard_label_choice,
    icon: 'speedometer-medium'
  },
  low: {
    text: lstrings.mining_fee_low_label_choice,
    icon: 'speedometer-slow'
  }
}

export class ChangeMiningFeeComponent extends React.PureComponent<
  Props & HookProps,
  State
> {
  constructor(props: Props) {
    super(props)
    const { networkFeeOption = 'standard', customNetworkFee = {} } =
      this.props.route.params.spendInfo
    const customFormat = this.getCustomFormat()

    if (
      customFormat != null &&
      (Object.keys(customNetworkFee).length !== customFormat.length ||
        customFormat.some(key => customNetworkFee[key] == null))
    ) {
      // Reset the custom fees if they don't match the format. The saved fees
      // can have other keys than the format, even when there are equally many,
      // so the count alone does not tell. A missing key would reach its field
      // as an undefined text:
      const defaultCustomFee = {}
      // @ts-expect-error - defaultCustomFee starts as an empty object literal,
      // so TypeScript infers no index signature to write these keys through.
      for (const key of customFormat) defaultCustomFee[key] = ''
      this.state = { networkFeeOption, customNetworkFee: defaultCustomFee }
    } else {
      // Otherwise, use the custom fees from before:
      this.state = { networkFeeOption, customNetworkFee }
    }
  }

  getCustomFormat(): Array<keyof typeof FEE_STRINGS> | undefined {
    const { wallet } = this.props
    if (wallet.currencyInfo.defaultSettings != null) {
      const { customFeeSettings } = wallet.currencyInfo.defaultSettings
      return customFeeSettings
    }
  }

  onSubmit = (): void => {
    const { networkFeeOption, customNetworkFee } = this.state
    const { navigation, route } = this.props
    route.params.onSubmit(networkFeeOption, customNetworkFee)
    navigation.goBack()
  }

  render(): React.ReactElement {
    const { iconColor, theme } = this.props
    const styles = getStyles(theme)

    const customFormat = this.getCustomFormat()
    const { networkFeeOption } = this.state

    const accentColors: AccentColors = {
      // Transparent fallback for while iconColor is loading
      iconAccentColor: iconColor ?? '#00000000'
    }

    // Destructured rather than mutated so the gradient keeps its tuple type:
    // `LinearGradient` needs a compile-time guarantee of two or more stops.
    const [firstColor, ...restColors] = theme.assetBackgroundGradientColors
    const backgroundColors: GradientColors = [
      iconColor != null && theme.isDark
        ? darkenHexColor(iconColor, theme.assetBackgroundColorScale)
        : firstColor,
      ...restColors
    ]

    return (
      <SceneWrapper
        accentColors={accentColors}
        avoidKeyboard
        backgroundGradientColors={backgroundColors}
        backgroundGradientEnd={theme.assetBackgroundGradientEnd}
        backgroundGradientStart={theme.assetBackgroundGradientStart}
        overrideDots={theme.backgroundDots.assetOverrideDots}
        scroll
      >
        <SceneContainer headerTitle={lstrings.title_change_mining_fee}>
          {Object.keys(feeOptions).map(feeSetting => {
            return (
              <SettingsRadioRow
                // @ts-expect-error - Object.keys widens to string, which
                // cannot index feeOptions' literal keys.
                key={feeOptions[feeSetting].text}
                // @ts-expect-error - see above
                label={feeOptions[feeSetting].text}
                value={networkFeeOption === feeSetting}
                onPress={() => {
                  // @ts-expect-error - feeSetting is a plain string here,
                  // not the FeeOption union the state expects.
                  this.setState({ networkFeeOption: feeSetting })
                }}
              >
                <MaterialCommunityIcons
                  // @ts-expect-error - same widened-key problem as above.
                  name={feeOptions[feeSetting].icon}
                  style={styles.settingsIcon}
                />
              </SettingsRadioRow>
            )
          })}
          {customFormat != null ? (
            <SettingsRadioRow
              key={lstrings.mining_fee_custom_label_choice}
              label={lstrings.mining_fee_custom_label_choice}
              value={networkFeeOption === 'custom'}
              onPress={() => {
                this.setState({ networkFeeOption: 'custom' })
              }}
            >
              <Evilicons name="gear" style={styles.settingsIcon} />
            </SettingsRadioRow>
          ) : null}
          {customFormat != null
            ? this.renderCustomFeeTextInput(customFormat)
            : null}
          {this.renderFeeWarning()}
        </SceneContainer>
        <SceneButtons
          primary={{ label: lstrings.string_done_cap, onPress: this.onSubmit }}
        />
      </SceneWrapper>
    )
  }

  renderCustomFeeTextInput(
    customFormat: Array<keyof typeof FEE_STRINGS>
  ): React.ReactElement | null {
    const { networkFeeOption, customNetworkFee } = this.state
    if (networkFeeOption !== 'custom') return null

    return (
      <>
        {customFormat.map(key => (
          <FilledTextInput
            aroundRem={1}
            key={key}
            autoFocus={false}
            autoCorrect={false}
            onChangeText={text => {
              this.setState({
                customNetworkFee: { ...customNetworkFee, [key]: text }
              })
            }}
            value={customNetworkFee[key]}
            // customFormat comes from the plugin's currencyInfo, which can name
            // fee settings FEE_STRINGS has no label for, despite the key type.
            placeholder={FEE_STRINGS[key] ?? key}
            returnKeyType="done"
            keyboardType="numeric"
          />
        ))}
      </>
    )
  }

  renderFeeWarning(): React.ReactElement | null {
    const { networkFeeOption } = this.state
    const { theme } = this.props
    const styles = getStyles(theme)
    if (networkFeeOption !== 'custom' && networkFeeOption !== 'low') return null
    const title =
      networkFeeOption === 'custom'
        ? lstrings.warning_custom_fee_selected
        : lstrings.warning_low_fee_selected

    return (
      <View style={styles.view}>
        <Alert
          title={title}
          message={lstrings.warning_low_or_custom_fee}
          type="warning"
          marginRem={[1.5, 1]}
        />
      </View>
    )
  }
}

const getStyles = cacheStyles((theme: Theme) => {
  const iconSize = theme.rem(1.25)
  return {
    view: {
      flex: 1
    },
    currencyLogo: {
      height: iconSize,
      width: iconSize,
      resizeMode: 'contain'
    },
    settingsIcon: {
      color: theme.iconTappable,
      fontSize: theme.rem(1.25),
      paddingHorizontal: theme.rem(0.5)
    }
  }
})

const ChangeMiningFeeSceneThemed = withTheme(ChangeMiningFeeComponent)

export const ChangeMiningFeeScene = withWallet((props: OwnProps) => {
  const { route, wallet } = props
  const { tokenId } = route.params
  const { pluginId } = wallet.currencyInfo

  const iconColor = useIconColor({ pluginId, tokenId })
  return <ChangeMiningFeeSceneThemed {...props} iconColor={iconColor} />
})
