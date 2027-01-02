import * as React from 'react'
import { Text } from 'react-native'

import { lstrings } from '../../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'

/**
 * The `paddingRem` of a `ModalTitle` with this text, which keeps a name of any
 * length clear of the modal's close button, as `EdgeModal` does for a title
 * that is a plain string.
 */
export const CLOSE_BUTTON_PADDING = [0, 1.5, 0, 0]

interface Props {
  /**
   * A sprintf template with a single `%1$s`, which the name replaces.
   */
  template: string
  /** The nickname of the other party, or the user's own. */
  name: string
  /** Used when there is no name. */
  fallbackTemplate?: string
  /** Text inside text does not follow the line around it here. */
  allowFontScaling?: boolean
  /** Replaces a `%2$s` in the template. */
  item?: string
}

/**
 * A sentence naming one party to a share, with their nickname in bold so it
 * stands apart from the surrounding words.
 *
 * This returns loose text, so it must be rendered inside a `Text` — a
 * `ModalTitle` when it is a modal's title. Android throws "Text strings must
 * be rendered within a <Text> component" if it lands directly in a `View`.
 *
 * When the name is missing and there is no fallback wording, the name reads as
 * a generic stand-in rather than leaving a hole in the sentence.
 */
export const SharePartyText: React.FC<Props> = props => {
  const {
    template,
    name,
    fallbackTemplate,
    allowFontScaling,
    item = ''
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  if (name === '' && fallbackTemplate != null) return <>{fallbackTemplate}</>

  const shown = name === '' ? lstrings.wallet_share_unnamed_party : name
  // Split on the placeholder itself, so the surrounding words survive intact
  // however a translation orders them:
  const [before = '', after = ''] = template
    .split('%1$s')
    .map(text => text.replace('%2$s', () => item))

  return (
    <>
      {before}
      <Text allowFontScaling={allowFontScaling} style={styles.name}>
        {shown}
      </Text>
      {after}
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  name: {
    fontFamily: theme.fontFaceBold
  }
}))
