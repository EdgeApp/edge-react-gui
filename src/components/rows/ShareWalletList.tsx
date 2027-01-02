import * as React from 'react'
import {
  type CellRendererProps,
  type LayoutChangeEvent,
  type ListRenderItem,
  View
} from 'react-native'
import { FlatList } from 'react-native-gesture-handler'
import Animated, {
  LinearTransition,
  ReduceMotion
} from 'react-native-reanimated'

import { useHandler } from '../../hooks/useHandler'
import { AnimatedHeight } from '../common/AnimatedHeight'
import {
  type Anim,
  DEFAULT_ANIMATION_DURATION_MS,
  EdgeAnim
} from '../common/EdgeAnim'
import { FadeOnChange, type FadeProps } from '../common/FadeOnChange'
import { AddIcon } from '../icons/ThemedIcons'
import { useTheme } from '../services/ThemeContext'
import { SelectableRow } from '../themed/SelectableRow'

// These are small movements inside a sheet, so they also play with Reduce
// Motion on:
const reduceMotion = ReduceMotion.Never
const cellLayout = LinearTransition.duration(
  DEFAULT_ANIMATION_DURATION_MS
).reduceMotion(reduceMotion)
const cellEnter: Anim = { type: 'stretchInY', reduceMotion }

interface Row {
  key: string
}

/** The last row, which creates a wallet. */
const CREATE_ROW: Row = { key: 'create' }

interface Props<T extends Row> {
  /** The rows to show. Created rows go last. Memoize this. */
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
  if (
    content.rows !== rows ||
    content.createdKeys !== createdKeys ||
    latest.searchText !== searchText
  ) {
    const isNewSearch =
      latest.searchText !== searchText && hasOtherRows(content.rows, rows)
    const listKey = isNewSearch ? content.listKey + 1 : content.listKey
    content = { rows, createdKeys, listKey }
    setLatest({ content, searchText })
  }

  // The list prefers the height of all its rows, even while a search shows
  // fewer of them, so results do not move the sheet:
  const [listHeight, setListHeight] = React.useState<number | undefined>(
    rows.length === 0 && createTitle == null ? 0 : undefined
  )
  const contentHeight = React.useRef(0)
  const handleHeight = useHandler((height: number) => {
    contentHeight.current = height
    setListHeight(prev => Math.max(prev ?? 0, height))
  })

  // A created row waits until its height is known. Then it stretches in while
  // the sheet grows, and the last row is never cut off:
  const [settled, setSettled] = React.useState(content)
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
    handleHeight(contentHeight.current + event.nativeEvent.layout.height)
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
            createTitle={createTitle}
            fadeProps={fadeProps}
            isLeaving={drawn !== ready}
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
  fadeProps: FadeProps
  /** True while this content fades out to make way for other rows. */
  isLeaving: boolean
  onHeight: (height: number) => void
}

function DrawnList<T extends Row>(
  props: DrawnListProps<T>
): React.ReactElement {
  const {
    content,
    createTitle,
    fadeProps,
    isLeaving,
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

  // Nothing slides during a fade. A view takes a new layout animation only
  // after the change it comes with, so this starts as the old rows leave:
  const [isStill, setIsStill] = React.useState(false)
  if (isLeaving && !isStill) setIsStill(true)
  React.useEffect(() => {
    if (isLeaving || !isStill) return
    const timeout = setTimeout(() => {
      setIsStill(false)
    }, DEFAULT_ANIMATION_DURATION_MS)
    return () => {
      clearTimeout(timeout)
    }
  }, [isLeaving, isStill])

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
  const scrollToEnd = (): void => {
    const offset = contentHeight.current - viewHeight.current
    if (offset < 1) return
    listRef.current?.scrollToOffset({ offset, animated: true })
  }
  const handleContentSizeChange = useHandler(
    (_width: number, height: number) => {
      const wasFull = contentHeight.current - viewHeight.current >= 1
      contentHeight.current = height
      onHeight(height)

      if (!needsScroll.current) return
      needsScroll.current = false
      if (wasFull) scrollToEnd()
      else {
        // The sheet grows first, and may reach its full height on the way:
        scrollTimer.current = setTimeout(
          scrollToEnd,
          DEFAULT_ANIMATION_DURATION_MS
        )
      }
    }
  )
  const handleLayout = useHandler((event: LayoutChangeEvent) => {
    viewHeight.current = event.nativeEvent.layout.height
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

  const motion = React.useMemo<CellMotion>(
    () => ({ enteringKeys, isStill }),
    [enteringKeys, isStill]
  )

  return (
    <CellMotionContext.Provider value={motion}>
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
          onContentSizeChange={handleContentSizeChange}
          onLayout={handleLayout}
        />
      </Animated.View>
    </CellMotionContext.Provider>
  )
}

interface CellMotion {
  enteringKeys: ReadonlySet<string>
  isStill: boolean
}

const CellMotionContext = React.createContext<CellMotion>({
  enteringKeys: noKeys,
  isStill: false
})

const Cell: React.FC<CellRendererProps<Row>> = props => {
  const { children, item, style, onLayout } = props
  const { enteringKeys, isStill } = React.useContext(CellMotionContext)

  return (
    <EdgeAnim
      enter={enteringKeys.has(item.key) ? cellEnter : undefined}
      layout={cellLayout}
      noLayoutAnimation={isStill}
      // Stretch down from the row above, along with the row that moves away:
      style={[style, cellStyle]}
      onLayout={onLayout}
    >
      {children}
    </EdgeAnim>
  )
}

const keyExtractor = (row: Row): string => row.key

const hasOtherRows = (a: Row[], b: Row[]): boolean =>
  a.length !== b.length || a.some((row, i) => row.key !== b[i].key)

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

const cellStyle = { transformOrigin: 'top' } as const

const measureStyle = {
  left: 0,
  opacity: 0,
  position: 'absolute',
  right: 0,
  top: 0
} as const

// The keyboard leaves the list less room than it prefers:
const shrinkStyle = { flexShrink: 1 } as const
