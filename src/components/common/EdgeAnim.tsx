import * as React from 'react'
import type { ViewProps } from 'react-native'
import Animated, {
  type BaseAnimationBuilder,
  type ComplexAnimationBuilder,
  Easing,
  FadeIn,
  FadeInDown,
  FadeInLeft,
  FadeInRight,
  FadeInUp,
  FadeOut,
  FadeOutDown,
  FadeOutLeft,
  FadeOutRight,
  FadeOutUp,
  LinearTransition,
  type ReduceMotion,
  StretchInY,
  StretchOutY
} from 'react-native-reanimated'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'

export const DEFAULT_ANIMATION_DURATION_MS = 300
/** For what leaves the screen, which takes less time than what enters it. */
export const EXIT_ANIMATION_DURATION_MS = 200
export const LAYOUT_ANIMATION = LinearTransition.duration(
  DEFAULT_ANIMATION_DURATION_MS
)
export const MAX_LIST_ITEMS_ANIM = 10

// Commonly used enter/exit animations. Use these to prevent
// dynamically created objects as params that cause a re-render
export const fadeIn: Anim = { type: 'fadeIn' }
export const fadeInUp: Anim = { type: 'fadeInUp' }
export const fadeInUp20: Anim = { type: 'fadeInUp', distance: 20 }
export const fadeInUp25: Anim = { type: 'fadeInUp', distance: 25 }
export const fadeInUp30: Anim = { type: 'fadeInUp', distance: 30 }
export const fadeInUp40: Anim = { type: 'fadeInUp', distance: 40 }
export const fadeInUp50: Anim = { type: 'fadeInUp', distance: 50 }
export const fadeInUp60: Anim = { type: 'fadeInUp', distance: 60 }
export const fadeInUp80: Anim = { type: 'fadeInUp', distance: 80 }
export const fadeInUp90: Anim = { type: 'fadeInUp', distance: 90 }
export const fadeInUp110: Anim = { type: 'fadeInUp', distance: 110 }
export const fadeInUp120: Anim = { type: 'fadeInUp', distance: 120 }
export const fadeInUp140: Anim = { type: 'fadeInUp', distance: 140 }
export const fadeInDown: Anim = { type: 'fadeInDown' }
export const fadeInDown10: Anim = { type: 'fadeInDown', distance: 10 }
export const fadeInDown20: Anim = { type: 'fadeInDown', distance: 20 }
export const fadeInDown30: Anim = { type: 'fadeInDown', distance: 30 }
export const fadeInDown40: Anim = { type: 'fadeInDown', distance: 40 }
export const fadeInDown50: Anim = { type: 'fadeInDown', distance: 50 }
export const fadeInDown60: Anim = { type: 'fadeInDown', distance: 60 }
export const fadeInDown75: Anim = { type: 'fadeInDown', distance: 75 }
export const fadeInDown80: Anim = { type: 'fadeInDown', distance: 80 }
export const fadeInDown90: Anim = { type: 'fadeInDown', distance: 90 }
export const fadeInDown110: Anim = { type: 'fadeInDown', distance: 110 }
export const fadeInDown120: Anim = { type: 'fadeInDown', distance: 120 }
export const fadeInDown140: Anim = { type: 'fadeInDown', distance: 140 }
export const fadeInLeft: Anim = { type: 'fadeInLeft' }
export const fadeInRight: Anim = { type: 'fadeInRight' }

export const fadeOut: Anim = { type: 'fadeOut' }
export const fadeOutDown: Anim = { type: 'fadeOutDown' }

// reanimated 4.5 made ComplexAnimationBuilder generic and each preset extends
// it with its own value type, so the class sides no longer share a common
// `typeof` — describe just the static entry point the builder chain uses,
// matching reanimated's declared (widened) return type:
interface AnimBuilder {
  delay: (durationMs: number) => BaseAnimationBuilder
}
type AnimTypeFadeIns =
  | 'fadeIn'
  | 'fadeInDown'
  | 'fadeInUp'
  | 'fadeInLeft'
  | 'fadeInRight'
type AnimTypeFadeOuts =
  | 'fadeOut'
  | 'fadeOutDown'
  | 'fadeOutUp'
  | 'fadeOutLeft'
  | 'fadeOutRight'
type AnimTypeStretchIns = 'stretchInY'
type AnimTypeStretchOuts = 'stretchOutY'
type AnimType =
  | AnimTypeFadeIns
  | AnimTypeFadeOuts
  | AnimTypeStretchIns
  | AnimTypeStretchOuts

export interface Anim {
  type: AnimType
  delay?: number
  duration?: number
  distance?: number

  /** What to do under the system's Reduce Motion, which drops it by default. */
  reduceMotion?: ReduceMotion
}

interface Props {
  disableAnimation?: boolean
  enter?: Anim
  exit?: Anim

  /**
   * The animation to use for all layout changes. (defaults {@link LAYOUT_ANIMATION})
   *
   * TODO: Remove default once we have audited all instances of EdgeAnim
   * explicitly enabling the default LAYOUT_ANIMATION for those instances.
   */
  layout?: React.ComponentProps<typeof Animated.View>['layout']

  /** TODO: This is a temporary way to disable the `layout` default
   * LAYOUT_ANIMATION. Remove this once we have audited all instances of
   * EdgeAnim explicitly enabling the default LAYOUT_ANIMATE for those instances.
   */
  noLayoutAnimation?: boolean

  visible?: boolean

  children?: ViewProps['children']
  style?: ViewProps['style']
  accessible?: ViewProps['accessible']
}

const builderMap: Record<AnimType, AnimBuilder> = {
  fadeIn: FadeIn,
  fadeInDown: FadeInDown,
  fadeInUp: FadeInUp,
  fadeInLeft: FadeInLeft,
  fadeInRight: FadeInRight,
  fadeOut: FadeOut,
  fadeOutDown: FadeOutDown,
  fadeOutUp: FadeOutUp,
  fadeOutLeft: FadeOutLeft,
  fadeOutRight: FadeOutRight,
  stretchInY: StretchInY,
  stretchOutY: StretchOutY
}

/**
 * One builder for each `Anim` object. Reanimated compares builders by identity,
 * and sends one it has not seen to the native side again on every render. This
 * helps only an `Anim` that is a constant: one written inline is a new object,
 * and so gets a new builder, on every render.
 */
const animBuilders = new WeakMap<Anim, ComplexAnimationBuilder>()

const getAnimBuilder = (anim?: Anim): ComplexAnimationBuilder | undefined => {
  if (anim == null) return
  let builder = animBuilders.get(anim)
  if (builder == null) {
    builder = makeAnimBuilder(anim)
    animBuilders.set(anim, builder)
  }
  return builder
}

const makeAnimBuilder = (anim: Anim): ComplexAnimationBuilder => {
  const {
    type,
    delay = 0,
    duration = DEFAULT_ANIMATION_DURATION_MS,
    distance,
    reduceMotion
  } = anim
  const animBuilder = builderMap[type]

  // reanimated declares the preset statics as returning the base builder, but
  // at runtime they return the preset instance with the full complex surface:
  let builder = (animBuilder.delay(delay) as ComplexAnimationBuilder)
    .duration(duration)
    .easing(Easing.inOut(Easing.quad))
  if (reduceMotion != null) builder = builder.reduceMotion(reduceMotion)

  // Allow initialValue distance for fadeIn transitions only as we
  // can only specify an initial value. fadeOut transitions would
  // need to specify a "final" value which we can't do
  if (distance != null && type.includes('In')) {
    // For fadeInLeft and fadeInUp, initialValues need to be negative
    const translateDistance =
      type.endsWith('Left') || type.endsWith('Up') ? -distance : distance
    if (type.endsWith('Left') || type.endsWith('Right')) {
      builder = builder.withInitialValues({
        transform: [{ translateX: translateDistance }]
      })
    } else {
      builder = builder.withInitialValues({
        transform: [{ translateY: translateDistance }]
      })
    }
  }
  return builder
}

export const EdgeAnim = ({
  children,
  disableAnimation,
  enter,
  exit,
  layout = LAYOUT_ANIMATION,
  noLayoutAnimation = false,
  visible = true,
  ...rest
}: Props): React.ReactElement | null => {
  if (!visible) return null
  const entering = getAnimBuilder(enter)
  const exiting = getAnimBuilder(exit)
  const { disableAnimations } = getDeviceSettings()

  if (disableAnimations || disableAnimation === true) {
    return <Animated.View {...rest}>{children}</Animated.View>
  }

  return (
    <Animated.View
      layout={noLayoutAnimation ? undefined : layout}
      entering={entering}
      exiting={exiting}
      {...rest}
    >
      {children}
    </Animated.View>
  )
}
