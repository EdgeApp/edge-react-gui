import * as React from 'react'
import { View } from 'react-native'

import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import type { ButtonInfo } from '../buttons/ButtonsView'
import { PillButton } from '../buttons/PillButton'
import { EdgeTouchableOpacity } from '../common/EdgeTouchableOpacity'
import { ChevronDownIcon, ChevronUpIcon } from '../icons/ThemedIcons'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from '../themed/EdgeText'
import { VectorIcon } from '../themed/VectorIcon'
import { EdgeCard } from './EdgeCard'

interface Props {
  body?: string[] | string // Bullet point messages if an array is provided
  title: string
  type: 'error' | 'warning'
  footer?: string
  header?: string
  details?: string // Technical text, collapsed until the user expands it
  button?: ButtonInfo
  onClose?: () => Promise<void> | void // If specified, adds a close button

  // DO NOT USE after a scene is fully UI4! Margins should all align without adjustment.
  marginRem?: number[] | number
}
/**
 * A warning or error card that accepts a title, header, bullet points OR normal
 * message, and a footer. The body is considered bullet pointed if an array of
 * strings is given.
 * Bullet points, if provided, are rendered with the correct vertical alignment when
 * the messages overflow.
 * Details, if provided, sit behind a row that expands and collapses them.
 *  .___________________________.
 *  | ⚠ Title Text              |
 *  |                           |
 *  | This is the header text   |
 *  |                           |
 *  | • This is an overflowing  |
 *  |   bulletpoint message     |
 *  | • This one's short        |
 *  |                           |
 *  | This is the footer text   |
 *  |                           |
 *  | Error Details           ⌄ |
 *  |___________________________|
 */
export const AlertCardUi4: React.FC<Props> = (props: Props) => {
  const {
    title,
    type,
    header,
    body,
    button,
    details,
    footer,
    marginRem,
    onClose
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const [detailsExpanded, setDetailsExpanded] = React.useState(false)

  const handleButtonPress = useHandler(async () => await button?.onPress())

  const handleDetailsToggle = useHandler(() => {
    setDetailsExpanded(expanded => !expanded)
  })

  // Different details belong to a different alert, which starts collapsed:
  React.useEffect(() => {
    setDetailsExpanded(false)
  }, [details])

  const bulletPoint = (bulletPoint: string): React.JSX.Element => {
    return (
      <View style={styles.bulletpointRow} key={bulletPoint}>
        <EdgeText style={styles.bulletpointText}>{'\u2022 '}</EdgeText>
        <EdgeText style={styles.bulletpointText} numberOfLines={0}>
          {bulletPoint}
        </EdgeText>
      </View>
    )
  }

  return (
    <EdgeCard
      gradientBackground={
        type === 'error' ? theme.cardGradientError : theme.cardGradientWarning
      }
      marginRem={marginRem}
      onClose={onClose}
    >
      <View style={styles.container}>
        <View
          style={
            onClose == null
              ? styles.titleContainer
              : styles.titleContainerClosable
          }
        >
          <VectorIcon
            font="Ionicons"
            name="warning-outline"
            style={styles.icon}
            color={theme.primaryText}
            size={theme.rem(1.25)}
          />
          <EdgeText numberOfLines={0} style={styles.titleText}>
            {title}
          </EdgeText>
        </View>

        {header == null ? null : (
          <EdgeText style={styles.text}>{header}</EdgeText>
        )}

        {body == null ? null : typeof body === 'object' && body.length > 0 ? (
          <View style={styles.bulletPointContainer}>
            {body.map(point => bulletPoint(point))}
          </View>
        ) : (
          <EdgeText style={styles.text} numberOfLines={10}>
            {body}
          </EdgeText>
        )}

        {footer == null ? null : (
          <EdgeText style={styles.text} numberOfLines={10}>
            {footer}
          </EdgeText>
        )}

        {details == null || details === '' ? null : (
          <>
            <EdgeTouchableOpacity
              accessibilityRole="button"
              accessibilityState={{ expanded: detailsExpanded }}
              style={styles.detailsHeader}
              onPress={handleDetailsToggle}
            >
              <EdgeText style={styles.detailsTitle}>
                {lstrings.error_details_title}
              </EdgeText>
              {detailsExpanded ? (
                <ChevronUpIcon
                  color={theme.iconTappable}
                  size={theme.rem(1.25)}
                />
              ) : (
                <ChevronDownIcon
                  color={theme.iconTappable}
                  size={theme.rem(1.25)}
                />
              )}
            </EdgeTouchableOpacity>
            {detailsExpanded ? (
              <EdgeText style={styles.detailsText} numberOfLines={0}>
                {details}
              </EdgeText>
            ) : null}
          </>
        )}
      </View>

      {button == null ? null : (
        <PillButton
          alignSelf="center"
          disabled={button.disabled}
          label={button.label}
          onPress={handleButtonPress}
        />
      )}
    </EdgeCard>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  container: {
    margin: theme.rem(0.5)
  },
  titleContainer: {
    flexDirection: 'row',
    alignItems: 'center'
  },
  // Keeps the title clear of the card's corner close button:
  titleContainerClosable: {
    flexDirection: 'row',
    alignItems: 'center',
    marginRight: theme.rem(1.5)
  },
  titleText: {
    marginLeft: theme.rem(0.2),
    fontFamily: theme.fontFaceMedium,
    flexShrink: 1
  },
  icon: {
    marginRight: theme.rem(0.2)
  },
  text: {
    fontSize: theme.rem(0.75),
    marginHorizontal: theme.rem(0.25),
    marginTop: theme.rem(0.5)
  },
  detailsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginHorizontal: theme.rem(0.25),
    marginTop: theme.rem(0.5)
  },
  detailsTitle: {
    fontSize: theme.rem(0.75),
    fontFamily: theme.fontFaceMedium,
    flexShrink: 1
  },
  detailsText: {
    fontSize: theme.rem(0.75),
    marginHorizontal: theme.rem(0.25),
    marginTop: theme.rem(0.25)
  },
  bulletPointContainer: {
    marginTop: theme.rem(0.5)
  },
  bulletpointRow: {
    flexDirection: 'row'
  },
  bulletpointText: {
    marginLeft: theme.rem(0.2),
    fontSize: theme.rem(0.75)
  }
}))
