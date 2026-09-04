import React from 'react'
import Animated, {
  type SharedValue,
  useAnimatedStyle
} from 'react-native-reanimated'
import AntDesignIcon from 'react-native-vector-icons/AntDesign'
import Entypo from 'react-native-vector-icons/Entypo'
import Feather from 'react-native-vector-icons/Feather'
import FontAwesome from 'react-native-vector-icons/FontAwesome'
import type { Icon } from 'react-native-vector-icons/Icon'
import Ionicons from 'react-native-vector-icons/Ionicons'
import SimpleLineIcons from 'react-native-vector-icons/SimpleLineIcons'

import { Fontello } from '../../assets/vector'
import { useTheme } from '../services/ThemeContext'

//
// Types
//

export interface AnimatedIconProps {
  accessible?: boolean
  color?: SharedValue<string>
  size?: SharedValue<number>
}
export type AnimatedIconComponent = React.FunctionComponent<AnimatedIconProps>

type IconStyle = React.ComponentProps<typeof AntDesignIcon>['style']

export interface IconProps {
  accessible?: boolean
  color?: string
  size?: number
  style?: IconStyle
}
export type IconComponent = React.FunctionComponent<IconProps>

//
// Inner components
//

interface IconChoice {
  IconComponent: typeof Icon
  name: string
}

const AnimatedFontIcon: React.FC<AnimatedIconProps & IconChoice> = props => {
  const { accessible, color, IconComponent, name, size } = props
  const theme = useTheme()
  const defaultColor = theme.icon
  const defaultSize = theme.rem(1)

  const fontFamily = IconComponent.getFontFamily()
  const glyphMap = IconComponent.getRawGlyphMap()
  const glyph = String.fromCodePoint(glyphMap[name])

  const style = useAnimatedStyle(() => ({
    color: color?.value ?? defaultColor,
    fontFamily,
    // Fabric on Android throws on non-positive text font sizes, and icon
    // sizes legitimately animate to 0 (e.g. FilledTextInput side icons), so
    // clamp to 1 (invisible - the containers collapse to zero width anyway):
    fontSize: Math.max(size?.value ?? defaultSize, 1),
    fontStyle: 'normal',
    fontWeight: 'normal'
  }))

  // We use a raw `Animated.Text` here to avoid conflicts between
  // the icon library & the reanimated library:
  return (
    <Animated.Text
      allowFontScaling={false}
      accessible={accessible}
      style={style}
    >
      {glyph}
    </Animated.Text>
  )
}

const ThemedFontIcon: React.FC<IconProps & IconChoice> = props => {
  const theme = useTheme()
  const {
    accessible,
    color = theme.icon,
    IconComponent,
    name,
    size = theme.rem(1),
    style
  } = props

  const baseStyle = {
    color,
    fontSize: size
  }

  return (
    <IconComponent
      accessible={accessible}
      name={name}
      adjustsFontSizeToFit
      style={[baseStyle, style]}
    />
  )
}

//
// HOC's
//

function makeAnimatedFontIcon(
  IconComponent: typeof Icon,
  name: string
): AnimatedIconComponent {
  return props => (
    <AnimatedFontIcon {...props} IconComponent={IconComponent} name={name} />
  )
}

function makeFontIcon(IconComponent: typeof Icon, name: string): IconComponent {
  return props => (
    <ThemedFontIcon {...props} IconComponent={IconComponent} name={name} />
  )
}

//
// Font Icons
//

export const EyeIconAnimated: React.FC<
  AnimatedIconProps & { off: boolean }
> = props => {
  const { off, ...rest } = props

  // Swapping between two icons causes rendering glitches,
  // so we recycle the same component with different props:
  return (
    <AnimatedFontIcon
      {...rest}
      IconComponent={Ionicons}
      name={off ? 'eye-off-outline' : 'eye-outline'}
    />
  )
}

export const ChevronLeftAnimated = makeAnimatedFontIcon(Feather, 'chevron-left')

export const ChevronUpIcon = makeFontIcon(Feather, 'chevron-up')
export const ChevronDownIcon = makeFontIcon(Feather, 'chevron-down')
export const ChevronLeftIcon = makeFontIcon(Feather, 'chevron-left')
export const ChevronRightIcon = makeFontIcon(Feather, 'chevron-right')

export const CloseIcon = makeFontIcon(AntDesignIcon, 'close')
export const CloseIconAnimated = makeAnimatedFontIcon(AntDesignIcon, 'close')

export const FlipIcon = makeFontIcon(Fontello, 'exchange')
export const FlipIconAnimated = makeAnimatedFontIcon(Fontello, 'exchange')

export const SwapVerticalIcon = makeFontIcon(Ionicons, 'swap-vertical')

export const SearchIcon = makeFontIcon(AntDesignIcon, 'search1')
export const SearchIconAnimated = makeAnimatedFontIcon(AntDesignIcon, 'search1')

export const GridIcon = makeFontIcon(Ionicons, 'grid-outline')
export const ListIcon = makeFontIcon(Ionicons, 'list')
export const WarningIcon = makeFontIcon(Ionicons, 'warning-outline')

export const InformationCircleIcon = makeFontIcon(
  Ionicons,
  'information-circle-outline'
)

export const DotsThreeVerticalIcon = makeFontIcon(Entypo, 'dots-three-vertical')

export const BellIcon = makeFontIcon(FontAwesome, 'bell-o')

export const CopyIcon = makeFontIcon(FontAwesome, 'copy')

export const CheckIcon = makeFontIcon(AntDesignIcon, 'check')

export const ArrowRightIcon = makeFontIcon(AntDesignIcon, 'arrowright')

export const EditIcon = makeFontIcon(FontAwesome, 'edit')
export const DeleteIcon = makeFontIcon(FontAwesome, 'times')
export const QuestionIcon = makeFontIcon(SimpleLineIcons, 'question')

export const ChatBubblesIcon = makeFontIcon(Ionicons, 'chatbubbles-outline')

export const PersonIcon = makeFontIcon(Ionicons, 'person')
export const ShareIcon = makeFontIcon(Ionicons, 'share-outline')
export const DownloadIcon = makeFontIcon(Ionicons, 'download-outline')
export const CheckmarkCircleIcon = makeFontIcon(Ionicons, 'checkmark-circle')

// Wallet sharing capability. An eye watches; a key unlocks. The pair reads at
// a glance and needs no colour to tell them apart:
export const EyeOutlineIcon = makeFontIcon(Ionicons, 'eye-outline')
export const KeyOutlineIcon = makeFontIcon(Ionicons, 'key-outline')
