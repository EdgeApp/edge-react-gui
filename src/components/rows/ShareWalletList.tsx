import * as React from 'react'
import {
  type CellRendererProps,
  type LayoutChangeEvent,
  type ListRenderItem,
  View
} from 'react-native'
import { FlatList } from 'react-native-gesture-handler'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { useSafeAreaFrame } from 'react-native-safe-area-context'

import { getDeviceSettings } from '../../actions/DeviceSettingsActions'
import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useHandler } from '../../hooks/useHandler'
import { AnimatedHeight, getHeightTiming } from '../common/AnimatedHeight'
import { FadeOnChange, type FadeProps } from '../common/FadeOnChange'
import { AddIcon } from '../icons/ThemedIcons'
import { useTheme } from '../services/ThemeContext'
import { SelectableRow } from '../themed/SelectableRow'

// These are small movements inside a sheet, so they also play with Reduce
// Motion on:
const reduceMotion = ReduceMotion.Never

/** Growing changes the layout in each frame, so after this long it is over. */
const GROWN_MS = 100

interface Row {
  key: string
}

/** The last row, which creates a wallet. */
const CREATE_ROW: Row = { key: 'create' }

interface Props<T extends Row> {
  /**
   * The rows to show. Created rows go last. A row is the same object for as
   * long as it shows the same thing.
   */
  rows: T[]

  /** The rows that the user created in this sheet. Memoize this. */
  createdKeys?: ReadonlySet<string>

  selectedKeys: ReadonlySet<string>

  /** The search that gave these rows. */
  searchText?: string

  /** Draws one row, which should be a memoized component. */
  renderRow: (row: T, selected: boolean) => React.ReactElement

  /** The row that creates a wallet. There is none without this. */
  createTitle?: string
  onCreate?: () => Promise<void> | void
}

interface Content<T> {
  rows: T[]
  createdKeys: ReadonlySet<string>

  /** Changes when a search changes the rows, to start with a new list. */
  listKey: number
}

const noKeys: ReadonlySet<string> = new Set()

/**
 * The wallets to choose from in a share sheet.
 *
 * A row the user creates stretches in, and pushes the last row down. Any other
 * change of rows goes behind a fade, where nothing slides.
 */
export function ShareWalletList<T extends Row>(
  props: Props<T>
): React.ReactElement {
  const {
    createdKeys = noKeys,
    createTitle,
    rows,
    searchText = '',
    selectedKeys,
    onCreate,
    renderRow
  } = props

  const [latest, setLatest] = React.useState<{
    content: Content<T>
    searchText: string
  }>({ content: { rows, createdKeys, listKey: 0 }, searchText })
  let { content } = latest
  const isNewSearch = latest.searchText !== searchText
  const isOther = hasOtherRows(content.rows, rows)
  if (isOther || content.createdKeys !== createdKeys) {
    const listKey =
      isNewSearch && isOther ? content.listKey + 1 : content.listKey
    content = { rows, createdKeys, listKey }
  }
  // A typed letter that finds the same rows keeps the same content, so that
  // nothing draws again:
  if (isNewSearch || content !== latest.content) {
    setLatest({ content, searchText })
  }

  // The list prefers the height of all its rows, even while a search shows
  // fewer of them, so results do not move the sheet. Nobody can see it grow
  // past the screen, so the height stops there:
  const { height: screenHeight } = useSafeAreaFrame()
  const [listHeight, setListHeight] = React.useState<number | undefined>(
    rows.length === 0 && createTitle == null ? 0 : undefined
  )
  const contentHeight = React.useRef(0)
  const handleHeight = useHandler((height: number) => {
    contentHeight.current = height
    setListHeight(prev => Math.max(prev ?? 0, Math.min(height, screenHeight)))
  })

  // A created row waits until its height is known. Then it stretches in while
  // the sheet grows, and the last row is never cut off:
  const [settled, setSettled] = React.useState(content)
  const [createdHeight, setCreatedHeight] = React.useState(0)
  let ready = settled
  let newKeys = noKeys
  if (settled !== content) {
    if (!shouldFade(settled, content)) newKeys = getNewKeys(settled, content)
    if (newKeys.size === 0) {
      ready = content
      setSettled(content)
    }
  }
  const handleMeasure = useHandler((event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout
    handleHeight(contentHeight.current + height)
    setCreatedHeight(height / newKeys.size)
    setSettled(content)
  })

  return (
    <AnimatedHeight
      height={listHeight}
      reduceMotion={reduceMotion}
      style={shrinkStyle}
    >
      {newKeys.size > 0 ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          style={measureStyle}
          onLayout={handleMeasure}
        >
          {rows
            .filter(row => newKeys.has(row.key))
            .map(row => (
              <React.Fragment key={row.key}>
                {renderRow(row, selectedKeys.has(row.key))}
              </React.Fragment>
            ))}
        </View>
      ) : null}
      <FadeOnChange value={ready} shouldFade={shouldFade}>
        {(drawn, fadeProps) => (
          <DrawnList
            content={drawn}
            createdHeight={createdHeight}
            createTitle={createTitle}
            fadeProps={fadeProps}
            selectedKeys={selectedKeys}
            onCreate={onCreate}
            onHeight={handleHeight}
            renderRow={renderRow}
          />
        )}
      </FadeOnChange>
    </AnimatedHeight>
  )
}

interface DrawnListProps<T extends Row>
  extends Pick<
    Props<T>,
    'createTitle' | 'selectedKeys' | 'onCreate' | 'renderRow'
  > {
  content: Content<T>
  /** The height of a row that stretches in. */
  createdHeight: number
  fadeProps: FadeProps
  onHeight: (height: number) => void
}

function DrawnListComponent<T extends Row>(
  props: DrawnListProps<T>
): React.ReactElement {
  const {
    content,
    createdHeight,
    createTitle,
    fadeProps,
    selectedKeys,
    onCreate,
    onHeight,
    renderRow
  } = props
  const { listKey, rows } = content
  const theme = useTheme()
  const listRef = React.useRef<FlatList<Row>>(null)

  // Find the rows that stretch in, while rendering, so they mount that way:
  const [shown, setShown] = React.useState({ content, enteringKeys: noKeys })
  let { enteringKeys } = shown
  if (shown.content !== content) {
    enteringKeys = shouldFade(shown.content, content)
      ? noKeys
      : getNewKeys(shown.content, content)
    setShown({ content, enteringKeys })
  }

  // Show a created row, if the sheet has no room to grow for it:
  const needsScroll = React.useRef(false)
  const lastContent = React.useRef(content)
  React.useEffect(() => {
    if (getNewKeys(lastContent.current, content).size > 0) {
      needsScroll.current = true
    }
    lastContent.current = content
  }, [content])

  const contentHeight = React.useRef(0)
  const viewHeight = React.useRef(0)
  const scrollTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )
  React.useEffect(
    () => () => {
      clearTimeout(scrollTimer.current)
    },
    []
  )
  /** The row and the sheet may both grow, so this waits for them to stop. */
  const scrollWhenGrown = (): void => {
    if (!needsScroll.current) return
    clearTimeout(scrollTimer.current)
    scrollTimer.current = setTimeout(() => {
      needsScroll.current = false
      const offset = contentHeight.current - viewHeight.current
      if (offset < 1) return
      listRef.current?.scrollToOffset({ offset, animated: true })
    }, GROWN_MS)
  }
  const handleContentSizeChange = useHandler(
    (_width: number, height: number) => {
      contentHeight.current = height
      onHeight(height)
      scrollWhenGrown()
    }
  )
  const handleLayout = useHandler((event: LayoutChangeEvent) => {
    viewHeight.current = event.nativeEvent.layout.height
    scrollWhenGrown()
  })

  const data = React.useMemo<Row[]>(
    () => (createTitle == null ? rows : [...rows, CREATE_ROW]),
    [createTitle, rows]
  )
  const renderItem: ListRenderItem<Row> = useHandler(({ item, index }) =>
    item === CREATE_ROW ? (
      <SelectableRow
        icon={<AddIcon color={theme.iconTappable} size={theme.rem(1.5)} />}
        title={createTitle}
        onPress={onCreate}
      />
    ) : (
      renderRow(rows[index], selectedKeys.has(item.key))
    )
  )

  const entering = React.useMemo<Entering>(
    () => ({ keys: enteringKeys, height: createdHeight }),
    [createdHeight, enteringKeys]
  )

  return (
    <EnteringContext.Provider value={entering}>
      <Animated.View
        pointerEvents={fadeProps.pointerEvents}
        style={[shrinkStyle, fadeProps.style]}
      >
        <FlatList
          key={listKey}
          ref={listRef}
          CellRendererComponent={Cell}
          data={data}
          extraData={selectedKeys}
          // Enough to fill the sheet at once, so it does not grow later:
          initialNumToRender={20}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          keyExtractor={keyExtractor}
          renderItem={renderItem}
          scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
          onContentSizeChange={handleContentSizeChange}
          onLayout={handleLayout}
        />
      </Animated.View>
    </EnteringContext.Provider>
  )
}

// Typed letters and the steps of a fade only draw the rows again if one of the
// props changes. The cast keeps the type parameter, which `memo` drops:
const DrawnList = React.memo(DrawnListComponent) as typeof DrawnListComponent

interface Entering {
  keys: ReadonlySet<string>
  height: number
}

const EnteringContext = React.createContext<Entering>({
  keys: noKeys,
  height: 0
})

const Cell: React.FC<CellRendererProps<Row>> = props => {
  const { children, item, style, onLayout } = props
  const entering = React.useContext(EnteringContext)

  // Only a row that is new as it mounts stretches in:
  const [enterHeight] = React.useState(
    entering.keys.has(item.key) ? entering.height : undefined
  )

  return (
    <View style={style} onLayout={onLayout}>
      {enterHeight == null ? (
        children
      ) : (
        <StretchIn height={enterHeight}>{children}</StretchIn>
      )}
    </View>
  )
}

/**
 * Stretches a row in from no height.
 *
 * This changes the row's layout, with the same timing as the sheet's height,
 * so each frame has both. A transform or a layout transition can run ahead of
 * the sheet, which then cuts off the last row.
 */
const StretchIn: React.FC<{
  children: React.ReactNode
  height: number
}> = props => {
  const { children, height } = props

  const size = useSharedValue(getDeviceSettings().disableAnimations ? 1 : 0)
  React.useEffect(() => {
    size.value = withTiming(1, getHeightTiming(reduceMotion))
  }, [size])

  const spaceStyle = useAnimatedStyle(() => ({ height: size.value * height }))
  const rowStyle = useAnimatedStyle(() => ({
    transform: [{ scaleY: size.value }]
  }))

  return (
    <Animated.View style={spaceStyle}>
      <Animated.View style={[stretchStyle, { height }, rowStyle]}>
        {children}
      </Animated.View>
    </Animated.View>
  )
}

const keyExtractor = (row: Row): string => row.key

const hasOtherRows = (a: Row[], b: Row[]): boolean =>
  a.length !== b.length || a.some((row, i) => row !== b[i])

/** The rows that the user created between two contents. */
const getNewKeys = (a: Content<Row>, b: Content<Row>): ReadonlySet<string> =>
  new Set([...b.createdKeys].filter(key => !a.createdKeys.has(key)))

/** True unless the only change is a created row. */
const shouldFade = (a: Content<Row>, b: Content<Row>): boolean => {
  const newKeys = getNewKeys(a, b)
  return hasOtherRows(
    a.rows,
    b.rows.filter(row => !newKeys.has(row.key))
  )
}

const stretchStyle = { transformOrigin: 'top' } as const

const measureStyle = {
  left: 0,
  opacity: 0,
  position: 'absolute',
  right: 0,
  top: 0
} as const

// The keyboard leaves the list less room than it prefers:
const shrinkStyle = { flexShrink: 1 } as const
