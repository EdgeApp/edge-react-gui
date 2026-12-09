import * as React from 'react'
import {
  Keyboard,
  type ListRenderItem,
  type ViewStyle,
  type ViewToken
} from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { FlatList } from 'react-native-gesture-handler'

import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useTheme } from '../services/ThemeContext'
import { Paragraph } from '../themed/EdgeText'
import {
  type FilledTextInputRef,
  ModalFilledTextInput
} from '../themed/FilledTextInput'
import { ModalFooter } from '../themed/ModalParts'
import { EdgeModal } from './EdgeModal'

interface Props<T> {
  bridge: AirshipBridge<any>
  // Header Props
  title?: string
  message?: string
  textInput?: boolean // Defaults to 'true'
  initialValue?: string // Defaults to ''
  // FilledTextInput properties:
  searchIcon?: boolean // Defaults to 'true'
  label?: string // Defaults to ''
  autoCorrect?: boolean // Defaults to 'false'
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters' // Defaults to 'words'
  returnKeyType?: 'done' | 'go' | 'next' | 'search' | 'send' // Defaults to 'search'
  keyboardType?:
    | 'default'
    | 'number-pad'
    | 'decimal-pad'
    | 'numeric'
    | 'email-address'
    | 'phone-pad' // Defaults to 'default'
  blurOnSubmit?: boolean // Defaults to 'true'
  maxLength?: number
  onSubmitEditing?: (text: string) => void
  secureTextEntry?: boolean // Defaults to 'false'
  autoFocus?: boolean // Defaults to 'false'
  autoSelect?: boolean // Defaults to 'false'
  textInputRef?: React.Ref<FilledTextInputRef>
  // List Props
  rowsData?: T[] // Defaults to []
  listHeader?: React.ReactElement // Rendered above the rows, scrolls with them
  fullScreen?: boolean
  rowComponent?: (props: T) => React.ReactElement
  rowDataFilter?: (filterText: string, data: T, index: number) => boolean
  onViewableItemsChanged?: (info: {
    viewableItems: ViewToken[]
    changed: ViewToken[]
  }) => void
}

export function ListModal<T>({
  bridge,
  title,
  message,
  textInput = true,
  initialValue = '',
  rowsData = [],
  listHeader,
  textInputRef,
  fullScreen = true,
  autoSelect = false,
  rowComponent,
  rowDataFilter,
  onSubmitEditing,
  onViewableItemsChanged,
  label: placeholder,
  ...textProps
}: // eslint-disable-next-line edge/react-fc-component-definition -- generic component: React.FC cannot take type parameters
Props<T>): React.ReactElement {
  const theme = useTheme()
  const [text, setText] = React.useState<string>(initialValue)
  // Starts empty so a prefilled field still shows every row:
  const [filterText, setFilterText] = React.useState<string>('')

  const filteredRows = React.useMemo<T[]>(
    () =>
      filterText === '' || rowDataFilter == null
        ? rowsData
        : rowsData.filter((item, index) =>
            rowDataFilter(filterText, item, index)
          ),
    [filterText, rowDataFilter, rowsData]
  )

  const renderItem: ListRenderItem<T> = ({ item }) =>
    rowComponent != null ? rowComponent(item) : null
  const handleCancel = (): void => {
    bridge.resolve(undefined)
  }
  const handleChangeText = (text: string): void => {
    setText(text)
    setFilterText(text)
  }

  const handleSubmitEditing = (): void => {
    onSubmitEditing != null ? onSubmitEditing(text) : bridge.resolve(text)
  }

  const handleScrollBeginDrag = (): void => {
    Keyboard.dismiss()
  }

  const scrollPadding = React.useMemo<ViewStyle>(() => {
    return {
      paddingBottom: theme.rem(ModalFooter.bottomRem),
      marginTop: theme.rem(0.5)
    }
  }, [theme])

  return (
    <EdgeModal title={title} bridge={bridge} onCancel={handleCancel}>
      {message == null ? null : <Paragraph>{message}</Paragraph>}
      {!textInput ? null : (
        <ModalFilledTextInput
          // Our props:
          searchIcon
          blurOnClear={false}
          autoCorrect={false}
          autoCapitalize="words"
          autoSelect={autoSelect}
          returnKeyType="done"
          testID={title}
          onChangeText={handleChangeText}
          onSubmitEditing={handleSubmitEditing}
          value={text}
          placeholder={placeholder}
          ref={textInputRef}
          // Outlined Text input props:
          {...textProps}
        />
      )}
      <FlatList
        contentContainerStyle={scrollPadding}
        data={filteredRows}
        // estimatedItemSize={theme.rem(5)}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        keyExtractor={(_, i) => `${i}`}
        ListHeaderComponent={listHeader}
        renderItem={renderItem}
        onScrollBeginDrag={handleScrollBeginDrag}
        onViewableItemsChanged={onViewableItemsChanged}
        scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
      />
    </EdgeModal>
  )
}
