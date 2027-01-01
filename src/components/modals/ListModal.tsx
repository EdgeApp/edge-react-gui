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
import { useFilter } from '../../hooks/useFilter'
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
  fullScreen?: boolean
  listHeader?: React.ReactElement // Rendered above the rows, scrolling with them
  rowComponent?: (props: T) => React.ReactElement
  rowDataFilter?: (filterText: string, data: T, index: number) => boolean
  onViewableItemsChanged?: (info: {
    viewableItems: ViewToken[]
    changed: ViewToken[]
  }) => void
}

// React.FC has no type parameters, so generic components use a function:
/* eslint-disable edge/react-fc-component-definition */
export function ListModal<T>({
  bridge,
  title,
  message,
  textInput = true,
  initialValue = '',
  rowsData = [],
  fullScreen = true,
  autoSelect = false,
  textInputRef,
  listHeader,
  rowComponent,
  rowDataFilter,
  onSubmitEditing,
  onViewableItemsChanged,
  label: placeholder,
  ...textProps
}: Props<T>): React.ReactElement {
  const theme = useTheme()
  const [text, setText] = React.useState<string>(initialValue)
  const [filteredRows, setFilteredRows] = useFilter(rowsData, rowDataFilter)
  const renderItem: ListRenderItem<T> = ({ item }) =>
    rowComponent != null ? rowComponent(item) : null
  const handleCancel = (): void => {
    bridge.resolve(undefined)
  }
  const handleChangeText = (text: string): void => {
    setText(text)
    // Keyboards put a space after a word picked from their suggestions:
    setFilteredRows(text.trim())
  }

  const handleSubmitEditing = (): void => {
    // Leave what was there before alone, as it can be saved with a space:
    const entry = text === initialValue ? text : text.trim()
    onSubmitEditing != null ? onSubmitEditing(entry) : bridge.resolve(entry)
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
          ref={textInputRef}
          // Our props:
          searchIcon
          // Only ever a search or a payee, never a secret:
          allowDictation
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
          // Outlined Text input props:
          {...textProps}
        />
      )}
      <FlatList
        contentContainerStyle={scrollPadding}
        data={filteredRows}
        ListHeaderComponent={listHeader}
        // estimatedItemSize={theme.rem(5)}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        keyExtractor={(_, i) => `${i}`}
        renderItem={renderItem}
        onScroll={() => {
          Keyboard.dismiss()
        }}
        onViewableItemsChanged={onViewableItemsChanged}
        scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
      />
    </EdgeModal>
  )
}
